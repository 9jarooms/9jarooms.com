import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCrm } from '@/lib/auth/require-crm';
import { inScope, NOT_YOURS } from '@/lib/auth/scope';
import { audit, logPrice, updateBooking } from '@/lib/booking/crm-ops';
import { claimDates, stayDates, overstayRooms, roomsOfBooking } from '@/lib/booking/hold';
import { pushToAdmins } from '@/lib/push';
import { operatedInventory } from '@/lib/booking/occupancy';
import { websiteRoomIds } from '@/lib/booking/website-rooms';

// Every property staff operate, with its units and groups (room types), for the "Rooms & prices" screen.
export async function GET() {
    const auth = await requireCrm({ caretakers: true });
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const supabase = auth.adminClient!;
    const inv = await operatedInventory(supabase);
    const props = inv.properties.filter(p => inScope(auth.propertyIds, p.id)), units = inv.units, types = inv.types;
    const full = props.map(p => ({ id: p.id, images: p.images }));
    const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
    return NextResponse.json({
        properties: props.map(p => ({
            id: p.id, name: p.name, area: p.area, live: !!p.is_active,
            wholePrice: p.whole_apartment_price != null ? Number(p.whole_apartment_price) : null,
            twoBedPrice: p.two_bed_price != null ? Number(p.two_bed_price) : null,
            photos: (full.find(f => f.id === p.id)?.images || []).length,
            units: units.filter(u => u.property_id === p.id)
                .map(u => ({ id: u.id, code: u.unit_code || u.name, typeId: u.room_type_id, price: u.price_per_night != null ? Number(u.price_per_night) : null }))
                .sort((a, b) => natural(a.code, b.code)),
            groups: types.filter(t => t.property_id === p.id)
                .map(t => ({ id: t.id, name: t.name, price: Number(t.price_per_night), live: t.is_active !== false, images: t.images || [] })),
        })),
    });
}

// ------------------------------------------------------------------
// Add rooms to a property: one or more codes (e.g. "9A, 9B, 9C"), either into an existing group
// (they take its price) or each into its own new group at the given price. A code that was removed
// before is switched back on instead of duplicated.
// ------------------------------------------------------------------
const addSchema = z.object({
    propertyId: z.string().uuid(),
    codes: z.array(z.string().trim().min(1).max(30)).min(1).max(50),
    roomTypeId: z.string().uuid().optional(),
    pricePerNight: z.number().positive().optional(),
}).refine(b => b.roomTypeId || b.pricePerNight, { message: 'Pick a group, or give the price per night' });

