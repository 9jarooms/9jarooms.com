import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { readSearchDates, searchGroups, searchAllowed, cachedGroups } from '@/lib/search';
import { onlineBookingOpen } from '@/lib/booking/quote';

// GET /api/search?in=YYYY-MM-DD&out=YYYY-MM-DD
// Which room groups have ONE room free for every night of the stay, and what the stay costs: the
// same search as /rooms?in=&out= (answered from memory for a minute, rate limited per visitor), as
// JSON for pages where the guest picks dates first and then sees the rooms (the /lp sales page).
// The room a guest then picks is checked again, live, by /api/quote before any payment.

export async function GET(request: NextRequest) {
    const ip = (request.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();
    if (!searchAllowed(ip)) return NextResponse.json({ error: 'Too many searches. Please wait a few minutes.' }, { status: 429 });
    const q = request.nextUrl.searchParams;
    // the page calls this as it opens: the server and the room list are awake before the guest has picked dates
    if (q.get('warm')) { await cachedGroups().catch(() => null); return NextResponse.json({ ok: true }); }
    const dates = readSearchDates(q.get('in'), q.get('out'));
    if (!dates) return NextResponse.json({ error: 'Pick your check-in and check-out dates.' }, { status: 400 });
    if ('error' in dates) return NextResponse.json({ error: dates.error }, { status: 400 });
    try {
        const [results, online] = await Promise.all([
            searchGroups('', dates.checkIn, dates.checkOut),
            onlineBookingOpen(createAdminClient()),
        ]);
        return NextResponse.json({ nights: dates.nights, results, online });
    } catch (e) {
        console.error('[search]', e instanceof Error ? e.message : e);
        return NextResponse.json({ error: 'Could not check these dates right now. Please try again.' }, { status: 500 });
    }
}
