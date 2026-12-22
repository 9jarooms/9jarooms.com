import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOps, canAccessProperty } from '@/lib/auth/require-ops';
import { staffDirectory, displayName } from '@/lib/staff-names';
import { onlineBookingOpen } from '@/lib/booking/quote';
import { checkStayDates, ONLINE_MAX_NIGHTS } from '@/lib/booking/limits';
import { lagosToday } from '@/lib/booking/hold';
import { linkRooms, linkPrice, roomStates, otherFreeRooms, newLinkCode, shortLink, LINK_DAYS } from '@/lib/booking/booking-links';

// Booking links for website rooms, made by staff in the app (owner, 17 Dec 2026).
// GET  ?in&out   the website rooms with what each one is doing on those nights, and my recent links
// POST           a link for one room and dates, refused when anyone has the room or is paying for it

const LONG = `The website takes stays of up to ${ONLINE_MAX_NIGHTS} nights. For a longer stay, speak to an admin.`;

export async function GET(request: NextRequest) {
    const auth = await requireOps();
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const db = auth.adminClient;
    const q = request.nextUrl.searchParams;
    const checkIn = q.get('in'), checkOut = q.get('out');
    const range = checkStayDates(checkIn, checkOut, ONLINE_MAX_NIGHTS, LONG);
    if ('error' in range) return NextResponse.json({ error: range.error }, { status: 400 });
    try {
        const rooms = (await linkRooms(db)).filter(r => canAccessProperty(auth, r.propertyId));
        const [states, online, mine] = await Promise.all([
            roomStates(db, rooms.map(r => r.id), checkIn!, checkOut!), onlineBookingOpen(db), myLinks(db, auth.user.id),
        ]);
        return NextResponse.json({ rooms: rooms.map(r => ({ ...r, state: states.get(r.id) })), online, isAdmin: auth.role === 'admin', mine });
    } catch (e) {
        console.error('[booking-links]', e instanceof Error ? e.message : e);
        return NextResponse.json({ error: 'Could not check the rooms right now. Try again.' }, { status: 500 });
    }
}

const postSchema = z.object({ roomId: z.string().uuid(), checkIn: z.string(), checkOut: z.string() });

export async function POST(request: NextRequest) {
    const auth = await requireOps();
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const db = auth.adminClient;
    const parsed = postSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Pick a room and the dates' }, { status: 400 });
    const { roomId, checkIn, checkOut } = parsed.data;
    const range = checkStayDates(checkIn, checkOut, ONLINE_MAX_NIGHTS, LONG);
    if ('error' in range) return NextResponse.json({ error: range.error }, { status: 400 });
    if (checkIn < lagosToday()) return NextResponse.json({ error: 'The check-in date has passed. Pick today or later.' }, { status: 400 });

    try {
        const room = (await linkRooms(db)).find(r => r.id === roomId);
        if (!room) return NextResponse.json({ error: 'That is not a website room. Book it in the app as usual.' }, { status: 409 });
        if (!canAccessProperty(auth, room.propertyId)) return NextResponse.json({ error: 'That building is not one of yours. Ask a customer rep or admin.' }, { status: 403 });
        if (room.problem) return NextResponse.json({ error: room.problem }, { status: 409 });
        // an admin can make one while payments are off, to test a real booking
        if (auth.role !== 'admin' && !(await onlineBookingOpen(db))) {
            return NextResponse.json({ error: 'Online payment is not switched on yet, so the guest could not pay. Ask an admin.' }, { status: 409 });
        }
        const state = (await roomStates(db, [roomId], checkIn, checkOut)).get(roomId)!;
        if (!state.free) {
            const others = await otherFreeRooms(db, room, checkIn, checkOut);
            return NextResponse.json({ error: `${room.label} is ${state.text}. No link was made.`, taken: true, others }, { status: 409 });
        }
        const price = await linkPrice(db, room, checkIn, checkOut);
        if (price.minimumStay && price.nights < price.minimumStay) return NextResponse.json({ error: `The minimum stay here is ${price.minimumStay} nights.` }, { status: 400 });

        // the same room already offered to another guest by a colleague: both links work, first to pay wins
        const { data: recent } = await db.from('audit_log').select('actor, at, detail').eq('action', 'booking_link').eq('detail->>roomId', roomId)
            .neq('actor', auth.user.id).gte('at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).order('at', { ascending: false }).limit(50);
        const clash = (recent || []).find(r => { const d = r.detail as { checkIn: string; checkOut: string }; return d.checkIn < checkOut && d.checkOut > checkIn; });
        const alsoSentBy = clash?.actor ? displayName((await staffDirectory(db)).byId.get(clash.actor)) : null;

        const code = newLinkCode();
        // the link is the record that earns the commission: no record, no link
        const { error } = await db.from('audit_log').insert({
            actor: auth.user.id, booking_id: null, action: 'booking_link',
            detail: { code, roomId, roomTypeId: room.roomTypeId, propertyId: room.propertyId, room: room.label, checkIn, checkOut, total: price.total },
        });
        if (error) throw new Error(error.message);
        return NextResponse.json({
            success: true, code, link: shortLink(code), room: room.label, typeName: room.typeName, area: room.area,
            checkIn, checkOut, nights: price.nights, total: price.total, alsoSentBy, days: LINK_DAYS,
        });
    } catch (e) {
        console.error('[booking-links]', e instanceof Error ? e.message : e);
        return NextResponse.json({ error: 'Could not make the link right now. Try again.' }, { status: 500 });
    }
}

// This person's links from the last week and what became of each one.
async function myLinks(db: Parameters<typeof linkRooms>[0], userId: string) {
    const { data: links } = await db.from('audit_log').select('at, detail').eq('action', 'booking_link').eq('actor', userId)
        .gte('at', new Date(Date.now() - LINK_DAYS * 86_400_000).toISOString()).order('at', { ascending: false }).limit(15);
    if (!links?.length) return [];
    type D = { code: string; room: string; checkIn: string; checkOut: string; total: number };
    const codes = links.map(l => (l.detail as D).code);
    const { data: uses } = await db.from('audit_log').select('detail, booking:bookings(guest_name, status, expires_at)').eq('action', 'booking_link_used').in('detail->>code', codes);
    type Use = { detail: { code: string }; booking: { guest_name: string; status: string; expires_at: string | null } | null };
    const now = Date.now(), today = lagosToday();
    return links.map(l => {
        const d = l.detail as D;
        const bs = ((uses || []) as unknown as Use[]).filter(u => u.detail.code === d.code && u.booking).map(u => u.booking!);
        const paid = bs.find(b => ['paid', 'confirmed', 'checked_in', 'completed'].includes(b.status));
        const paying = bs.find(b => b.status === 'pending' && (!b.expires_at || new Date(b.expires_at).getTime() > now));
        const state = paid ? 'paid' : paying ? 'paying' : d.checkIn < today ? 'over' : bs.length ? 'not_paid' : 'sent';
        return { code: d.code, link: shortLink(d.code), room: d.room, checkIn: d.checkIn, checkOut: d.checkOut, total: d.total, at: l.at, state, guest: (paid || paying)?.guest_name || null };
    });
}
