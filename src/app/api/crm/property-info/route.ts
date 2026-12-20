import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCrm } from '@/lib/auth/require-crm';
import { audit } from '@/lib/booking/crm-ops';
import { lagosToday } from '@/lib/booking/hold';
import { addDays } from '@/lib/booking/limits';
import { roomStates } from '@/lib/booking/booking-links';
import { websiteRoomIds } from '@/lib/booking/website-rooms';
import { readCaretakerContacts, pickCaretaker } from '@/lib/booking/guest-email';

// Property info (owner, 20 Dec 2026): one page with everything about each building: address, the
// caretaker to call, every room and what it is doing today, times, minimum stay, discounts and rules.
// Everyone in the console can read it; only an admin changes a caretaker (guests get the same contact
// in their confirmation email and on the confirmation page).

type Db = Awaited<ReturnType<typeof requireCrm>> extends infer A ? A extends { adminClient: infer C } ? C : never : never;

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

// The long-stay discounts, as the booking system applies them (lib/booking/limits applyDiscount reads
// discount_percent and discount_amount). Rules saved in another shape are listed but marked not applied.
function discountText(rules: unknown): { text: string; applied: boolean }[] {
    if (!Array.isArray(rules)) return [];
    const n = (x: unknown) => `₦${Math.round(Number(x)).toLocaleString('en-NG')}`;
    return rules.map((r: Record<string, unknown>) => {
        const from = `${r.min_nights}+ nights`;
        if (r.discount_percent) return { text: `${from}: ${r.discount_percent}% off`, applied: true };
        if (r.discount_amount) return { text: `${from}: ${n(r.discount_amount)} off the stay`, applied: true };
        if (r.fixed_total != null) return { text: `${from}: ${n(r.fixed_total)} for the stay`, applied: false };
        if (r.amount_off_per_night != null) return { text: `${from}: ${n(r.amount_off_per_night)} off each night`, applied: false };
        return { text: from, applied: false };
    });
}

export async function GET() {
    const auth = await requireCrm();
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const db = auth.adminClient;
    try {
        const [{ data: props, error }, web, contacts] = await Promise.all([
            db.from('properties')
                .select('id, name, area, address, is_active, merged_into, check_in_time, check_out_time, minimum_stay, discount_rules, house_rules, check_in_instructions, room_types(id, name, price_per_night), rooms(id, unit_code, name, room_type_id, price_per_night, is_active)')
                .neq('is_deleted', true),
            websiteRoomIds(db),
            readCaretakerContacts(db),
        ]);
        if (error) throw new Error(error.message);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const list = ((props || []) as any[]).filter(p => !p.merged_into && (p.rooms || []).some((r: any) => r.is_active));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const roomIds = list.flatMap(p => (p.rooms || []).filter((r: any) => r.is_active).map((r: any) => r.id as string));

        const today = lagosToday();
        const [states, guests] = await Promise.all([roomStates(db, roomIds, today, addDays(today, 1)), guestsToday(db, roomIds, today)]);

        const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
        const buildings = list.map(p => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const types = new Map<string, any>((p.room_types || []).map((t: any) => [t.id, t]));
            const rooms = (p.rooms || [])
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                .filter((r: any) => r.is_active)
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                .map((r: any) => {
                    const t = r.room_type_id ? types.get(r.room_type_id) : null;
                    const st = states.get(r.id) || { free: true };
                    const g = guests.get(r.id);
                    const status = st.free ? 'free' : st.why === 'blocked' ? 'blocked' : st.why === 'paying' ? 'paying' : 'guest';
                    return {
                        id: r.id, code: r.unit_code || r.name, type: t?.name || null,
                        price: Number(t?.price_per_night ?? r.price_per_night ?? 0),
                        website: !!web?.has(r.id), status,
                        guest: g ? { name: g.name, until: day(g.until), overdue: g.until < today, leavingToday: g.until === today } : null,
                        note: st.free ? null : st.text || null,
                    };
                })
                .sort((a: { code: string }, b: { code: string }) => natural(a.code, b.code));
            const caretaker = pickCaretaker(contacts, p);
            return {
                id: p.id, name: p.name, area: p.area || '', address: (p.address || '').trim(), live: !!p.is_active,
                caretaker, checkIn: p.check_in_time || '2:00 PM', checkOut: p.check_out_time || '11:00 AM',
                minimumStay: Number(p.minimum_stay || 0), discounts: discountText(p.discount_rules),
                houseRules: (p.house_rules || '').trim(), instructions: (p.check_in_instructions || '').trim(),
                rooms,
            };
        }).sort((a, b) => Number(b.live) - Number(a.live) || natural(a.name, b.name));

        return NextResponse.json({ buildings, canEdit: auth.role === 'admin' });
    } catch (e) {
        console.error('[property-info]', e instanceof Error ? e.message : e);
        return NextResponse.json({ error: 'Could not load the properties right now. Try again.' }, { status: 500 });
    }
}

// Who is in each room tonight (or still in it past their check-out date).
async function guestsToday(db: Db, roomIds: string[], today: string) {
    const out = new Map<string, { name: string; until: string }>();
    for (let i = 0; i < roomIds.length; i += 150) {
        const { data, error } = await db.from('bookings').select('room_id, guest_name, check_in, check_out, status')
            .in('room_id', roomIds.slice(i, i + 150)).in('status', ['confirmed', 'paid', 'checked_in']).lte('check_in', today);
        if (error) throw new Error(error.message);
        for (const b of data || []) {
            const here = b.check_out > today || (b.status === 'checked_in' && b.check_out <= today);
            if (here && !out.has(b.room_id)) out.set(b.room_id, { name: b.guest_name, until: b.check_out });
        }
    }
    return out;
}

const putSchema = z.object({
    propertyId: z.string().uuid(),
    name: z.string().trim().min(2).max(40),
    phone: z.string().trim().max(20),
});

// An admin sets the caretaker for one building. The area fallback stays as it is.
export async function PUT(request: NextRequest) {
    const auth = await requireCrm();
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (auth.role !== 'admin') return NextResponse.json({ error: 'Only an admin can change a caretaker.' }, { status: 403 });
    const parsed = putSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Enter the caretaker\'s name and phone number.' }, { status: 400 });
    const { propertyId, name, phone } = parsed.data;
    const d = phone.replace(/\D/g, '');
    if (d.length < 10 || d.length > 13) return NextResponse.json({ error: 'Enter the full phone number, like 0803 123 4567.' }, { status: 400 });
    const db = auth.adminClient;
    try {
        const { data: prop } = await db.from('properties').select('id, name').eq('id', propertyId).neq('is_deleted', true).maybeSingle();
        if (!prop) return NextResponse.json({ error: 'That property was not found.' }, { status: 404 });
        const contacts = await readCaretakerContacts(db);
        const before = contacts.byProperty[propertyId] || null;
        const value = { ...contacts.raw, byProperty: { ...contacts.byProperty, [propertyId]: { name, phone } } };
        const { error } = await db.from('site_settings').upsert({ key: 'caretaker_contacts', value }, { onConflict: 'key' });
        if (error) throw new Error(error.message);
        await audit(db, auth.user.id, null, 'caretaker_contact_changed', { property: prop.name, propertyId, from: before, to: { name, phone } });
        return NextResponse.json({ success: true });
    } catch (e) {
        console.error('[property-info]', e instanceof Error ? e.message : e);
        return NextResponse.json({ error: 'Could not save right now. Try again.' }, { status: 500 });
    }
}
