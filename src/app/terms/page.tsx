import type { Metadata } from 'next';
import Link from 'next/link';
import Header from '@/components/Header';
import { createAdminClient } from '@/lib/supabase/server';
import { bookingPolicies } from '@/lib/booking/quote';

// The booking terms every paying guest agrees to (audit 9 Dec, B3-12). An admin writes them in the
// console (Settings → Online booking and terms). Until they do, only what is already promised on
// every room page is shown.

export const revalidate = 60;
export const metadata: Metadata = {
    title: 'Booking terms | 9jaRooms',
    description: 'What you agree to when you book a room with 9jaRooms, and our promise to you.',
    alternates: { canonical: '/terms' },
};

const FALLBACK = `## Our promise to you
- Check the room when you arrive, before you settle in.
- If the room is not what you booked or what you were shown, tell us within 1 hour of arriving.
- If another room of the same type is free, we move you there.
- If you would rather leave, we refund you in full. A guest who stays in the room is not refunded.

## Rooms
- You book a room type. Every room of that type is the same: same furniture, same finish, same price. The layout, the size and the floor can differ a little. We give you a free room of the type you booked.
- The exact address is sent to you as soon as you pay, by email and on WhatsApp.
- Check-in and check-out times are shown on each room's page and in your confirmation.

## Changes and cancellations
- Message us on WhatsApp with your booking reference and our team will help you.

## Your details
- How we use your details is explained in our privacy policy.`;

// "## " heading, "- " point, anything else a paragraph. Plain text only: nothing is read as HTML.
function render(text: string) {
    const blocks: React.ReactNode[] = [];
    let points: string[] = [];
    const flush = () => {
        if (points.length) blocks.push(<ul key={`u${blocks.length}`} className="mt-2 list-disc space-y-1.5 pl-5">{points.map((p, i) => <li key={i}>{p}</li>)}</ul>);
        points = [];
    };
    for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (!line) { flush(); continue; }
        if (line.startsWith('## ')) { flush(); blocks.push(<h2 key={`h${blocks.length}`} className="mt-8 text-xl font-semibold text-gray-900">{line.slice(3)}</h2>); }
        else if (line.startsWith('- ')) points.push(line.slice(2));
        else { flush(); blocks.push(<p key={`p${blocks.length}`} className="mt-3">{line}</p>); }
    }
    flush();
    return blocks;
}

export default async function TermsPage() {
    const text = (await bookingPolicies(createAdminClient())).trim() || FALLBACK;
    return (
        <>
            <Header />
            <main className="mx-auto max-w-3xl px-6 pb-16 pt-28 leading-relaxed text-gray-700">
                <h1 className="text-3xl font-bold text-gray-900">Booking terms</h1>
                <p className="mt-2 text-sm text-gray-500">These terms apply when you book and pay for a room on 9jarooms.com.</p>
                <div className="text-[15.5px]">{render(text)}</div>
                <p className="mt-10 text-sm text-gray-500">See also our <Link href="/privacy" className="underline">privacy policy</Link>.</p>
            </main>
        </>
    );
}
