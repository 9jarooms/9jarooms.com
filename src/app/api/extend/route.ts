import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { findStay, freeNightsAfter, quoteExtension, startExtension, cancelExtension, extendsOnline, MAX_EXTRA_NIGHTS, type Stay } from '@/lib/booking/extend';
import { onlineBookingOpen } from '@/lib/booking/quote';
import { withFee, paystackFee } from '@/lib/booking/paystack-fee';
import { caretakerFor } from '@/lib/booking/guest-email';
import { publicPropertyName } from '@/lib/public-names';
import { audit } from '@/lib/booking/crm-ops';

// POST /api/extend   { action: 'find' | 'quote' | 'pay', reference, phone, nights? }
// The guest's own page for staying longer (see lib/booking/extend.ts). Public, so:
//  - the reference (random, from the guest's email) AND the phone number on the booking must both match,
//    and every failure gives the same answer
//  - failed lookups are counted per network in the database (all servers see them) and in memory
//  - nothing private is sent back: the first name, the room, the dates, never the phone or email
//  - the price is always worked out here, and Paystack is asked for exactly that plus its fee

const schema = z.object({
    action: z.enum(['find', 'quote', 'pay']),
    reference: z.string().trim().min(6).max(60),
    phone: z.string().trim().min(7).max(20),
    nights: z.number().int().min(1).max(MAX_EXTRA_NIGHTS).optional(),
    expectedTotal: z.number().min(0).optional().nullable(),
});

const NOT_FOUND = "We couldn't find a current stay with that reference and phone number. Check both against your confirmation email.";
const MAX_FAILS = 10;               // wrong reference/phone pairs per network in 15 minutes
const tries = new Map<string, { count: number; resetAt: number }>();

// the network a request comes from: the address, or for IPv6 its /64 (a phone rotates inside it)
function networkKey(forwarded: string | null) {
    const ip = (forwarded || '').split(',')[0].trim();
    if (!ip) return null;
    if (ip.includes('.')) return ip.split(':').pop() || ip;
    const [head, tail = ''] = ip.split('::');
    const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
    const full = [...h, ...Array(Math.max(8 - h.length - t.length, 0)).fill('0'), ...t];
    return `${full.slice(0, 4).map(x => (parseInt(x, 16) || 0).toString(16)).join(':')}::/64`;
}

function overLimit(key: string, max: number) {
    const now = Date.now();
    if (tries.size > 5000) tries.clear();
    const seen = tries.get(key);
    if (seen && seen.resetAt > now) {
        if (seen.count >= max) return true;
        seen.count++;
        return false;
    }
    tries.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
    return false;
}

const TOO_MANY = () => NextResponse.json({ error: 'Too many tries. Please wait 15 minutes, or message us on WhatsApp.' }, { status: 429 });

