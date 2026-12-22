import type { createAdminClient } from '@/lib/supabase/server';
import { readAll } from '@/lib/supabase/read-all';
import { lagosToday, overstayRooms, stayDates } from '@/lib/booking/hold';
import { addDays } from '@/lib/booking/limits';
import { isBlockedSlot } from '@/lib/booking/room-types';

// Which of several free rooms a stay goes into (owner, 22 Dec 2026). Until now it was a random one,
// so a two-night guest could land in a wide-open room while a two-night gap before another guest's
// arrival stayed empty. Now the stay goes where it leaves the fewest empty nights around it: a gap it
// fills exactly comes first, a room with nothing booked for weeks comes last and stays open for the
// guest who wants a long stay.

type Db = ReturnType<typeof createAdminClient>;

// how far either side of the stay to look; an empty stretch longer than this counts the same
export const FIT_HORIZON = 30;

// Empty nights left next to the stay in one room: the free nights straight before check-in (back to
// today, a night that has passed cannot be sold) plus the free nights straight after check-out.
export function fitGap(taken: Set<string>, checkIn: string, checkOut: string, today: string, horizon = FIT_HORIZON): number {
    let before = 0;
    for (let d = addDays(checkIn, -1); d >= today && before < horizon && !taken.has(d); d = addDays(d, -1)) before++;
    let after = 0;
    for (let d = checkOut; after < horizon && !taken.has(d); d = addDays(d, 1)) after++;
    return before + after;
}

// Tightest fit first; rooms that tie keep the order they came in (unit order). Rooms in `last` go to
// the back whatever their fit: a room whose guest is days past their check-out and still marked as
// inside is the last one to promise to somebody new.
export function sortByFit<T extends { id: string }>(
    units: T[], taken: Map<string, Set<string>>, checkIn: string, checkOut: string, today: string, horizon = FIT_HORIZON,
    last: Set<string> = new Set(),
): T[] {
    const none = new Set<string>();
    return units
        .map((u, i) => ({ u, i, late: last.has(u.id) ? 1 : 0, gap: fitGap(taken.get(u.id) || none, checkIn, checkOut, today, horizon) }))
        .sort((a, b) => a.late - b.late || a.gap - b.gap || a.i - b.i)
        .map(x => x.u);
}

// The same free rooms, tightest fit first. `units` must already be free for the whole stay (from
// findFreeUnits): this only orders them, it never adds or drops a room. If the nights around the stay
// cannot be read, the rooms come back in the order given, so a booking never fails because of this.
export async function tightestFirst<T extends { id: string }>(supabase: Db, units: T[], checkIn: string, checkOut: string): Promise<T[]> {
    if (units.length < 2) return units;
    try {
        const today = lagosToday();
        const early = addDays(checkIn, -FIT_HORIZON);
        const from = early > today ? early : today;
        const to = addDays(checkOut, FIT_HORIZON);          // exclusive
        const ids = units.map(u => u.id);
        const live = ['confirmed', 'paid', 'checked_in'];
        const [slots, direct, viaRooms, overstay, lateDirect, lateViaRooms] = await Promise.all([
            readAll((a, b) => supabase
                .from('availability')
                .select('room_id, date, status, booking:bookings(expires_at, status)')
                .in('room_id', ids).gte('date', from).lt('date', to)
                .order('date').order('room_id')
                .range(a, b)),
            // live bookings too, for a stay whose nights went missing from the calendar
            supabase.from('bookings').select('room_id, check_in, check_out').in('room_id', ids).in('status', live).lt('check_in', to).gt('check_out', from),
            supabase.from('booking_rooms').select('room_id, booking:bookings!inner(status, check_in, check_out)').in('room_id', ids)
                .in('booking.status', live).lt('booking.check_in', to).gt('booking.check_out', from),
            // a guest still in the room past their check-out date is there tonight
            from <= today ? overstayRooms(supabase, ids) : Promise.resolve(new Set<string>()),
            // guests marked as inside whose check-out day passed before today: their rooms go last
            supabase.from('bookings').select('room_id').in('room_id', ids).eq('status', 'checked_in').lt('check_out', today),
            supabase.from('booking_rooms').select('room_id, booking:bookings!inner(status, check_out)').in('room_id', ids)
                .eq('booking.status', 'checked_in').lt('booking.check_out', today),
        ]);
        if (direct.error || viaRooms.error) throw new Error('bookings read failed');
        const overdue = new Set<string>([
            ...((lateDirect.data || []) as { room_id: string }[]).map(b => b.room_id),
            ...((lateViaRooms.data || []) as { room_id: string }[]).map(r => r.room_id),
        ]);

        const taken = new Map<string, Set<string>>();
        const mark = (roomId: string, date: string) => {
            if (!taken.has(roomId)) taken.set(roomId, new Set());
            taken.get(roomId)!.add(date);
        };
        const now = new Date();
        for (const s of slots as unknown as Array<{ room_id: string; date: string; status: string; booking?: { expires_at: string | null; status?: string | null } | null }>) {
            // an unpaid 10-minute checkout is not a neighbour yet: most are never paid, and packing a
            // stay against one would open a fresh room for nothing
            if (s.status !== 'held' && isBlockedSlot(s, now)) mark(s.room_id, String(s.date).slice(0, 10));
        }
        for (const b of (direct.data || []) as { room_id: string; check_in: string; check_out: string }[]) {
            for (const d of stayDates(b.check_in, b.check_out)) mark(b.room_id, d);
        }
        for (const r of (viaRooms.data || []) as unknown as { room_id: string; booking: { check_in: string; check_out: string } | null }[]) {
            if (r.booking) for (const d of stayDates(r.booking.check_in, r.booking.check_out)) mark(r.room_id, d);
        }
        // a guest due out today who has not been checked out yet is still a neighbour for tonight
        for (const id of overstay) if (!overdue.has(id)) mark(id, today);

        return sortByFit(units, taken, checkIn, checkOut, today, FIT_HORIZON, overdue);
    } catch (e) {
        console.error('[fit] could not read the nights around the stay, keeping unit order:', e instanceof Error ? e.message : e);
        return units;
    }
}
