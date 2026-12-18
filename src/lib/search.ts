import 'server-only';
import { unstable_cache } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { quoteRoomType, type StayQuote } from '@/lib/booking/quote';
import { websiteRoomIds } from '@/lib/booking/website-rooms';
import { checkStayDates, ONLINE_MAX_NIGHTS, CALENDAR_DAYS, addDays } from '@/lib/booking/limits';
import { lagosToday } from '@/lib/booking/hold';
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
