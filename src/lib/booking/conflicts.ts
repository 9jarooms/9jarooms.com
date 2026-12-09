import type { createAdminClient } from '@/lib/supabase/server';
import { stayDates, lagosToday } from '@/lib/booking/hold';

type Db = ReturnType<typeof createAdminClient>;

// Double-booking watch (audit 9 Dec, B1 runbook). Read-only: it finds problems, it never changes them.
//  two_guests  : two live bookings say they have the same room on the same night
//  not_held    : a confirmed / paid / in-house booking has a night that is not held for it in the
//                calendar, so the app would sell that room again
// Looks at tonight and the next HORIZON nights. Used by the 5-minute job (alerts) and the Today screen.
export interface Clash {
    kind: 'two_guests' | 'not_held';
    key: string;                      // stable id, so one problem is alerted once
    roomId: string; code: string; propertyId: string | null;
    date: string;                     // first night affected
    nights: number;                   // how many nights affected
    bookings: { id: string; guest: string; status: string }[];
}

const HORIZON = 120;
const LIVE = ['pending', 'confirmed', 'paid', 'checked_in'];

export async function findClashes(supabase: Db, propertyIds?: string[], horizonDays = HORIZON): Promise<Clash[]> {
    const today = lagosToday();
    const end = new Date(Date.parse(`${today}T00:00:00Z`) + horizonDays * 86_400_000).toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();
    const settled = new Date(Date.now() - 2 * 60 * 1000).toISOString();

    type Row = { id: string; guest_name: string | null; status: string; room_id: string | null; property_id: string | null; check_in: string; check_out: string; expires_at: string | null; created_at: string | null };
    const raw: Row[] = [];
    for (let from = 0; ; from += 1000) {
        let q = supabase.from('bookings')
            .select('id, guest_name, status, room_id, property_id, check_in, check_out, expires_at, created_at')
            .in('status', LIVE).lt('check_in', end).gt('check_out', today)
            .order('id').range(from, from + 999);
        if (propertyIds?.length) q = q.in('property_id', propertyIds);
        const { data } = await q;
        raw.push(...((data || []) as Row[]));
        if (!data || data.length < 1000) break;
    }
    // an unpaid hold past its time holds nothing; a booking made in the last 2 minutes may still be
    // claiming its nights (or backing off a lost race), so it is judged on the next run
    const live = raw.filter(b => !(b.status === 'pending' && b.expires_at && b.expires_at < nowIso) && !(b.created_at && b.created_at > settled));
    if (!live.length) return [];

    const ids = live.map(b => b.id);
    const roomsOf = new Map<string, string[]>();
    for (let i = 0; i < ids.length; i += 200) {
        const { data } = await supabase.from('booking_rooms').select('booking_id, room_id').in('booking_id', ids.slice(i, i + 200));
        for (const r of data || []) roomsOf.set(r.booking_id, [...(roomsOf.get(r.booking_id) || []), r.room_id]);
    }

    // every room-night each booking says it has, from tonight on
    const claims = new Map<string, { id: string; guest: string; status: string }[]>();   // room|date -> bookings
    const want = new Map<string, Set<string>>();                                          // booking -> room|date
    for (const b of live) {
        const rooms = roomsOf.get(b.id) || (b.room_id ? [b.room_id] : []);
        const from = b.check_in > today ? b.check_in : today;
        const nights = stayDates(from, b.check_out < end ? b.check_out : end);
        // Only nights inside each stay count. A guest not yet checked out after their check-out day is a
        // late tap, not a double booking: the check-in guard stops a second guest being put in that room.
        const mine = new Set<string>();
        for (const r of rooms) for (const d of nights) {
            const k = `${r}|${d}`;
            mine.add(k);
            claims.set(k, [...(claims.get(k) || []), { id: b.id, guest: b.guest_name || 'Guest', status: b.status }]);
        }
        want.set(b.id, mine);
    }

    // what the calendar really holds for these bookings (paged: no 1,000-row cut)
    const held = new Map<string, Set<string>>();
    for (let i = 0; i < ids.length; i += 100) {
        for (let from = 0; ; from += 1000) {
            const { data } = await supabase.from('availability').select('booking_id, room_id, date')
                .in('booking_id', ids.slice(i, i + 100)).gte('date', today).lt('date', end)
                .order('date').order('room_id').range(from, from + 999);
            for (const c of data || []) {
                if (!held.has(c.booking_id)) held.set(c.booking_id, new Set());
                held.get(c.booking_id)!.add(`${c.room_id}|${c.date}`);
            }
            if (!data || data.length < 1000) break;
        }
    }

    const out = new Map<string, Clash>();
    const add = (kind: Clash['kind'], roomId: string, date: string, bookings: Clash['bookings']) => {
        const key = `${kind}|${roomId}|${bookings.map(b => b.id).sort().join(',')}`;
        const c = out.get(key);
        if (c) { c.nights++; if (date < c.date) c.date = date; return; }
        out.set(key, { kind, key, roomId, code: '', propertyId: null, date, nights: 1, bookings });
    };
    for (const [k, bs] of claims) {
        if (bs.length < 2) continue;
        const [roomId, date] = k.split('|');
        add('two_guests', roomId, date, bs);
    }
    for (const b of live) {
        if (!['confirmed', 'paid', 'checked_in'].includes(b.status)) continue;
        const have = held.get(b.id) || new Set<string>();
        for (const k of want.get(b.id) || []) {
            if (have.has(k) || (claims.get(k) || []).length > 1) continue;   // a two-guest clash is reported already
            const [roomId, date] = k.split('|');
            add('not_held', roomId, date, [{ id: b.id, guest: b.guest_name || 'Guest', status: b.status }]);
        }
    }
    if (!out.size) return [];

    const roomIds = [...new Set([...out.values()].map(c => c.roomId))];
    const { data: rooms } = await supabase.from('rooms').select('id, unit_code, name, property_id').in('id', roomIds);
    const byId = new Map((rooms || []).map(r => [r.id, r]));
    return [...out.values()].map(c => ({
        ...c, code: byId.get(c.roomId)?.unit_code || byId.get(c.roomId)?.name || 'a room', propertyId: byId.get(c.roomId)?.property_id || null,
    })).sort((a, b) => a.date.localeCompare(b.date));
}

export function clashText(c: Clash) {
    const when = c.nights > 1 ? `from ${c.date} (${c.nights} nights)` : `on ${c.date}`;
    return c.kind === 'two_guests'
        ? `${c.code} ${when}: booked for ${c.bookings.map(b => b.guest).join(' and ')}`
        : `${c.code} ${when}: ${c.bookings[0].guest}'s booking is not holding the room, so it could be sold again`;
}
