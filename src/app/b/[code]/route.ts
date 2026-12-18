import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { findLink, LINK_COOKIE, LINK_DAYS } from '@/lib/booking/booking-links';
import { lagosToday } from '@/lib/booking/hold';

// 9jarooms.com/b/CODE: the short booking link staff send a guest. Opens the room's booking page with the
// dates filled in, and remembers the link on the guest's phone for a week, so the staff member is still
// credited if the guest changes the dates, picks another room or comes back tomorrow.
export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
    const { code } = await params;
    const db = createAdminClient();
    const link = await findLink(db, code);
    const { data: listing } = link ? await db.from('properties').select('is_active, is_deleted').eq('id', link.propertyId).maybeSingle() : { data: null };
    const to = new URL('/rooms', request.url);   // an old or mistyped link, or a room taken off the website: every room we have
    if (link && listing?.is_active && !listing.is_deleted) {
        to.pathname = `/property/${link.propertyId}`;
        to.searchParams.set('type', link.roomTypeId);
        if (link.checkIn >= lagosToday()) { to.searchParams.set('in', link.checkIn); to.searchParams.set('out', link.checkOut); }
        to.searchParams.set('link', link.code);
    }
    const res = NextResponse.redirect(to, 302);
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Robots-Tag', 'noindex');
    if (link) res.cookies.set(LINK_COOKIE, link.code, { maxAge: LINK_DAYS * 86_400, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' });
    return res;
}
