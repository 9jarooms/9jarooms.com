import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { loadGroups } from '@/lib/groups';
import { quoteRoomType, onlineBookingOpen, type StayQuote } from '@/lib/booking/quote';
import { checkStayDates, ONLINE_MAX_NIGHTS, MAX_RANGE_NIGHTS, SAME_DAY_MESSAGE } from '@/lib/booking/limits';
import { lagosToday } from '@/lib/booking/hold';

// GET /api/quote?group=<slug>&in=YYYY-MM-DD&out=YYYY-MM-DD   (a room group: finds the building with a free room)
// GET /api/quote?type=<room type id>&in=...&out=...          (one building's room type)
// The exact price and whether one room is free for EVERY night: the same rules the booking API
// uses before it takes money (audit 9 Dec, B1-08 and B3-06). Public, so it is rate limited.

const tries = new Map<string, { count: number; resetAt: number }>();
const LONG = `For stays longer than ${ONLINE_MAX_NIGHTS} nights, message us on WhatsApp and we will book it for you.`;

export async function GET(request: NextRequest) {
    const ip = (request.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();
    const now = Date.now();
    if (tries.size > 5000) tries.clear();
    const seen = tries.get(ip);
    if (seen && seen.resetAt > now) {
        if (seen.count >= 120) return NextResponse.json({ error: 'Too many requests. Please wait a few minutes.' }, { status: 429 });
        seen.count++;
    } else {
        tries.set(ip, { count: 1, resetAt: now + 10 * 60 * 1000 });
    }

    const q = request.nextUrl.searchParams;
    const checkIn = q.get('in'), checkOut = q.get('out');
    const range = checkStayDates(checkIn, checkOut, MAX_RANGE_NIGHTS);
    if ('error' in range) return NextResponse.json({ error: range.error }, { status: 400 });
    const supabase = createAdminClient();
    const online = await onlineBookingOpen(supabase);
    if (range.nights > ONLINE_MAX_NIGHTS) return NextResponse.json({ available: false, reason: 'long', message: LONG, online });
    // the website books from tomorrow (owner, 22 Dec 2026). ext=1 is the extend page handing a guest who is
    // already in the house to another room: the booking API still checks that they really are staying on.
    if (checkIn === lagosToday() && q.get('ext') !== '1') return NextResponse.json({ available: false, reason: 'same_day', message: SAME_DAY_MESSAGE, online });

    try {
        const typeId = q.get('type');
        if (typeId) {
            if (!/^[0-9a-f-]{36}$/i.test(typeId)) return NextResponse.json({ error: 'Unknown room' }, { status: 404 });
            const quote = await quoteRoomType(supabase, typeId, checkIn!, checkOut!);
            if (!quote) return NextResponse.json({ error: 'Unknown room' }, { status: 404 });
            return NextResponse.json({ ...quote, online });
        }

        const slug = q.get('group');
        const group = slug ? (await loadGroups()).find(g => g.slug === slug) : null;
        if (!group) return NextResponse.json({ error: 'Unknown room' }, { status: 404 });
        // buildings on the website first; within those, the first with a free room for every night
        const members = [...group.members].sort((a, b) => Number(b.live) - Number(a.live));
        let first: StayQuote | null = null;
        for (const m of members) {
            const quote = await quoteRoomType(supabase, m.roomTypeId, checkIn!, checkOut!);
            if (!quote) continue;
            if (quote.available) return NextResponse.json({ ...quote, online });
            first = first || quote;
        }
        const seen: Partial<StayQuote> = first ?? {};
        if (seen.reason === 'min_stay' || seen.reason === 'no_address') return NextResponse.json({ ...seen, online });
        return NextResponse.json({
            ...seen, available: false, reason: 'full', online,
            message: 'No single room of this type is free for all of those nights. Message us on WhatsApp: we may be able to split your stay.',
        });
    } catch (e) {
        console.error('[quote]', e instanceof Error ? e.message : e);
        return NextResponse.json({ error: 'Could not check these dates right now. Please try again.' }, { status: 500 });
    }
}
