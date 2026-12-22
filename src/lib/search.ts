import 'server-only';
import { unstable_cache } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { quoteRoomType, type StayQuote } from '@/lib/booking/quote';
import { websiteRoomIds } from '@/lib/booking/website-rooms';
import { checkStayDates, ONLINE_MAX_NIGHTS, CALENDAR_DAYS, addDays, SAME_DAY_MESSAGE } from '@/lib/booking/limits';
import { lagosToday, overstayRooms } from '@/lib/booking/hold';
import { isBlockedSlot } from '@/lib/booking/room-types';
import { readAllIn } from '@/lib/supabase/read-all';
import { loadGroups, type RoomGroup } from '@/lib/groups';

// Search by dates (14 Dec 2026): which room groups have ONE room free for every night of the stay,
// and what the stay costs. Uses the same quote as the group page and the booking API, so a card
// that says "free" opens a booking form that agrees (the group page checks again, live, before payment).

export interface StayResult {
    available: boolean;
    freeRooms: number;     // rooms free for every night, in buildings that can take the booking
    total: number | null;  // what the guest pays for the stay (the first building that has a room)
    propertyId?: string;   // that building and its room type: what a booking form sends to pay
    roomTypeId?: string;
    reason?: StayQuote['reason'];
}

export type SearchDates = { checkIn: string; checkOut: string; nights: number } | { error: string } | null;

// Dates from the address bar: null when there are none, an error the page shows when they are wrong.
export function readSearchDates(checkIn?: string | null, checkOut?: string | null): SearchDates {
    if (!checkIn && !checkOut) return null;
    const r = checkStayDates(checkIn, checkOut, ONLINE_MAX_NIGHTS,
        `For stays longer than ${ONLINE_MAX_NIGHTS} nights, message us on WhatsApp and we will book it for you.`);
    if ('error' in r) return r;
    const today = lagosToday();
    if (checkIn! < today) return { error: 'Check-in cannot be in the past.' };
    if (checkIn === today) return { error: SAME_DAY_MESSAGE };   // the website books from tomorrow (owner, 22 Dec 2026)
    if (checkOut! > addDays(today, CALENDAR_DAYS)) return { error: `You can book up to ${CALENDAR_DAYS} days ahead.` };
    return { checkIn: checkIn!, checkOut: checkOut!, nights: r.nights };
}

// a few quotes at a time, never dozens at once against the live database
async function inTurns<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
        while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
    }));
    return out;
}

async function searchNow(groups: RoomGroup[], checkIn: string, checkOut: string): Promise<Record<string, StayResult>> {
    const supabase = createAdminClient();
    const web = await websiteRoomIds(supabase);   // read once for the whole search
    // buildings on the website first in each group, as on the group page
    const jobs = groups.flatMap(g => [...g.members].sort((a, b) => Number(b.live) - Number(a.live)).map(m => ({ slug: g.slug, typeId: m.roomTypeId })));
    const quotes = await inTurns(jobs, 5, j => quoteRoomType(supabase, j.typeId, checkIn, checkOut, web).catch(() => null));
    const out: Record<string, StayResult> = {};
    for (const g of groups) {
        const qs = jobs.map((j, i) => (j.slug === g.slug ? quotes[i] : null)).filter((q): q is StayQuote => !!q);
        const ok = qs.filter(q => q.available);
        out[g.slug] = ok.length
            ? { available: true, freeRooms: ok.reduce((n, q) => n + q.freeRooms, 0), total: ok[0].total, propertyId: ok[0].propertyId, roomTypeId: ok[0].roomTypeId }
            : { available: false, freeRooms: 0, total: null, reason: qs.find(q => q.reason === 'min_stay')?.reason || qs[0]?.reason || 'full' };
    }
    return out;
}

// The same search within a minute is answered from memory: a page of results costs the database
// once a minute per area and dates, however many guests (or scripts) ask.
export const cachedGroups = unstable_cache(loadGroups, ['room-groups'], { revalidate: 60 });
const cachedSearch = unstable_cache(async (area: string, checkIn: string, checkOut: string) => {
    const groups = (await cachedGroups()).filter(g => !area || g.area === area);
    return searchNow(groups, checkIn, checkOut);
}, ['stay-search'], { revalidate: 60 });

export const searchGroups = (area: string, checkIn: string, checkOut: string) => cachedSearch(area, checkIn, checkOut);

