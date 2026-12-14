import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireCrm } from '@/lib/auth/require-crm';
import { audit } from '@/lib/booking/crm-ops';
import { pushToAdmins } from '@/lib/push';
import { lagosToday } from '@/lib/booking/hold';
import { isBlockedSlot } from '@/lib/booking/room-types';
import { onlineBookingOpen } from '@/lib/booking/quote';
import { websiteRoomIds, WEBSITE_ROOMS_KEY } from '@/lib/booking/website-rooms';

// The Website rooms page (pilot, 14 Dec 2026). Everyone in the console sees which rooms are website-only
// (and makes booking links for them); only an admin changes the list.

export async function GET() {
    const auth = await requireCrm();
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const db = auth.adminClient;

    const [{ data: props }, only, online] = await Promise.all([
        db.from('properties')
            .select('id, name, area, address, is_active, is_deleted, merged_into, room_types(id, name, price_per_night, is_active), rooms(id, unit_code, name, room_type_id, is_active)')
            .neq('is_deleted', true),
        websiteRoomIds(db),
        onlineBookingOpen(db),
    ]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const list = ((props || []) as any[]).filter(p => !p.merged_into && (p.rooms || []).some((r: any) => r.is_active && r.room_type_id));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const roomIds = list.flatMap(p => (p.rooms || []).filter((r: any) => r.is_active).map((r: any) => r.id as string));

    // who is in / booked tonight, so the page shows which website rooms are still free
    const today = lagosToday();
    const taken = new Set<string>();
    for (let i = 0; i < roomIds.length; i += 150) {
        const { data: slots } = await db.from('availability')
            .select('room_id, date, status, booking:bookings(expires_at, status)')
            .in('room_id', roomIds.slice(i, i + 150)).eq('date', today);
        const now = new Date();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const s of (slots || []) as any[]) if (isBlockedSlot(s, now)) taken.add(s.room_id);
    }

    const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    const buildings = list.map(p => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const types = new Map<string, any>((p.room_types || []).map((t: any) => [t.id, t]));
        const units = (p.rooms || [])
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .filter((r: any) => r.is_active && r.room_type_id && types.get(r.room_type_id)?.is_active !== false)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .map((r: any) => ({
                id: r.id as string,
                code: (r.unit_code || r.name || '') as string,
                typeId: r.room_type_id as string,
                typeName: (types.get(r.room_type_id)?.name || '') as string,
                price: Number(types.get(r.room_type_id)?.price_per_night || 0),
                website: !!only?.has(r.id),
                freeTonight: !taken.has(r.id),
            }))
            .sort((a: { code: string }, b: { code: string }) => natural(a.code, b.code));
        return {
            id: p.id as string, name: p.name as string, area: (p.area || '') as string,
            live: !!p.is_active, hasAddress: !!String(p.address || '').trim(), units,
        };
    }).filter(b => b.units.length > 0).sort((a, b) => natural(a.area + a.name, b.area + b.name));

    return NextResponse.json({ buildings, configured: !!only, online, canEdit: auth.role === 'admin' });
}

const putSchema = z.object({ roomIds: z.array(z.string().uuid()).max(300) });

export async function PUT(request: NextRequest) {
    const auth = await requireCrm();
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (auth.role !== 'admin') return NextResponse.json({ error: 'Only an admin can change the website rooms.' }, { status: 403 });
    const parsed = putSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
    const db = auth.adminClient;
    const wanted = [...new Set(parsed.data.roomIds)];

    const { data: rooms } = wanted.length
        ? await db.from('rooms').select('id, unit_code, property_id, is_active').in('id', wanted)
        : { data: [] as { id: string; unit_code: string | null; property_id: string; is_active: boolean }[] };
    const good = (rooms || []).filter(r => r.is_active !== false);
    if (good.length !== wanted.length) return NextResponse.json({ error: 'Some of those rooms are no longer in use. Refresh the page.' }, { status: 409 });

    const before = await websiteRoomIds(db);
    const { error } = await db.from('site_settings').upsert({ key: WEBSITE_ROOMS_KEY, value: { roomIds: wanted } }, { onConflict: 'key' });
    if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 });

    // Only buildings with website rooms are on the website, and only with an address (a paying guest is
    // sent it at once). Every room stays in the staff app and the console either way (they list every
    // building staff run, on the website or not).
    const withRooms = new Set(good.map(r => r.property_id));
    const { data: props } = await db.from('properties').select('id, name, address, is_active, is_deleted, merged_into').neq('is_deleted', true);
    const needAddress: string[] = [];
    const nowLive: string[] = [];
    for (const p of props || []) {
        if (p.merged_into) continue;
        const hasAddress = !!String(p.address || '').trim();
        const live = withRooms.has(p.id) && hasAddress;
        if (withRooms.has(p.id) && !hasAddress) needAddress.push(p.name);
        if (live) nowLive.push(p.name);
        if (!!p.is_active !== live) await db.from('properties').update({ is_active: live }).eq('id', p.id);
    }

    const added = wanted.filter(id => !before?.has(id)).length;
    const removed = before ? [...before].filter(id => !wanted.includes(id)).length : 0;
    await audit(db, auth.user.id, null, 'site_changed', { what: 'website rooms', rooms: good.map(r => r.unit_code), added, removed });
    revalidatePath('/', 'layout');   // the home page, /rooms and room pages show the new list at once
    await pushToAdmins(db, 'Website rooms changed', `${wanted.length} rooms are now sold only on the website.`, auth.user.id);
    return NextResponse.json({ success: true, count: wanted.length, live: nowLive, needAddress });
}
