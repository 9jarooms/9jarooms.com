import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCrm } from '@/lib/auth/require-crm';
import { audit, logPrice } from '@/lib/booking/crm-ops';
import { lagosToday } from '@/lib/booking/hold';
import { pushToAdmins } from '@/lib/push';

// Move rooms to another building (audit 9 Dec, B1-02).
// The SAME room is moved: its id, calendar, past stays and upcoming guests go with it, so one door never
// ends up with two calendars (which is what happens when a room is added again under the new building).
// Upcoming and current guests of the room now belong to the new building, so their confirmation
// carries its address. The rooms join a group there (existing, or a new one with a name and price).
const schema = z.object({
    unitIds: z.array(z.string().uuid()).min(1).max(50),
    toPropertyId: z.string().uuid(),
    roomTypeId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(80).optional(),
    pricePerNight: z.number().positive().optional(),
    // the person saw that some rooms change price and wants it anyway
    confirmPrice: z.boolean().optional(),
}).refine(b => b.roomTypeId || (b.name && b.pricePerNight), { message: 'Pick a group in the new building, or give a new group a name and price' });

const LIVE = ['pending', 'confirmed', 'paid', 'checked_in'];

export async function POST(request: NextRequest) {
    const auth = await requireCrm({ caretakers: true });
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    // it changes which address upcoming guests are sent: admins and customer reps only
    if (auth.role === 'caretaker') return NextResponse.json({ error: 'Ask a customer rep or admin to move rooms between buildings' }, { status: 403 });
    const supabase = auth.adminClient!;
    const parsed = schema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid input' }, { status: 400 });
    const body = parsed.data;
    const unitIds = [...new Set(body.unitIds)];

    const { data: target } = await supabase.from('properties').select('id, name').eq('id', body.toPropertyId).eq('is_deleted', false).maybeSingle();
    if (!target) return NextResponse.json({ error: 'Building not found' }, { status: 404 });

    const { data: units } = await supabase.from('rooms')
        .select('id, property_id, room_type_id, unit_code, name, price_per_night, is_active').in('id', unitIds);
    if (!units || units.length !== unitIds.length || units.some(u => u.is_active === false)) {
        return NextResponse.json({ error: 'Some of those rooms no longer exist' }, { status: 400 });
    }
    const from = [...new Set(units.map(u => u.property_id))];
    if (from.length !== 1) return NextResponse.json({ error: 'Move rooms from one building at a time' }, { status: 400 });
    if (from[0] === target.id) return NextResponse.json({ error: 'Those rooms are already in this building' }, { status: 400 });
    const { data: source } = await supabase.from('properties').select('id, name').eq('id', from[0]).single();

    // a room number can only be used once per building
    const norm = (c: string | null) => (c || '').toUpperCase().replace(/\s+/g, ' ').trim();
    const { data: there } = await supabase.from('rooms').select('unit_code').eq('property_id', target.id).eq('is_active', true);
    const clash = units.filter(u => (there || []).some(r => norm(r.unit_code) === norm(u.unit_code)));
    if (clash.length) return NextResponse.json({ error: `${target.name} already has a room called ${clash.map(u => u.unit_code).join(', ')}. Rename one of them first.` }, { status: 409 });

    // the group the rooms join in the new building, and its price
    let typeId = body.roomTypeId;
    let price: number;
    let groupName: string;
    if (typeId) {
        const { data: t } = await supabase.from('room_types').select('id, name, property_id, price_per_night').eq('id', typeId).single();
        if (!t || t.property_id !== target.id) return NextResponse.json({ error: `That group is not in ${target.name}` }, { status: 404 });
        price = Number(t.price_per_night); groupName = t.name;
    } else {
        price = body.pricePerNight!; groupName = body.name!;
    }
    const label = (u: { unit_code: string | null; name: string }) => u.unit_code || u.name;
    const repriced = units.filter(u => u.price_per_night != null && Number(u.price_per_night) !== price);
    if (repriced.length && !body.confirmPrice) {
        return NextResponse.json({
            error: `${repriced.map(u => `${label(u)} is ₦${Math.round(Number(u.price_per_night)).toLocaleString('en-NG')}`).join(', ')} now. In ${groupName} it becomes ₦${Math.round(price).toLocaleString('en-NG')}. Confirm to change the price.`,
            warning: 'price',
        }, { status: 409 });
    }

    // current and upcoming guests of these rooms move with them. A whole-flat booking that also uses a
    // room that is staying behind cannot be split across two buildings.
    const today = lagosToday();
    const { data: direct } = await supabase.from('bookings').select('id, guest_name, room_id, status, check_out')
        .in('room_id', unitIds).in('status', LIVE);
    // only live bookings, read through the join (never the rooms' whole history)
    const { data: viaRooms, error: viaErr } = await supabase.from('booking_rooms')
        .select('booking:bookings!inner(id, guest_name, room_id, status, check_out)').in('room_id', unitIds).in('booking.status', LIVE);
    if (viaErr) return NextResponse.json({ error: `Could not check the rooms' guests: ${viaErr.message}` }, { status: 500 });
    const bundles = ((viaRooms || []) as unknown as { booking: { id: string; guest_name: string; room_id: string; status: string; check_out: string } }[]).map(r => r.booking);
    const live = new Map<string, { id: string; guest_name: string; status: string; check_out: string }>();
    for (const b of [...(direct || []), ...bundles]) if (b.status === 'checked_in' || b.check_out >= today) live.set(b.id, b);
    if (live.size) {
        const { data: allRooms } = await supabase.from('booking_rooms').select('booking_id, room_id').in('booking_id', [...live.keys()]);
        for (const b of live.values()) {
            const rooms = (allRooms || []).filter(r => r.booking_id === b.id).map(r => r.room_id);
            if (rooms.some(r => !unitIds.includes(r))) {
                return NextResponse.json({ error: `${b.guest_name} has a whole-flat booking that also uses a room you are not moving. Move all of that flat's rooms together, or wait until the stay is over.` }, { status: 409 });
            }
        }
    }

    if (!typeId) {
        const { data: last } = await supabase.from('room_types').select('sort_order').eq('property_id', target.id).order('sort_order', { ascending: false }).limit(1);
        const { data: t, error } = await supabase.from('room_types').insert({
            property_id: target.id, name: groupName, price_per_night: price,
            sort_order: ((last?.[0]?.sort_order) || 0) + 1, images: [], is_active: true,
        }).select('id').single();
        if (error || !t) return NextResponse.json({ error: error?.message || 'Could not create the group' }, { status: 500 });
        typeId = t.id;
    }

    const { error: moveErr } = await supabase.from('rooms')
        .update({ property_id: target.id, room_type_id: typeId, price_per_night: price }).in('id', unitIds);
    if (moveErr) return NextResponse.json({ error: moveErr.message }, { status: 500 });
    const guestIds = [...live.keys()];
    if (guestIds.length) {
        const { error: bErr } = await supabase.from('bookings').update({ property_id: target.id, room_type_id: typeId }).in('id', guestIds);
        if (bErr) return NextResponse.json({ error: `The rooms moved, but their guests could not be moved with them: ${bErr.message}. Tell an admin.` }, { status: 500 });
    }

    await audit(supabase, auth.user!.id, null, 'rooms_moved', {
        rooms: units.map(label).join(', '), from: source?.name, to: target.name, group: groupName, guests: guestIds.length,
    });
    for (const u of units) await logPrice(supabase, auth.user!.id, label(u), Number(u.price_per_night), price, { quiet: true });
    await pushToAdmins(supabase, 'Rooms moved to another building',
        `${units.map(label).join(', ')}: ${source?.name} → ${target.name}${guestIds.length ? `. ${guestIds.length} current or upcoming guest${guestIds.length === 1 ? '' : 's'} now get ${target.name}'s address` : ''}${repriced.length ? `. Price now ₦${Math.round(price).toLocaleString('en-NG')}` : ''}`,
        auth.user!.id);

    // tidy groups left empty in the old building
    const old = [...new Set(units.map(u => u.room_type_id).filter((x): x is string => !!x))];
    for (const id of old) {
        const { count: left } = await supabase.from('rooms').select('id', { count: 'exact', head: true }).eq('room_type_id', id);
        if (left) continue;
        const { count: used } = await supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('room_type_id', id);
        if (used) await supabase.from('room_types').update({ is_active: false }).eq('id', id);
        else await supabase.from('room_types').delete().eq('id', id);
    }

    return NextResponse.json({ success: true, roomTypeId: typeId, guestsMoved: guestIds.length });
}