// per visitor: at most 60 date searches in 10 minutes (as /api/quote)
const tries = new Map<string, { count: number; resetAt: number }>();
export function searchAllowed(ip: string): boolean {
    const now = Date.now();
    if (tries.size > 5000) tries.clear();
    const seen = tries.get(ip);
    if (seen && seen.resetAt > now) return ++seen.count <= 60;
    tries.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
    return true;
}

// NEAREST FREE DATES (owner, 18 Dec 2026): when a room is full for the dates a guest searched, show the
// closest dates it is free for the same number of nights, so they can book from there instead of
// trying date after date. Reads each website room's taken nights once (the next CALENDAR_DAYS):
// the availability table, live bookings and a guest still in a room past their check-out (tonight).
// The group page checks the room again, live, before payment, as for any search.
export type NearestFree = { checkIn: string; checkOut: string };

async function nearestNow(groups: RoomGroup[], checkIn: string, nights: number): Promise<Record<string, NearestFree | null>> {
    const supabase = createAdminClient();
    const today = lagosToday(), until = addDays(today, CALENDAR_DAYS);
    const ids = groups.flatMap(g => g.members.flatMap(m => m.unitIds));
    if (!ids.length || nights < 1) return {};
    type Slot = { room_id: string; date: string; status: string; booking?: { expires_at: string | null; status?: string | null } | null };
    type Stay = { room_id: string; check_in: string; check_out: string };
    const live = ['confirmed', 'paid', 'checked_in'];
    const [slots, direct, viaRooms, over] = await Promise.all([
        readAllIn(ids, 150, (part, from, to) => supabase.from('availability')
            .select('room_id, date, status, booking:bookings(expires_at, status)')
            .in('room_id', part).gte('date', today).lt('date', until)
            .order('date').order('room_id').range(from, to)) as unknown as Promise<Slot[]>,
        readAllIn(ids, 150, (part, from, to) => supabase.from('bookings')
            .select('room_id, check_in, check_out')
            .in('room_id', part).in('status', live).lt('check_in', until).gt('check_out', today)
            .order('check_in').range(from, to)) as unknown as Promise<Stay[]>,
        readAllIn(ids, 150, (part, from, to) => supabase.from('booking_rooms')
            .select('room_id, booking:bookings!inner(check_in, check_out, status)')
            .in('room_id', part).in('booking.status', live).lt('booking.check_in', until).gt('booking.check_out', today)
            .order('room_id').range(from, to)) as unknown as Promise<Array<{ room_id: string; booking: { check_in: string; check_out: string } }>>,
        overstayRooms(supabase, ids),
    ]);
    const now = new Date();
    const taken = new Map<string, Set<string>>(ids.map(id => [id, new Set<string>()]));
    for (const s of slots) if (isBlockedSlot(s, now)) taken.get(s.room_id)?.add(s.date);
    for (const b of [...direct, ...viaRooms.map(v => ({ room_id: v.room_id, ...v.booking }))]) {
        for (let d = b.check_in < today ? today : b.check_in; d < b.check_out && d < until; d = addDays(d, 1)) taken.get(b.room_id)?.add(d);
    }
    for (const id of over) taken.get(id)?.add(today);

    const freeFor = (g: RoomGroup, start: string) => {
        const stay = Array.from({ length: nights }, (_, i) => addDays(start, i));
        return g.members.some(m => m.unitIds.some(u => stay.every(d => !taken.get(u)?.has(d))));
    };
    const out: Record<string, NearestFree | null> = {};
    for (const g of groups) {
        out[g.slug] = null;
        // a day later, then a day earlier, then two days later... the first stay that fits wins
        for (let k = 1; k <= 60 && !out[g.slug]; k++) {
            for (const start of [addDays(checkIn, k), addDays(checkIn, -k)]) {
                if (start <= today || addDays(start, nights) > until) continue;   // never today: online stays start tomorrow
                if (freeFor(g, start)) { out[g.slug] = { checkIn: start, checkOut: addDays(start, nights) }; break; }
            }
        }
    }
    return out;
}

const cachedNearest = unstable_cache(async (area: string, checkIn: string, nights: number) => {
    const groups = (await cachedGroups()).filter(g => g.live && (!area || g.area === area));
    return nearestNow(groups, checkIn, nights);
}, ['stay-nearest'], { revalidate: 60 });

export const nearestFreeDates = (area: string, checkIn: string, nights: number) => cachedNearest(area, checkIn, nights);