export async function POST(request: NextRequest) {
    const net = networkKey(request.headers.get('x-forwarded-for')) || 'local';
    if (overLimit(`all:${net}`, 60)) return TOO_MANY();

    let body: z.infer<typeof schema>;
    try {
        const parsed = schema.safeParse(await request.json());
        if (!parsed.success) return NextResponse.json({ error: NOT_FOUND }, { status: 400 });
        body = parsed.data;
    } catch {
        return NextResponse.json({ error: NOT_FOUND }, { status: 400 });
    }

    const db = createAdminClient();
    try {
        // A matching reference + phone always gets through (guests on one mobile network share an
        // address, so strangers' typos must not lock them out). Wrong pairs are counted per network in the
        // database, on every server; past the limit that network gets no answer at all for 15 minutes.
        const stay = await findStay(db, body.reference, body.phone);
        if (!stay) {
            const since = new Date(Date.now() - 15 * 60 * 1000).toISOString();
            const { count: fails } = await db.from('audit_log').select('id', { count: 'exact', head: true })
                .eq('action', 'extend_lookup_failed').eq('detail->>net', net).gte('at', since);
            if ((fails || 0) >= MAX_FAILS) return TOO_MANY();
            await audit(db, null, null, 'extend_lookup_failed', { net });
            return NextResponse.json({ error: NOT_FOUND }, { status: 404 });
        }
        if (body.action === 'pay' && overLimit(`pay:${net}`, 10)) return TOO_MANY();

        const contact = await caretakerFor(db, stay.property);
        const summary = {
            firstName: String(stay.guest_name || '').trim().split(/\s+/)[0] || '',
            place: publicPropertyName(stay.property),
            room: stay.room?.unit_code || stay.room?.name || '',
            checkIn: stay.check_in, checkOut: stay.check_out,
            reference: stay.paystack_reference,
            contact: contact ? { name: contact.name, phone: contact.phone } : null,
        };
        if (!(await extendsOnline(db, stay))) {
            return NextResponse.json({ stay: summary, online: false, message: 'This room is extended by our team. Call or WhatsApp us and we will sort it out.' });
        }

        if (body.action === 'find') {
            return NextResponse.json({ stay: summary, online: true, freeNights: await freeNightsAfter(db, stay), maxNights: MAX_EXTRA_NIGHTS });
        }

        const nights = body.nights;
        if (!nights) return NextResponse.json({ error: 'Pick how many more nights.' }, { status: 400 });

        if (body.action === 'quote') {
            const quote = await quoteExtension(db, stay, nights);
            return NextResponse.json({ stay: summary, online: true, quote: withFees(quote) });
        }

        // pay
        if (!(await onlineBookingOpen(db))) return NextResponse.json({ error: 'Online payment is paused right now. Call or WhatsApp us and we will extend your stay.' }, { status: 403 });
        const preview = await quoteExtension(db, stay, nights);
        if (preview.sameRoom && body.expectedTotal != null && Math.abs(body.expectedTotal - preview.total) > 1) {
            return NextResponse.json({ error: `The price for those nights is now ₦${Math.round(preview.total).toLocaleString('en-NG')}. Check it and tap Pay again.`, priceChanged: true, quote: withFees(preview) }, { status: 409 });
        }
        const started = await startExtension(db, stay, nights, { clientNet: net === 'local' ? null : net });
        if (!started.ok) return NextResponse.json({ error: started.error, quote: started.quote ? withFees(started.quote) : undefined }, { status: started.status });

        try {
            const link = await payLink(request, stay, started.booking);
            return NextResponse.json({ success: true, paystackUrl: link, total: started.booking.total_amount, expiresAt: started.booking.expires_at });
        } catch (e) {
            console.error('[extend] Paystack:', (e as Error)?.message);
            await cancelExtension(db, started.booking.id, 'Auto-cancelled: Paystack would not start the payment');
            return NextResponse.json({ error: 'The payment could not be started. Please try again in a minute.' }, { status: 502 });
        }
    } catch (e) {
        console.error('[extend]', (e as Error)?.message);
        return NextResponse.json({ error: 'Something went wrong. Please try again, or message us on WhatsApp.' }, { status: 500 });
    }
}

// what the guest pays: the room price plus Paystack's fee, shown before they tap Pay
function withFees<T extends { sameRoom: boolean }>(q: T) {
    if (!q.sameRoom) return q;
    const total = (q as unknown as { total: number }).total;
    return { ...q, fee: paystackFee(total), toPay: withFee(total) };
}

async function payLink(request: NextRequest, stay: Stay, booking: { id: string; paystack_reference: string; total_amount: number }) {
    const { initializePayment } = await import('@/lib/paystack');
    // never build the return address from a Host header someone else chose
    let origin = request.nextUrl.origin;
    if (!['https://9jarooms.com', 'https://www.9jarooms.com'].includes(origin) && !origin.endsWith('.vercel.app') && !origin.startsWith('http://localhost:')) {
        origin = process.env.NEXT_PUBLIC_APP_URL || 'https://www.9jarooms.com';
    }
    const payment = await initializePayment({
        email: (stay.guest_email || '').trim() || 'booking@9jarooms.com',
        amount: withFee(booking.total_amount) * 100,
        reference: booking.paystack_reference,
        subaccount: null,
        callbackUrl: `${origin}/booking/confirm`,
        metadata: { booking_id: booking.id, extension_of: stay.id, property_name: stay.property?.name || '', room_name: stay.room?.unit_code || stay.room?.name || '', guest_name: stay.guest_name },
    });
    const db = createAdminClient();
    const row = { paystack_access_code: payment.data.access_code, paystack_authorization_url: payment.data.authorization_url, link_amount: booking.total_amount };
    for (let i = 0; i < 2; i++) {
        const { error } = await db.from('bookings').update(row).eq('id', booking.id);
        if (!error) break;
    }
    return payment.data.authorization_url;
}
