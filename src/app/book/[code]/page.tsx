import type { Metadata } from 'next';
import Link from 'next/link';
import Header from '@/components/Header';
import { createAdminClient } from '@/lib/supabase/server';
import { findLink, linkRooms, linkPrice, roomStates } from '@/lib/booking/booking-links';
import { onlineBookingOpen } from '@/lib/booking/quote';
import { lagosToday } from '@/lib/booking/hold';
import LinkCheckout from './LinkCheckout';

// 9jarooms.com/b/CODE lands here (owner, 19 Dec 2026): the staff member already picked the room and the
// exact dates, so the guest only types their name, WhatsApp number and email, and pays. Nothing here
// can be changed. The booking API checks everything again when they tap Pay.
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Your booking | 9jaRooms', robots: { index: false, follow: false } };

const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const lagosTime = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Lagos' });

export default async function BookingLinkPage({ params }: { params: Promise<{ code: string }> }) {
    const { code } = await params;
    const db = createAdminClient();
    const { data: settings } = await db.from('site_settings').select('key, value').in('key', ['contact_whatsapp', 'contact_phone']);
    const office = (settings || []).map(s => (typeof s.value === 'string' ? s.value : '')).find(v => v.replace(/\D/g, '').length >= 10) || '09067779344';
    const wa = `https://wa.me/${office.replace(/\D/g, '').replace(/^0/, '234')}`;

    let body: React.ReactNode;
    const link = await findLink(db, code);
    const room = link ? (await linkRooms(db)).find(r => r.id === link.roomId) : null;
    if (!link) {
        body = <Notice title="This link has expired" wa={wa}>Booking links last 7 days. Ask the person who sent it for a new one, or message us on WhatsApp.</Notice>;
    } else if (link.checkIn < lagosToday()) {
        body = <Notice title="These dates have passed" wa={wa}>This link was for check-in on {longDay(link.checkIn)}. Ask the person who sent it for a new link with your new dates.</Notice>;
    } else if (!room || room.problem) {
        body = <Notice title="This room cannot be booked online right now" wa={wa}>Message us on WhatsApp and we will help you book.</Notice>;
    } else if (!(await onlineBookingOpen(db))) {
        body = <Notice title="Online payment is paused" wa={wa}>Message us on WhatsApp and we will book you in straight away.</Notice>;
    } else {
        const state = (await roomStates(db, [room.id], link.checkIn, link.checkOut)).get(room.id)!;
        if (!state.free && state.why === 'paying') {
            body = <Notice title="Someone is paying for this room right now" wa={wa}>
                If you already opened the payment page, finish paying there. Otherwise, if that payment is not finished, the room opens again{state.until ? ` at ${lagosTime(state.until)}` : ' in a few minutes'}. Open this link again then.
            </Notice>;
        } else if (!state.free) {
            body = <Notice title="Sorry, this room is no longer free" wa={wa}>{room.label} is no longer free on these dates. Ask the person who sent you this link for another room.</Notice>;
        } else {
            const price = await linkPrice(db, room, link.checkIn, link.checkOut);
            const [{ data: p }, { data: t }] = await Promise.all([
                db.from('properties').select('thumbnail, images').eq('id', room.propertyId).maybeSingle(),
                db.from('room_types').select('images').eq('id', room.roomTypeId).maybeSingle(),
            ]);
            const pics = [...((t?.images as string[] | null) || []), p?.thumbnail, ...((p?.images as string[] | null) || [])].filter(Boolean) as string[];
            body = <LinkCheckout
                code={link.code} roomId={room.id} propertyId={room.propertyId}
                checkIn={link.checkIn} checkOut={link.checkOut} checkInText={longDay(link.checkIn)} checkOutText={longDay(link.checkOut)}
                nights={price.nights} total={price.total}
                room={room.label} typeName={room.typeName} building={room.propertyName} area={room.area}
                image={pics[0] || null} />;
        }
    }

    return (
        <>
            <Header />
            <main className="min-h-screen bg-gray-50 px-4 pb-16 pt-28">
                <div className="mx-auto w-full max-w-md">{body}</div>
            </main>
        </>
    );
}

function Notice({ title, children, wa }: { title: string; children: React.ReactNode; wa: string }) {
    return (
        <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
            <h1 className="text-[18px] font-bold text-gray-900">{title}</h1>
            <p className="mt-2 text-[14px] leading-relaxed text-gray-600">{children}</p>
            <a href={wa} target="_blank" rel="noopener noreferrer" className="mt-4 flex h-11 w-full items-center justify-center rounded-xl bg-[#25D366] text-[15px] font-semibold text-white">Message us on WhatsApp</a>
            <Link href="/rooms" className="mt-2 block text-center text-[13px] font-semibold text-gray-500 underline">See our rooms</Link>
        </div>
    );
}
