import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { findLink, LINK_COOKIE, LINK_DAYS } from '@/lib/booking/booking-links';

// 9jarooms.com/b/CODE: the short booking link staff send a guest. Opens /book/CODE (that room, those
// dates, name + phone + email + pay), and remembers the link on the guest's phone for a week, so the
// staff member is still credited if the guest books something else on the website instead.
export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
    const { code } = await params;
    const db = createAdminClient();
    const link = await findLink(db, code);
    // a live link opens its own checkout page: the room and dates are fixed, the guest only fills in their
    // details and pays (owner, 19 Dec 2026). An old or mistyped link shows every room we have.
    const to = new URL(link ? `/book/${link.code}` : '/rooms', request.url);
    const res = NextResponse.redirect(to, 302);
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Robots-Tag', 'noindex');
    if (link) res.cookies.set(LINK_COOKIE, link.code, { maxAge: LINK_DAYS * 86_400, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' });
    return res;
}