export async function POST(request: NextRequest) {
    const auth = await requireCrm({ caretakers: true });
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const supabase = auth.adminClient!;
    const parsed = addSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid input' }, { status: 400 });
    const { propertyId, roomTypeId, pricePerNight } = parsed.data;
    if (!inScope(auth.propertyIds, propertyId)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
    const codes = [...new Set(parsed.data.codes.map(c => c.toUpperCase().replace(/\s+/g, ' ')))];

    const { data: prop } = await supabase.from('properties').select('id, name, max_guests').eq('id', propertyId).eq('is_deleted', false).single();
    if (!prop) return NextResponse.json({ error: 'Property not found' }, { status: 404 });

    let price = pricePerNight ?? 0;
    if (roomTypeId) {
        const { data: t } = await supabase.from('room_types').select('property_id, price_per_night').eq('id', roomTypeId).single();
        if (!t || t.property_id !== propertyId) return NextResponse.json({ error: 'Group not found in this property' }, { status: 404 });
        price = Number(t.price_per_night);
    }

    const { data: existing } = await supabase.from('rooms').select('id, unit_code, is_active').eq('property_id', propertyId);
    const norm = (c: string | null) => (c || '').toUpperCase().replace(/\s+/g, ' ');
    const clash = codes.filter(c => (existing || []).some(r => r.is_active && norm(r.unit_code) === c));
    if (clash.length) return NextResponse.json({ error: `Already in this property: ${clash.join(', ')}` }, { status: 409 });

    const { data: last } = await supabase.from('room_types').select('sort_order').eq('property_id', propertyId).order('sort_order', { ascending: false }).limit(1);
    let order = (last?.[0]?.sort_order || 0);
    const added: string[] = [];
    for (const code of codes) {
        let typeId = roomTypeId;
        if (!typeId) {
            const { data: t, error } = await supabase.from('room_types').insert({
                property_id: propertyId, name: code, price_per_night: price, max_guests: prop.max_guests || 2,
                sort_order: ++order, images: [], is_active: true,
            }).select('id').single();
            if (error || !t) return NextResponse.json({ error: error?.message || 'Could not create the group' }, { status: 500 });
            typeId = t.id;
        }
        const old = (existing || []).find(r => !r.is_active && norm(r.unit_code) === code);
        const row = { room_type_id: typeId, price_per_night: price, is_active: true, unit_code: code, name: `Unit ${code}` };
        const { error } = old
            ? await supabase.from('rooms').update(row).eq('id', old.id)
            : await supabase.from('rooms').insert({ ...row, property_id: propertyId, max_guests: prop.max_guests || 2 });
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        added.push(code);
    }
    await audit(supabase, auth.user!.id, null, 'rooms_added', { rooms: added.join(', '), property: prop.name });
    await logPrice(supabase, auth.user!.id, `${added.join(', ')}, ${prop.name}`, null, price);
    return NextResponse.json({ success: true, added });
}

// ------------------------------------------------------------------
// Remove rooms: switched off (kept for history: past bookings, payments, the daily log), never erased.
// A room with a current or upcoming booking needs somewhere for those guests: moveTo names, for each
// such room, another room of the same property; its guests are moved there first (each move is
// checked and logged like any other), then the room is removed. Groups left empty are tidied away.
// ------------------------------------------------------------------
export async function DELETE(request: NextRequest) {
    const auth = await requireCrm({ caretakers: true });
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const supabase = auth.adminClient!;
    const body = await request.json().catch(() => ({}));
    const ids = z.array(z.string().uuid()).min(1).max(100).safeParse(body.roomIds);
    if (!ids.success) return NextResponse.json({ error: 'Pick the rooms to remove' }, { status: 400 });
    // a website room removed and added back under a new code would quietly leave the website list and
    // become sellable by hand (review 18 Dec): only an admin removes one
    if (auth.role !== 'admin') {
        const web = await websiteRoomIds(supabase);
        if (web && ids.data.some(id => web.has(id))) return NextResponse.json({ error: 'Website rooms can only be removed by an admin.' }, { status: 403 });
    }

    const today = new Date(Date.now() + 60 * 60 * 1000).toISOString().slice(0, 10);   // Lagos
    const { data: rooms } = await supabase.from('rooms').select('id, unit_code, name, room_type_id, property_id').in('id', ids.data);
    if (auth.propertyIds && (rooms || []).some(r => !inScope(auth.propertyIds, r.property_id))) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
    const { data: live } = await supabase.from('bookings').select('id, room_id, guest_name, check_in, check_out, property_id, status')
        .in('room_id', ids.data).in('status', ['pending', 'confirmed', 'paid', 'checked_in']).gte('check_out', today);
    // rooms locked inside a whole-flat booking count too
    const { data: cells } = await supabase.from('availability').select('room_id, booking_id').in('room_id', ids.data).gte('date', today).not('booking_id', 'is', null);
    const label = (id: string) => { const r = (rooms || []).find(x => x.id === id); return r?.unit_code || r?.name || 'room'; };
    const flatOnly = [...new Set((cells || []).filter(c => !(live || []).some(b => b.id === c.booking_id)).map(c => c.room_id))];
    if (flatOnly.length) return NextResponse.json({ error: `${flatOnly.map(label).join(', ')} is part of a whole-flat booking. Finish or change that booking first.` }, { status: 409 });

    if (live?.length) {
        // each booking still open on these rooms needs a decision: move the guest (from tonight on, the
        // nights already slept stay where they were), or, for a guest who never arrived, close it
        const guests = live.map(b => ({
            bookingId: b.id, roomId: b.room_id, code: label(b.room_id), guest: b.guest_name, checkIn: b.check_in, checkOut: b.check_out,
            kind: b.status === 'checked_in' ? 'staying' : b.check_in < today ? 'never_came' : 'upcoming',
        }));
        const parsed = z.record(z.string().uuid(), z.union([z.string().uuid(), z.literal('close')])).safeParse(body.plan || {});
        const plan = parsed.success ? parsed.data : {};
        if (guests.some(g => !plan[g.bookingId])) {
            return NextResponse.json({ error: `Some bookings are still open on ${[...new Set(guests.map(g => g.code))].join(', ')}. Say what happens to each one.`, guests }, { status: 409 });
        }
        for (const g of guests) {
            const b = live.find(x => x.id === g.bookingId)!;
            const act = plan[g.bookingId];
            if (act === 'close') {
                if (g.kind !== 'never_came') return NextResponse.json({ error: `${g.guest} is not a guest who never arrived: move them instead.` }, { status: 400 });
                const r = await updateBooking(supabase, b.id, { status: b.status === 'pending' ? 'cancelled' : 'no_show' }, auth.user!.id, auth.role);
                if (!r.ok) return NextResponse.json({ error: `${g.guest}: ${r.error}` }, { status: 409 });
                continue;
            }
            if (ids.data.includes(act)) return NextResponse.json({ error: 'Move the guests to a room you are keeping' }, { status: 400 });
            const r = b.check_in < today ? await moveRestOfStay(supabase, b, act, today, auth.user!.id, auth.role) : await updateBooking(supabase, b.id, { roomId: act }, auth.user!.id, auth.role);
            if (!r.ok) {
                const { data: t } = await supabase.from('rooms').select('unit_code, name').eq('id', act).single();
                return NextResponse.json({ error: `${g.guest} could not be moved to ${t?.unit_code || t?.name || 'that room'}: ${r.error}` }, { status: 409 });
            }
        }
    }

    // switched off and detached from its group (the group's photos/price stay with the remaining rooms)
    const { error } = await supabase.from('rooms').update({ is_active: false, room_type_id: null }).in('id', ids.data);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await supabase.from('availability').delete().in('room_id', ids.data).gte('date', today).is('booking_id', null);   // future cleaning/maintenance blocks

    for (const typeId of [...new Set((rooms || []).map(r => r.room_type_id).filter((x): x is string => !!x))]) {
        const { count: left } = await supabase.from('rooms').select('id', { count: 'exact', head: true }).eq('room_type_id', typeId).eq('is_active', true);
        if (left) continue;
        const { count: used } = await supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('room_type_id', typeId);
        if (used) await supabase.from('room_types').update({ is_active: false }).eq('id', typeId);   // old bookings point at it: hide
        else await supabase.from('room_types').delete().eq('id', typeId);
    }
    const removed = (rooms || []).map(r => r.unit_code || r.name);
    await audit(supabase, auth.user!.id, null, 'rooms_removed', { rooms: removed.join(', ') });
    await pushToAdmins(supabase, 'Rooms removed from use', removed.join(', '), auth.user!.id);
    return NextResponse.json({ success: true, removed });
}

// A stay already under way moves from tonight: the new room takes the nights still to come, the nights
// already slept stay on the old room (history and the daily log stay true).
async function moveRestOfStay(supabase: any, b: { id: string; room_id: string; property_id: string; guest_name: string; check_in: string; check_out: string },
    target: string, today: string, actor: string, role?: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const { data: room } = await supabase.from('rooms').select('property_id, is_active, room_type_id').eq('id', target).single();
    if (!room || room.property_id !== b.property_id || room.is_active === false) return { ok: false, error: 'that room is not in this property' };
    // the same rule as any move: only an admin puts a guest into a website-only room
    if (role !== 'admin' && (await websiteRoomIds(supabase))?.has(target)) return { ok: false, error: 'that is a website-only room (an admin can move them there)' };
    if ((await roomsOfBooking(supabase, b)).length > 1) return { ok: false, error: 'it is a whole-flat booking' };
    if ((await overstayRooms(supabase, [target])).has(target)) return { ok: false, error: 'a guest is still checked in there past their check-out' };
    const nights = stayDates(today, b.check_out);
    if (nights.length) {
        const conflicts = await claimDates(supabase, [target], nights, 'booked', b.id);
        if (conflicts.length) {
            await supabase.from('availability').delete().eq('booking_id', b.id).eq('room_id', target);
            return { ok: false, error: `not free on ${conflicts[0].date}` };
        }
        await supabase.from('availability').delete().eq('booking_id', b.id).eq('room_id', b.room_id).gte('date', today);
    }
    await supabase.from('bookings').update({ room_id: target, room_type_id: room.room_type_id ?? null }).eq('id', b.id);
    await supabase.from('booking_rooms').update({ room_id: target }).eq('booking_id', b.id).eq('room_id', b.room_id);
    await audit(supabase, actor, b.id, 'stay_changed', { from: `${b.check_in} → ${b.check_out}`, to: `${b.check_in} → ${b.check_out}`, roomChanged: true, fromTonight: true });
    return { ok: true };
}
