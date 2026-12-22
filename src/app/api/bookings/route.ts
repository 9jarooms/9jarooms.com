import { NextRequest, NextResponse } from 'next/server';
import { browserOf } from '@/lib/meta-capi';
import { createAdminClient, createSessionClient } from '@/lib/supabase/server';
import { caretakerBuildings, inScope, NOT_YOURS } from '@/lib/auth/scope';
import { initializePayment, generateReference } from '@/lib/paystack';
import { withFee, paystackFee } from '@/lib/booking/paystack-fee';
import { z } from 'zod';
import { computeOptions, groupDuplexes, freeDuplexes, type ApartmentLite, type RoomLite, type BookingOption } from '@/lib/booking/options';
import { findFreeUnits, priceRoomTypeStay, isBlockedSlot, bookedStays } from '@/lib/booking/room-types';
import { tightestFirst } from '@/lib/booking/fit';
import { websiteRoomIds, isAdminUser, websiteOnlyRefusal } from '@/lib/booking/website-rooms';
import { claimDates, releaseClaim, reclaim, holdExpiry, stayDates, lagosToday, overstayRooms, HOLD_MINUTES, MAX_LOCK_MINUTES, WEBSITE_HOLD_MINUTES } from '@/lib/booking/hold';
import { notifyCaretakersHold } from '@/lib/booking/notify-caretakers';
import { pushBooking, pushToAdmins, pushToUser } from '@/lib/push';
import { audit, checkTransferReference } from '@/lib/booking/crm-ops';
import { checkStayDates, phoneDigits, ONLINE_MAX_NIGHTS, STAFF_MAX_NIGHTS, TERMS_VERSION, SAME_DAY_MESSAGE } from '@/lib/booking/limits';
import { applyDiscount, onlineBookingOpen } from '@/lib/booking/quote';
import { findLink, recordLinkUse, LINK_COOKIE, type BookingLink } from '@/lib/booking/booking-links';

const MAX_VIEWING_HOURS = 24;
const MAX_OPEN_VIEWINGS = 5;   // per rep, so rooms cannot be tied up "for viewings"

const bookingSchema = z.object({
    roomId: z.string().uuid().optional(),
    roomTypeId: z.string().uuid().optional().nullable(),
    propertyId: z.string().uuid(),
    mode: z.enum(['single', 'two_bed', 'whole']).default('single'),
    guestName: z.string().trim().min(2).max(100),
    guestEmail: z.string().trim().email().optional().nullable().or(z.literal('')),
    guestPhone: z.string().trim().max(20).optional().nullable().or(z.literal('')),
    whatsappUserPhone: z.string().trim().optional().nullable().or(z.literal('')),
    checkIn: z.string(),
    checkOut: z.string(),
    userId: z.string().uuid().optional().nullable(),
    isManualBooking: z.boolean().optional(),
    // staff only: block the unit for HOLD_MINUTES and get a payment link,
    // instead of confirming on the spot
    hold: z.boolean().optional(),
    // staff hold paid by bank transfer: lock the unit for HOLD_MINUTES, no Paystack link
    payBy: z.enum(['paystack', 'transfer']).optional(),
    // staff: how long to lock the room for, in minutes (the longest is an hour)
    lockMinutes: z.number().int().min(5).max(MAX_LOCK_MINUTES).optional().nullable(),
    // reps: the guest wants to see the room first. A caretaker shows it; the room is held for up to
    // 24 hours, and if the guest pays, the 1.5% commission is shared 50/50 between rep and caretaker.
    viewing: z.object({
        caretakerId: z.string().uuid(),
        hours: z.number().int().min(1).max(MAX_VIEWING_HOURS),
        when: z.string().trim().max(60).optional().nullable(),
    }).optional().nullable(),
    // staff only: the price agreed with the guest (whole stay), money taken now, and a retry id
    totalAmount: z.number().min(0).optional().nullable(),
    deposit: z.object({ amount: z.number().positive(), method: z.string().max(40).optional().nullable(), reference: z.string().trim().max(80).optional().nullable() }).optional().nullable(),
    requestId: z.string().max(80).optional().nullable(),
    // website guests: the unticked "send me offers" box, and the total they were shown before paying
    marketingConsent: z.boolean().optional(),
    expectedTotal: z.number().min(0).optional().nullable(),
    // website guests: the staff booking link they came from (its maker earns the commission)
    linkCode: z.string().max(20).optional().nullable(),
    bookingSource: z.string().optional().nullable(),
    bookingType: z.string().optional().nullable(),
    notes: z.string().max(1000).optional().nullable()
});

type AdminClient = ReturnType<typeof createAdminClient>;

// The Paystack link and the amount it asks, kept on the booking for every link (staff ones too): a
// payment is judged against what its link asked, never against a total staff changed later (audit
// A2-02). Tried twice: without it the payment would look like it came from nowhere.
async function saveLink(supabase: AdminClient, bookingId: string, link: { access_code: string; authorization_url: string }, amount: number) {
    const row = { paystack_access_code: link.access_code, paystack_authorization_url: link.authorization_url, link_amount: amount };
    for (let i = 0; i < 2; i++) {
        const { error } = await supabase.from('bookings').update(row).eq('id', bookingId);
        if (!error) return;
        console.error('[Booking API] could not save the payment link:', error.message);
    }
}

// Undo a claim that lost the race: give back the cells and cancel the booking.
// The network a public request comes from: the address, or for IPv6 its /64 (a phone can rotate
// through many addresses inside it). Written out in full so every spelling gives the same key.
function networkKey(forwarded: string | null) {
    const ip = (forwarded || '').split(',')[0].trim();
    if (!ip) return null;
    if (ip.includes('.')) return ip.split(':').pop() || ip;   // IPv4, including ::ffff:1.2.3.4
    const [head, tail = ''] = ip.split('::');
    const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
    const full = [...h, ...Array(Math.max(8 - h.length - t.length, 0)).fill('0'), ...t];
    return `${full.slice(0, 4).map(x => (parseInt(x, 16) || 0).toString(16)).join(':')}::/64`;
}

// Limits on unpaid website checkouts, kept in the database so they hold across every server:
// one network at most 6 open and 2 whole flats, 20 attempts in 15 minutes (generous: Nigerian mobile
// networks put many real guests behind one address); one guest at most 2 open.
// Called before the booking is made, and again after (placed = true, it now counts itself), because
// a burst of requests at the same instant all pass the first check.
const WAITING_MESSAGE = 'Several rooms are already waiting for payment from your connection or details. Finish paying for those, or try again in a few minutes.';
async function overHoldLimit(supabase: AdminClient, net: string | null, mode: string, guest: { email?: string | null; phone?: string | null; userId?: string | null }, placed = false) {
    const nowIso = new Date().toISOString();
    const extra = placed ? 1 : 0;
    if (net) {
        const { data: mine } = await supabase.from('bookings').select('status, expires_at, booking_mode, created_at')
            .eq('client_ip', net).gte('created_at', new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()).limit(200);
        const open = (mine || []).filter(b => b.status === 'pending' && (b.expires_at || '') > nowIso);
        const whole = open.filter(b => b.booking_mode !== 'single').length;
        const recentTries = (mine || []).filter(b => Date.now() - new Date(b.created_at).getTime() < 15 * 60 * 1000).length;
        if (recentTries >= 20 + extra || open.length >= 6 + extra || (mode !== 'single' && whole >= 2 + extra)) return true;
    }
    const phone10 = (guest.phone || '').replace(/\D/g, '').slice(-10);
    // exact email match: an email containing _ never matched itself through ilike (audit A1-01)
    const email = (guest.email || '').trim().toLowerCase();
    const who = [email && !/[",()\\]/.test(email) ? `guest_email.eq."${email}"` : '', phone10.length === 10 ? `guest_phone.ilike.%${phone10}` : '',
        guest.userId ? `user_id.eq.${guest.userId}` : ''].filter(Boolean);
    if (!who.length) return false;
    const { count } = await supabase.from('bookings').select('id', { count: 'exact', head: true })
        .eq('status', 'pending').gt('expires_at', nowIso).or(who.join(','));
    return (count || 0) >= 2 + extra;
}

// Unpaid website checkouts on one room type (or whole flats in one building) overlapping a stay.
// Website holds may never take more than half of a type's free rooms, and one whole flat at a time
// per building, so nobody can freeze the calendar with fake checkouts (audit 9 Dec, A1-01).
// upTo = a booking just made: only checkouts that started before it are counted, so of two guests who
// tap Pay at the same instant the first always goes through (they used to turn each other away).
async function openWebsiteHolds(supabase: AdminClient, scope: { roomTypeId: string } | { propertyId: string }, checkIn: string, checkOut: string, upTo?: { id: string; created_at: string }) {
    let q = supabase.from('bookings').select('id, created_at, client_request_id')
        .is('created_by', null).eq('status', 'pending').gt('expires_at', new Date().toISOString())
        .not('client_ip', 'is', null).lt('check_in', checkOut).gt('check_out', checkIn);
    q = 'roomTypeId' in scope ? q.eq('room_type_id', scope.roomTypeId).eq('booking_mode', 'single') : q.eq('property_id', scope.propertyId).neq('booking_mode', 'single');
    const { data } = await q;
    const before = (b: { id: string; created_at: string }) => !upTo || (b.id !== upTo.id && (b.created_at < upTo.created_at || (b.created_at === upTo.created_at && b.id < upTo.id)));
    // a staying guest's own extension holds only their own room: it never counts against new guests
    return (data || []).filter(b => !String(b.client_request_id || '').startsWith('ext:')).filter(before).length;
}
const BUSY_MESSAGE = 'Other guests are paying for this room type right now. Please try again in a few minutes, or message us on WhatsApp.';
const CLOSED_MESSAGE = 'Online booking opens soon. Message us on WhatsApp and we will book you in straight away.';

// What a website guest agreed to when they paid: the booking terms (always) and offers (only if they
// ticked the box, never pre-ticked). Kept in the audit log: no new database columns (audit B3-13).
async function recordConsent(supabase: AdminClient, bookingId: string, marketing: boolean, phone: string | null | undefined, email: string | null) {
    await audit(supabase, null, bookingId, 'guest_consent', {
        terms: TERMS_VERSION, marketing, source: 'website', phone: phone || null, email: email || null, at: new Date().toISOString(),
    });
}

// Maintenance blocks leave the same trail as any other room taken off sale: the stay is not visible
// as a booking on the staff feeds, and no commission or money is attached to it.
async function logMaintenance(supabase: AdminClient, actor: string | undefined, roomId: string, propertyId: string, from: string, to: string, nights: number) {
    const { data: unit } = await supabase.from('rooms').select('unit_code, name').eq('id', roomId).maybeSingle();
    const { data: prop } = await supabase.from('properties').select('name').eq('id', propertyId).maybeSingle();
    const label = `${unit?.unit_code || unit?.name || 'A room'}${prop?.name ? `, ${prop.name}` : ''}`;
    await audit(supabase, actor, null, 'maintenance_booking', { room: label, from, to, nights });
    await pushToAdmins(supabase, 'Room taken off sale', `${label}: maintenance for ${nights} night${nights === 1 ? '' : 's'}`, actor);
}

async function rollbackReservation(supabase: AdminClient, bookingId: string) {
    await releaseClaim(supabase, bookingId);
    await supabase
        .from('bookings')
        .update({ status: 'cancelled', notes: 'Auto-cancelled: dates taken by another booking' })
        .eq('id', bookingId);
}

// Paystack would not give us a link. A caretaker's hold still stands: the
// pay page can retry, and a transfer can be recorded instead. A website
// guest has nowhere to go, so give the nights back rather than leave the
// unit blocked for HOLD_MINUTES.
async function paystackFailed(
    supabase: AdminClient,
    bookingId: string,
    isHold: boolean,
    origin: string,
    expiresAt: Date,
    message: string | null,
) {
    if (isHold) {
        return NextResponse.json({
            success: true,
            bookingId,
            paystackUrl: null,
            payUrl: `${origin}/booking/pay/${bookingId}`,
            expiresAt: expiresAt.toISOString(),
            holdMinutes: Math.max(Math.round((expiresAt.getTime() - Date.now()) / 60000), 1),
            warning: 'Payment link could not be generated right now. The unit is still held: send the booking page link below (it retries the payment), or record a transfer on the booking.',
        });
    }
    await rollbackReservation(supabase, bookingId);
    return NextResponse.json(
        { error: message || 'Payment initialization failed with Paystack. Please try again or contact support.' },
        { status: 400 }
    );
}

// A hold the guest pays by bank transfer: the nights are locked for HOLD_MINUTES and staff
// tap Record payment when the money lands. No Paystack link is made.
async function transferHoldResponse(supabase: AdminClient, bookingId: string, expiresAt: Date, extra: Record<string, unknown> = {}) {
    if (!extra.duplicate) await pushBooking(supabase, bookingId);   // phones of the rest of the team
    const { data } = await supabase.from('site_settings').select('value').eq('key', 'bank_transfer').maybeSingle();
    return NextResponse.json({
        ...extra,
        success: true, bookingId, paystackUrl: null, payUrl: null, transfer: true,
        bank: (data?.value as { bankName?: string; accountNumber?: string; accountName?: string } | null) || null,
        expiresAt: expiresAt.toISOString(), holdMinutes: Math.max(Math.round((expiresAt.getTime() - Date.now()) / 60000), 1),
    });
}

const shiftDate = (iso: string, days: number) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10); };

// Meta's own browser cookies + the page the guest booked from (sent with the payment, read back when
// Paystack confirms it: see sendPurchase in lib/meta-capi.ts)
function metaOf(request: NextRequest) {
    const ref = request.headers.get('referer') || '';
    return { ...browserOf(request), url: /^https:\/\/(www\.)?9jarooms\.com\//.test(ref) ? ref.split('?')[0].slice(0, 300) : null };
}

const rateLimitStore = new Map<string, { count: number, resetAt: number }>();

// Create a new booking
export async function POST(request: NextRequest) {
    // Basic IP rate limiting for the public. Signed-in staff are never limited (a whole office or
    // many phones can share one network address).
    const hasSession = request.cookies.getAll().some(c => c.name.startsWith('sb-'));
    const early = hasSession ? (await (await createSessionClient()).auth.getUser()).data.user : null;
    let isStaffCaller = false;
    if (early) {
        const { data: r } = await createAdminClient().from('user_roles').select('role').eq('user_id', early.id)
            .in('role', ['admin', 'customer_rep', 'caretaker']).limit(1).maybeSingle();
        isStaffCaller = !!r;
    }
    if (!isStaffCaller) {
        const ip = request.headers.get('x-forwarded-for') || '127.0.0.1';
        const now = Date.now();
        const rateRecord = rateLimitStore.get(ip);
        
        if (rateRecord && rateRecord.resetAt > now) {
            if (rateRecord.count >= 10) { // Max 10 attempts per 15 minutes
                return NextResponse.json({ error: 'Too many booking attempts. Please try again later.' }, { status: 429 });
            }
            rateRecord.count++;
        } else {
            rateLimitStore.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
        }
    }

    try {
        const rawBody = await request.json();
        
        // Input Validation & Sanitization
        const validation = bookingSchema.safeParse(rawBody);
        if (!validation.success) {
            return NextResponse.json({ error: 'Invalid input data', details: validation.error.format() }, { status: 400 });
        }
        
        const body = validation.data;
        const { propertyId, mode, guestName, guestEmail, guestPhone, checkIn, checkOut, userId, isManualBooking } = body;
        // dates are checked before any list of nights is built (audit A1-02)
        const stayCheck = checkStayDates(checkIn, checkOut, isManualBooking ? STAFF_MAX_NIGHTS : ONLINE_MAX_NIGHTS,
            isManualBooking ? 'A stay can be at most a year. Make a second booking for the rest.'
                : `For stays longer than ${ONLINE_MAX_NIGHTS} nights, message us on WhatsApp and we will book it for you.`);
        if ('error' in stayCheck) return NextResponse.json({ error: stayCheck.error }, { status: 400 });
        let { whatsappUserPhone, bookingSource } = body;
        const isHold = !!(isManualBooking && body.hold);
        if (isHold && (body.bookingType === 'maintenance' || bookingSource === 'maintenance')) {
            return NextResponse.json({ error: 'A maintenance block is not locked for payment. Block the room instead.' }, { status: 400 });
        }
        const clientNet = networkKey(request.headers.get('x-forwarded-for'));
        // staff locks are paid by bank transfer and confirmed when the money is seen in the account.
        // No Paystack link: Paystack money arrives a day later, too late to refund a guest who paid
        // after the lock ran out.
        const transferHold = isHold;
        let roomId = body.roomId;

        if (mode === 'single' && !roomId && !body.roomTypeId) {
            return NextResponse.json({ error: 'roomId or roomTypeId is required for single-room bookings' }, { status: 400 });
        }

        const supabase = createAdminClient(); // Explicit Admin client for DB ops to enable safe guest inserts
        const sessionSupabase = await createSessionClient(); // Session client for Auth

        // Fetch user from session for ALL types of bookings to link their ID
        let user: any = null;
        let isInternalBooking = false;

        const { data: { user: sessionUser }, error: userError } = await sessionSupabase.auth.getUser();
        if (!userError && sessionUser) {
            user = sessionUser;
        }

        if (isManualBooking) {
            if (!user) {
                console.error("Manual Booking Auth Error: User not found");
                return NextResponse.json({ error: 'Unauthorized: User not logged in' }, { status: 401 });
            }

            // Manual bookings: CRM roles and caretakers (who take walk-in /
            // phone bookings from the Today screen).
            const { data: staffRoles } = await supabase
                .from('user_roles')
                .select('role')
                .eq('user_id', user.id)
                .in('role', ['admin', 'customer_rep', 'caretaker']);

            if (staffRoles?.length) {
                // a caretaker books only in their own buildings (the room is checked against propertyId below)
                if (staffRoles.every(r => r.role === 'caretaker') && !inScope(await caretakerBuildings(supabase, user.id), propertyId)) {
                    return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
                }
                isInternalBooking = true;
            } else {
                console.warn(`Unauthorized manual booking attempt by ${user.id}`);
                return NextResponse.json({
                    error: 'Unauthorized: manual bookings are for 9jaRooms staff.'
                }, { status: 403 });
            }
        }

        // the public cannot label their own booking: source, type and notes are staff fields
        // (a website guest sending "maintenance" could otherwise get ₦0 or hide from staff screens)
        if (!isInternalBooking) {
            bookingSource = null; whatsappUserPhone = null;
            body.bookingType = null; body.notes = null; body.totalAmount = null; body.deposit = null;
        } else {
            if (bookingSource && !['website', 'whatsapp', 'phone', 'walk_in', 'referral', 'booking_com', 'airbnb', 'other', 'caretaker', 'operator', 'maintenance'].includes(bookingSource)) {
                return NextResponse.json({ error: 'Pick where the booking came from' }, { status: 400 });
            }
            // a block is a block however it is labelled: type and source always agree, so it is logged as one
            if (bookingSource === 'maintenance' || body.bookingType === 'maintenance') { bookingSource = 'maintenance'; body.bookingType = 'maintenance'; }
        }

        // "ext:" marks a guest's own online extension (lib/booking/extend.ts): never a staff request id
        if (body.requestId?.startsWith('ext:')) body.requestId = null;
        // the same request arriving twice (signal dropped, button tapped again) returns the first booking
        if (isInternalBooking && body.requestId) {
            const { data: same } = await supabase.from('bookings').select('id, status, expires_at, room_id, total_amount, guest_name, check_in, check_out, nights').eq('client_request_id', body.requestId).maybeSingle();
            if (same && ['cancelled', 'expired', 'no_show'].includes(same.status)) {
                // the first try did not get the room: this retry is a fresh attempt
                await supabase.from('bookings').update({ client_request_id: null }).eq('id', same.id);
            } else if (same) {
                // what the first tap actually created, so the phone can show it instead of assuming
                const { data: pays } = await supabase.from('booking_payments').select('amount').eq('booking_id', same.id);
                const first = { duplicate: true, roomId: same.room_id, total: Number(same.total_amount), status: same.status,
                    paid: (pays || []).reduce((t, p) => t + Number(p.amount), 0), guestName: same.guest_name,
                    checkIn: same.check_in, checkOut: same.check_out, nights: same.nights };
                if (same.status === 'pending') return transferHoldResponse(supabase, same.id, new Date(same.expires_at || Date.now()), first);
                return NextResponse.json({ success: true, bookingId: same.id, ...first });
            }
        }
        // the staff member's booking link this guest opened: in the page address, else remembered on their phone
        let link: BookingLink | null = isInternalBooking ? null
            : await findLink(supabase, body.linkCode) || await findLink(supabase, request.cookies.get(LINK_COOKIE)?.value);
        // a guest staying on (their room was taken, so the extend page sent them here) is an extension:
        // nobody earns commission on it (owner, 18 Dec 2026)
        // (the same test lets them start today: the website takes no other same-day booking, see below)
        const firstDay = lagosToday();
        // a staff link made for exactly this stay (same building, same two dates): the staff member has
        // checked that room themselves. A link for one night in one room is not a pass to start any other
        // stay today (review 22 Dec 2026); the room itself is checked further down, once it is known.
        const linkForStay = !!link && link.checkIn === checkIn && link.checkOut === checkOut && link.propertyId === propertyId;
        let stayingOn = false;
        if (!isInternalBooking && guestPhone && (link || checkIn === firstDay)) {
            const p10 = guestPhone.replace(/\D/g, '').slice(-10);
            if (p10.length === 10) {
                const { data: staying } = await supabase.from('bookings').select('guest_phone')
                    .in('status', ['confirmed', 'paid', 'checked_in', 'completed']).eq('check_out', checkIn).limit(500);
                stayingOn = (staying || []).some(b => String(b.guest_phone || '').replace(/\D/g, '').slice(-10) === p10);
            }
        }
        if (stayingOn) link = null;
        // a stay starting today that only a staff link allows: it is for that link's room alone
        const tonightByLink = !isInternalBooking && !stayingOn && linkForStay && checkIn === firstDay;
        // WEBSITE ROOMS (pilot, 14 Dec): ticked rooms are sold only on the website. Staff get the guest's
        // booking link instead; an admin may still book one (moving a guest, a real exception), and a
        // maintenance block is never a sale.
        const webOnly = await websiteRoomIds(supabase);
        let maySell: boolean | null = null;
        const staffMaySell = async () => (maySell ??= bookingSource === 'maintenance' || await isAdminUser(supabase, user?.id));
        // the units a booking may be given: the website sells only website rooms; staff (not admins)
        // never get one, whichever way the room is picked
        const allowedUnits = async (): Promise<{ only: Set<string> | null; not: Set<string> | null }> =>
            !isInternalBooking ? { only: webOnly, not: null } : webOnly && !(await staffMaySell()) ? { only: null, not: webOnly } : { only: null, not: null };
        if (isInternalBooking && webOnly && mode === 'single' && roomId && webOnly.has(roomId) && !(await staffMaySell())) {
            return NextResponse.json(await websiteOnlyRefusal(supabase, roomId, checkIn, checkOut), { status: 409 });
        }
        if (isInternalBooking && body.deposit && !['Cash', 'Bank Transfer', 'Transfer', 'POS', 'Moniepoint', 'Other'].includes(body.deposit.method || '')) {
            return NextResponse.json({ error: 'Pick how it was paid' }, { status: 400 });
        }
        if (isInternalBooking && body.deposit && body.totalAmount != null && body.deposit.amount > body.totalAmount + 1) {
            return NextResponse.json({ error: 'The amount paid is more than the price of the stay. Check both.' }, { status: 400 });
        }
        // a transfer deposit needs its reference, and one transfer pays one booking (audit 9 Dec, A2-03)
        if (isInternalBooking && body.deposit) {
            const ref = await checkTransferReference(supabase, body.deposit.method, body.deposit.reference, body.deposit.amount);
            // an exact repeat is refused; a near match (same ending) is let through here, the ledger's
            // unique reference index still stops the exact same transfer twice
            if (ref.error && !ref.warning) return NextResponse.json({ error: ref.error }, { status: ref.status || 400 });
            body.deposit.reference = ref.reference;
        } else if (body.deposit) {
            body.deposit.reference = null;
        }
        if (!isInternalBooking) {
            // online booking is switched on by an admin in the console; until then only an admin can
            // make a website booking (to test a real payment before guests can)
            if (!(await onlineBookingOpen(supabase))) {
                const { data: adminRole } = user ? await supabase.from('user_roles').select('role').eq('user_id', user.id).eq('role', 'admin').maybeSingle() : { data: null };
                if (!adminRole) return NextResponse.json({ error: CLOSED_MESSAGE }, { status: 403 });
            }
            // WhatsApp is how a guest gets their address when email fails (audit A1-01, B3-03)
            if (!phoneDigits(guestPhone)) return NextResponse.json({ error: 'Enter your WhatsApp number, so we can send you the address.' }, { status: 400 });
            if (checkIn < lagosToday()) return NextResponse.json({ error: 'Check-in date is in the past' }, { status: 400 });
            // NO SAME-DAY BOOKINGS ON THE WEBSITE (owner, 22 Dec 2026): a guest who needs a room today goes to
            // WhatsApp, where the team checks which rooms are really free. Two things may still start today:
            // a staff booking link for exactly these dates, and a guest staying on from a stay that ends today.
            if (checkIn === firstDay && !linkForStay && !stayingOn) return NextResponse.json({ error: SAME_DAY_MESSAGE, sameDay: true }, { status: 400 });
            if (checkIn > shiftDate(lagosToday(), 365)) return NextResponse.json({ error: 'Bookings open up to one year ahead.' }, { status: 400 });

            // the same guest trying again from the same connection (a failed card, the back button):
            // they go back to the checkout they already have, instead of being locked out by their own hold
            const retryEmail = (guestEmail || user?.email || '').trim().toLowerCase();
            const retryPhone = (guestPhone || '').replace(/\D/g, '').slice(-10);
            if (clientNet && retryPhone.length === 10) {
                const { data: same } = await supabase.from('bookings')
                    .select('id, room_id, room_type_id, booking_mode, expires_at, guest_phone, guest_email, paystack_authorization_url, total_amount')
                    .eq('status', 'pending').eq('property_id', propertyId).eq('check_in', checkIn).eq('check_out', checkOut)
                    .eq('client_ip', clientNet).gt('expires_at', new Date().toISOString())
                    .not('paystack_authorization_url', 'is', null).limit(5);
                // the website sends a grouped listing's id as roomId
                const match = (same || []).find(b => b.booking_mode === mode && (b.guest_phone || '').replace(/\D/g, '').slice(-10) === retryPhone
                    && (b.guest_email || '') === retryEmail
                    && (mode !== 'single' || b.room_id === roomId || b.room_type_id === (body.roomTypeId ?? roomId)));
                if (match) {
                    return NextResponse.json({
                        success: true, bookingId: match.id, paystackUrl: match.paystack_authorization_url, total: Number(match.total_amount),
                        payUrl: `${request.nextUrl.origin}/booking/pay/${match.id}`, expiresAt: match.expires_at,
                        holdMinutes: Math.max(Math.round((new Date(match.expires_at).getTime() - Date.now()) / 60000), 1),
                    });
                }
            }
            const guestKey = { email: guestEmail, phone: guestPhone, userId: user?.id };
            if (await overHoldLimit(supabase, clientNet, mode, guestKey)) return NextResponse.json({ error: WAITING_MESSAGE }, { status: 429 });
            // only live listings can be booked by the public
            const { data: listing } = await supabase.from('properties').select('is_active, is_deleted, address').eq('id', propertyId).maybeSingle();
            if (!listing || !listing.is_active || listing.is_deleted) return NextResponse.json({ error: 'This property is not available.' }, { status: 404 });
            // a guest who pays must get the address straight away (audit B3-12)
            if (!String(listing.address || '').trim()) return NextResponse.json({ error: 'This room cannot be booked online yet. Message us on WhatsApp and we will book you in.' }, { status: 409 });
        }
        if (isInternalBooking && checkIn < shiftDate(lagosToday(), -2)) {
            // staff cannot quietly backdate a stay (an admin can, for corrections)
            const { data: mine } = await supabase.from('user_roles').select('role').eq('user_id', user.id).eq('role', 'admin').maybeSingle();
            if (!mine) return NextResponse.json({ error: 'A stay that started more than 2 days ago can only be entered by an admin.' }, { status: 403 });
        }
        // a viewing: only reps and admins hand one over, only to a caretaker, only as a lock
        let viewing: { caretakerId: string; hours: number; when: string | null; name: string } | null = null;
        if (body.viewing) {
            if (!isHold || mode !== 'single' || body.bookingType === 'maintenance') return NextResponse.json({ error: 'A viewing holds one room for a guest' }, { status: 400 });
            const { data: mine } = await supabase.from('user_roles').select('role').eq('user_id', user.id).in('role', ['admin', 'customer_rep']).limit(1).maybeSingle();
            if (!mine) return NextResponse.json({ error: 'Viewings are handed over by customer reps' }, { status: 403 });
            // whoever shows the room: a caretaker or another rep, never the person holding it
            const { data: ct } = body.viewing.caretakerId === user.id ? { data: null } : await supabase.from('user_roles').select('role').eq('user_id', body.viewing.caretakerId).in('role', ['caretaker', 'customer_rep']);
            const { data: ctUser } = await supabase.auth.admin.getUserById(body.viewing.caretakerId);
            if (!ct?.length || !ctUser?.user || (ctUser.user.banned_until && new Date(ctUser.user.banned_until).getTime() > Date.now())) {
                return NextResponse.json({ error: 'Pick who will show the room (not yourself)' }, { status: 400 });
            }
            if (ct.every(r => r.role === 'caretaker') && !inScope(await caretakerBuildings(supabase, body.viewing.caretakerId), propertyId)) {
                return NextResponse.json({ error: 'That caretaker does not look after this building. Pick someone else.' }, { status: 400 });
            }
            if (!(guestPhone || '').replace(/\D/g, '').match(/\d{10}$/)) return NextResponse.json({ error: "Enter the guest's phone number, so whoever shows the room can call them" }, { status: 400 });
            const { count: open } = await supabase.from('bookings').select('id', { count: 'exact', head: true })
                .eq('created_by', user.id).eq('status', 'pending').not('viewing_with', 'is', null).gt('expires_at', new Date().toISOString());
            if ((open || 0) >= MAX_OPEN_VIEWINGS) return NextResponse.json({ error: `You already have ${MAX_OPEN_VIEWINGS} rooms held for viewings. Release one before holding another.` }, { status: 409 });
            viewing = { caretakerId: body.viewing.caretakerId, hours: body.viewing.hours, when: body.viewing.when || null,
                name: ctUser.user.app_metadata?.name || (ctUser.user.email || '').split('@')[0] };
        }
        if (isInternalBooking && stayDates(checkIn, checkOut).length > 365) {
            return NextResponse.json({ error: 'A stay can be at most a year. Make a second booking for the rest.' }, { status: 400 });
        }

        // 1. Generate date array (check-in to day before check-out)
        if (!/^\d{4}-\d{2}-\d{2}/.test(checkIn) || !/^\d{4}-\d{2}-\d{2}/.test(checkOut)) {
            return NextResponse.json({ error: 'Dates must be YYYY-MM-DD' }, { status: 400 });
        }
        const dates = stayDates(checkIn, checkOut);
        if (dates.length === 0) {
            return NextResponse.json({ error: 'Check-out must be after check-in' }, { status: 400 });
        }

        // ============================================================
        // ROOM-TYPE RESOLUTION: a pooled room type (e.g. Kaura "Classic
        // Room" backed by 8 units) resolves to one concrete free unit
        // here, then flows through the normal single-room path below.
        // The unit is the one the stay fits tightest (lib/booking/fit.ts);
        // claimDates still settles any true collision between two guests.
        // ============================================================
        let roomTypePricing: { total: number; perNight: number } | null = null;
        let webHoldCap: { scope: { roomTypeId: string } | { propertyId: string }; allowed: number } | null = null;
        let resolvedRoomTypeId: string | null = null;
        let pickedForGuest = false;   // we chose the unit (the guest asked for a room type, not a unit)
        let roomTypeIdParam = body.roomTypeId ?? null;

        // Pooled listings send the room-type id in the roomId slot (the type
        // is what the guest sees as "the room") — detect and reroute it.
        if (mode === 'single' && roomId && !roomTypeIdParam) {
            const { data: maybeType } = await supabase
                .from('room_types')
                .select('id')
                .eq('id', roomId)
                .maybeSingle();
            if (maybeType) {
                roomTypeIdParam = roomId;
                roomId = undefined;
            }
        }

        if (mode === 'single' && roomTypeIdParam) {
            const { data: roomType } = await supabase
                .from('room_types')
                .select('*')
                .eq('id', roomTypeIdParam)
                .eq('is_active', true)
                .single();

            if (!roomType || roomType.property_id !== propertyId) {
                return NextResponse.json({ error: 'Room type not found' }, { status: 404 });
            }

            const pool = await allowedUnits();
            const candidates = (await findFreeUnits(supabase, roomType.id, dates, pool.only)).filter(u => !pool.not?.has(u.id));
            if (candidates.length === 0) {
                return NextResponse.json(
                    { error: 'This room is fully booked for the selected dates.' },
                    { status: 409 }
                );
            }

            // a guest sent by staff for this very room type may take the last free room: the limit on
            // unpaid checkouts is there for strangers, and per-guest limits still apply to everyone
            if (!isInternalBooking && link?.roomTypeId !== roomType.id) {
                const open = await openWebsiteHolds(supabase, { roomTypeId: roomType.id }, checkIn, checkOut);
                webHoldCap = { scope: { roomTypeId: roomType.id }, allowed: Math.max(1, Math.floor((candidates.length + open) / 2)) };
                if (open >= webHoldCap.allowed) return NextResponse.json({ error: BUSY_MESSAGE }, { status: 429 });
            }
            // the room staff promised, when it is still free; otherwise the room this stay fits tightest
            // (fills a gap before another guest's arrival before it opens a room that is free for weeks)
            const pick = candidates.find(u => u.id === link?.roomId) || (await tightestFirst(supabase, candidates, checkIn, checkOut))[0];
            roomId = pick.id;
            pickedForGuest = true;
            resolvedRoomTypeId = roomType.id;
            roomTypePricing = await priceRoomTypeStay(supabase, roomType, dates);
        }

        // ============================================================
        // BUNDLE PATH (whole-apartment / 2-bedroom) — occupies ALL rooms.
        // Single-room bookings skip this entirely and use the path below.
        // ============================================================
        if (mode === 'two_bed' || mode === 'whole') {
            if (body.totalAmount != null || body.deposit) {
                return NextResponse.json({ error: 'For a whole flat, book at the listed price, then change the price or record the payment on the booking.' }, { status: 400 });
            }
            // 1. Load the property bundle config + ALL its active rooms.
            const { data: propertyRow } = await supabase
                .from('properties')
                .select('*, owner:owners(*)')
                .eq('id', propertyId)
                .single();

            if (!propertyRow) return NextResponse.json({ error: 'Property not found' }, { status: 404 });

            const property = propertyRow as {
                id: string;
                name: string;
                is_apartment: boolean | null;
                whole_apartment_price: number | null;
                two_bed_price: number | null;
                price_per_night: number | null;
                minimum_stay: number | null;
                owner?: { paystack_subaccount_code?: string | null } | null;
            };

            const { data: roomRows } = await supabase
                .from('rooms')
                .select('id, name, room_type, unit_code, price_per_night')
                .eq('property_id', propertyId)
                .eq('is_active', true);

            const rooms = (roomRows || []) as (RoomLite & { unit_code: string | null })[];

            const bundlePrice = mode === 'whole'
                ? property.whole_apartment_price
                : property.two_bed_price;

            // A property is sold as duplex units when it has number-coded units
            // (1A/1B/1C…) and a bundle price set, even though is_apartment=false
            // (Kaura pools rooms under room_types). Otherwise it's the simple
            // single-apartment model that computeOptions handles.
            const duplexUnits = groupDuplexes(rooms);
            const isDuplexProperty = !property.is_apartment && duplexUnits.length > 0 && bundlePrice != null;

            if (!property.is_apartment && !isDuplexProperty) {
                return NextResponse.json(
                    { error: 'This property is not available as an apartment bundle.' },
                    { status: 400 }
                );
            }
            if (bundlePrice == null) {
                return NextResponse.json(
                    { error: 'This property is not available as an apartment bundle.' },
                    { status: 400 }
                );
            }

            // 2. Build the unavailable Set using the same expired-hold rule the
            //    apartment availability map uses (held + future expiry, or
            //    booked/cleaning/maintenance = unavailable).
            const roomIds = rooms.map(r => r.id);
            const { data: rawAvailability } = await supabase
                .from('availability')
                .select('room_id, date, status, booking:bookings(expires_at, status)')
                .in('room_id', roomIds)
                .in('date', dates);

            const now = new Date();
            const unavailableSet = new Set<string>();
            for (const slot of (rawAvailability || []) as unknown as Array<{
                room_id: string;
                date: string;
                status: string;
                booking?: { expires_at: string | null; status?: string | null } | null;
            }>) {
                if (isBlockedSlot(slot, now)) unavailableSet.add(`${slot.room_id}|${slot.date}`);
            }
            // a guest still checked in past their check-out is in that room tonight
            if (dates.includes(lagosToday())) {
                for (const id of await overstayRooms(supabase, roomIds)) unavailableSet.add(`${id}|${lagosToday()}`);
            }

            // 3. Resolve the requested bundle to a concrete option.
            let option: BookingOption | undefined;
            const nights = Math.max(1, dates.length);

            if (isDuplexProperty) {
                // Pick a free duplex unit (all its rooms free for the dates) and
                // book the whole unit. 3-bed uses all 3 rooms; 2-bed uses 2 and
                // holds the 3rd empty (locked). Bundle price is fixed.
                const free = freeDuplexes(duplexUnits, unavailableSet, dates);
                if (free.length > 0) {
                    const unit = free[0];
                    const perNight = bundlePrice;
                    if (mode === 'whole') {
                        option = {
                            type: 'whole', label: unit.roomIds.length >= 3 ? `${unit.roomIds.length}-Bed Duplex` : `${unit.roomIds.length}-Bed Flat`, key: `whole:${unit.duplexNo}`,
                            pricePerNight: perNight, price: perNight * nights,
                            roomIds: unit.roomIds, lockedRoomIds: [], available: true,
                        };
                    } else {
                        option = {
                            type: 'two_bed', label: '2-Bed Duplex', key: `two_bed:${unit.duplexNo}`,
                            pricePerNight: perNight, price: perNight * nights,
                            roomIds: unit.roomIds.slice(0, 2),
                            lockedRoomIds: unit.roomIds.slice(2),
                            available: true,
                        };
                    }
                }
            } else {
                const apt: ApartmentLite = {
                    id: property.id,
                    is_apartment: !!property.is_apartment,
                    property_price: property.price_per_night ?? 0,
                    whole_apartment_price: property.whole_apartment_price ?? null,
                    two_bed_price: property.two_bed_price ?? null,
                    rooms,
                };
                option = computeOptions(apt, unavailableSet, checkIn, checkOut, dates)
                    .find(o => o.type === mode);
            }

            if (!option || !option.available) {
                return NextResponse.json(
                    { error: 'Those dates are no longer available for this option.' },
                    { status: 409 }
                );
            }

            const consumedRoomIds = [...option.roomIds, ...option.lockedRoomIds];
            const nightCount = dates.length;
            // a whole flat takes every room in it: website rooms among them follow the website-room rule
            const webRoom = webOnly ? consumedRoomIds.find(id => webOnly.has(id)) : undefined;
            if (webOnly && !isInternalBooking && consumedRoomIds.some(id => !webOnly.has(id))) {
                return NextResponse.json({ error: 'This flat is not available online. Message us and we will book you in.' }, { status: 404 });
            }
            if (isInternalBooking && webRoom && !(await staffMaySell())) {
                return NextResponse.json(await websiteOnlyRefusal(supabase, webRoom, checkIn, checkOut), { status: 409 });
            }

            // Validate minimum stay (same rule as single path).
            if (property.minimum_stay && nightCount < property.minimum_stay) {
                return NextResponse.json(
                    { error: `Minimum stay is ${property.minimum_stay} nights. You selected ${nightCount}.` },
                    { status: 400 }
                );
            }

            if (!isInternalBooking) {
                webHoldCap = { scope: { propertyId }, allowed: 1 };
                if (await openWebsiteHolds(supabase, webHoldCap.scope, checkIn, checkOut) >= 1) return NextResponse.json({ error: BUSY_MESSAGE }, { status: 429 });
                if (body.expectedTotal != null && Math.abs(body.expectedTotal - option.price) > 1) {
                    return NextResponse.json({ error: `The price for these dates is ₦${Math.round(option.price).toLocaleString('en-NG')}. Check it and tap Pay again.`, priceChanged: true, total: option.price }, { status: 409 });
                }
            }

            // 9jaRooms manages every property itself now: payments land in the
            // main Paystack account unless an owner sub-account is still set.
            const subaccount = property.owner?.paystack_subaccount_code || null;

            // Bundles use FIXED bundle pricing — no discount_rules applied.
            const totalAmount = option.price;
            const pricePerNight = option.pricePerNight;
            const bookingType = body.bookingType || 'guest';

            // 4. Create the booking (representative room = first sold room).
            const initialStatus = isInternalBooking && !isHold ? 'confirmed' : 'pending';
            const reference = generateReference();
            const expiresAt = holdExpiry(Date.now(), isHold ? (body.lockMinutes ?? HOLD_MINUTES) : WEBSITE_HOLD_MINUTES);

            let source = bookingSource || 'website';
            if (!bookingSource) {
                if (isInternalBooking && bookingType === 'maintenance') source = 'maintenance';
                else if (isInternalBooking) source = 'caretaker';
                else if (whatsappUserPhone) source = 'whatsapp';
            }

            const bookingNotes = body.notes || (isInternalBooking
                ? (bookingType === 'maintenance' ? 'Blocked for Maintenance' : 'Manual Booking (Caretaker/Agent)')
                : null);

            const finalGuestEmail = (guestEmail || (user?.email ? user.email : null))?.trim().toLowerCase() || null;

            const { data: booking, error: bookingError } = await supabase
                .from('bookings')
                .insert({
                    room_id: option.roomIds[0],
                    property_id: propertyId,
                    guest_name: guestName,
                    guest_email: finalGuestEmail,
                    guest_phone: guestPhone || null,
                    user_id: user?.id || null,
                    check_in: checkIn,
                    check_out: checkOut,
                    nights: nightCount,
                    price_per_night: pricePerNight,
                    total_amount: totalAmount,
                    status: initialStatus,
                    booking_mode: mode,
                    paystack_reference: reference,
                    expires_at: initialStatus === 'pending' ? expiresAt.toISOString() : null,
                    notes: bookingNotes,
                    booking_source: source,
                    // the staff member who took it (their 1.5% commission); never for blocks or website guests
                    created_by: isInternalBooking && bookingType !== 'maintenance' ? user.id : null,
                    client_ip: isInternalBooking ? null : clientNet,
                    link_amount: isInternalBooking ? null : totalAmount,
                    standard_rate: pricePerNight,
                })
                .select()
                .single();

            if (bookingError) throw new Error(bookingError.message);
            if (!isInternalBooking) {
                const mine = await overHoldLimit(supabase, clientNet, mode, { email: guestEmail, phone: guestPhone, userId: user?.id }, true);
                if (mine || (webHoldCap && await openWebsiteHolds(supabase, webHoldCap.scope, checkIn, checkOut, booking) >= webHoldCap.allowed)) {
                    await rollbackReservation(supabase, booking.id);
                    return NextResponse.json({ error: mine ? WAITING_MESSAGE : BUSY_MESSAGE }, { status: 429 });
                }
            }

            // 5. Atomic reservation across ALL consumed rooms (sold + locked).
            const availabilityStatus: 'held' | 'booked' = initialStatus === 'pending' ? 'held' : 'booked';

            const conflictDates = await claimDates(supabase, consumedRoomIds, dates, availabilityStatus, booking.id);

            if (conflictDates.length > 0) {
                console.warn(`[Race Condition] Bundle booking ${booking.id} lost race for dates: ${conflictDates.map(d => d.date).join(', ')}`);
                await rollbackReservation(supabase, booking.id);
                return NextResponse.json(
                    { error: 'Sorry, those dates were just booked by someone else. Please try different dates.' },
                    { status: 409 }
                );
            }

            // 6. Record the full room set: sold rooms carry their own price,
            //    locked rooms (the held-empty room of a 2-bed) carry price 0.
            const priceById = new Map(rooms.map(r => [r.id, r.price_per_night]));
            const soldSet = new Set(option.roomIds);
            const bookingRoomRows = consumedRoomIds.map(room_id => ({
                booking_id: booking.id,
                room_id,
                price_per_night: soldSet.has(room_id) ? (priceById.get(room_id) ?? 0) : 0,
                is_locked: !soldSet.has(room_id),
            }));
            await supabase.from('booking_rooms').insert(bookingRoomRows);

            if (transferHold) return transferHoldResponse(supabase, booking.id, expiresAt, { total: totalAmount, roomId: option.roomIds[0] });
            // who sent this guest, saved before they can pay
            if (link) await recordLinkUse(supabase, booking.id, link);
            // 7. Payment — same branch logic as the single path, bundle total.
            if (!isInternalBooking || bookingSource === 'operator' || isHold) {
                try {
                    let origin = request.nextUrl.origin;
                    const allowedOrigins = ['https://9jarooms.com', 'https://www.9jarooms.com', 'http://localhost:3000'];
                    if (!allowedOrigins.includes(origin) && !origin.endsWith('.vercel.app') && !origin.startsWith('http://localhost:')) {
                        origin = process.env.NEXT_PUBLIC_APP_URL || 'https://9jarooms.com';
                    }

                    const payment = await initializePayment({
                        email: finalGuestEmail ? finalGuestEmail.trim() : 'booking@9jarooms.com',
                        amount: withFee(totalAmount) * 100,   // the guest pays Paystack's fee on top
                        reference: reference,
                        subaccount,
                        callbackUrl: `${origin}/booking/confirm`,
                        metadata: {
                            booking_id: booking.id,
                            property_name: property.name,
                            room_name: option.label,
                            guest_name: guestName,
                            whatsapp_user_phone: whatsappUserPhone,
                            ...(isInternalBooking ? {} : { meta: metaOf(request) }),
                        },
                    });

                    await saveLink(supabase, booking.id, payment.data, totalAmount);

                    if (!isInternalBooking) {
                        notifyCaretakersHold(supabase, booking.id).catch(e => console.warn('[Booking API] caretaker alert failed:', e?.message));
                        await recordConsent(supabase, booking.id, !!body.marketingConsent, guestPhone, finalGuestEmail);
                    }

                    return NextResponse.json({
                        success: true,
                        bookingId: booking.id,
                        paystackUrl: payment.data.authorization_url,
                        payUrl: `${origin}/booking/pay/${booking.id}`,
                        reference: reference,
                        total: totalAmount,
                        expiresAt: expiresAt.toISOString(),
                        holdMinutes: Math.max(Math.round((expiresAt.getTime() - Date.now()) / 60000), 1),
                    });
                } catch (payError) {
                    console.error('Paystack Init Error:', payError);
                    const message = payError instanceof Error ? payError.message : null;
                    return paystackFailed(supabase, booking.id, isHold, request.nextUrl.origin, expiresAt, message);
                }
            } else {
                if (bookingType !== 'maintenance') await pushBooking(supabase, booking.id);
                else await logMaintenance(supabase, user?.id, option.roomIds[0], propertyId, checkIn, checkOut, nightCount);
                return NextResponse.json({
                    success: true,
                    bookingId: booking.id,
                    message: 'Booking confirmed successfully (Manual Block)',
                });
            }
        }

        // Quick pre-check: fast-fail if dates are obviously unavailable
        // (This is just an optimization — the real protection is below).
        // Expired holds do not count, exactly as the calendar shows them.
        const { data: slots } = await supabase
            .from('availability')
            .select('date, status, booking:bookings(expires_at, status)')
            .eq('room_id', roomId)
            .in('date', dates);
        const preNow = new Date();
        const unavailable = ((slots || []) as unknown as Array<{ status: string; booking?: { expires_at: string | null } | null }>)
            .filter(slot => isBlockedSlot(slot, preNow));

        if (unavailable.length > 0 || (await bookedStays(supabase, [roomId as string], checkIn, checkOut)).size > 0) {
            // We picked this unit a moment ago and another guest took it in between (two people booking the
            // same dates are sent to the same tightest room): give this guest the next tightest free unit
            // instead of turning them away while identical rooms stand free (review 22 Dec 2026).
            let next: { id: string } | undefined;
            if (pickedForGuest && resolvedRoomTypeId && !tonightByLink) {
                const pool = await allowedUnits();
                next = (await tightestFirst(supabase,
                    (await findFreeUnits(supabase, resolvedRoomTypeId, dates, pool.only)).filter(u => u.id !== roomId && !pool.not?.has(u.id)),
                    checkIn, checkOut))[0];
            }
            if (!next) {
                return NextResponse.json(
                    { error: `Room not available for selected dates` },
                    { status: 409 }
                );
            }
            roomId = next.id;
        }

        // a stay that starts today on a staff link is for the room that link names, and no other
        if (tonightByLink && roomId !== link?.roomId) return NextResponse.json({ error: SAME_DAY_MESSAGE, sameDay: true }, { status: 400 });

        // 2. Get details (price, owner)
        const { data: room } = await supabase
            .from('rooms')
            .select('*, property:properties(*, owner:owners(*))')
            .eq('id', roomId)
            .single();

        if (!room || room.is_active === false) return NextResponse.json({ error: 'That room is no longer in use. Refresh and pick another.' }, { status: 404 });
        if (room.property_id !== propertyId) return NextResponse.json({ error: 'That room is not in this property.' }, { status: 400 });
        // the public books a listing, never a cheaper unit behind it: a unit in a group pays the group's price
        if (!isInternalBooking && webOnly && !webOnly.has(room.id)) return NextResponse.json({ error: 'That room is not available online.' }, { status: 404 });
        if (!isInternalBooking && !roomTypePricing && room.room_type_id) {
            const { data: group } = await supabase.from('room_types').select('id, price_per_night, is_active').eq('id', room.room_type_id).single();
            if (!group || group.is_active === false) return NextResponse.json({ error: 'That room is not available online.' }, { status: 404 });
            roomTypePricing = await priceRoomTypeStay(supabase, group, dates);
            resolvedRoomTypeId = group.id;
            // the same cap as booking the group itself: a unit id is no way round it (review of A1-01)
            const free = await findFreeUnits(supabase, group.id, dates, webOnly);
            // a guest sent by staff for this very room may take it: the cap is there for strangers
            if (link?.roomId !== room.id) {
                const open = await openWebsiteHolds(supabase, { roomTypeId: group.id }, checkIn, checkOut);
                webHoldCap = { scope: { roomTypeId: group.id }, allowed: Math.max(1, Math.floor((free.length + open) / 2)) };
                if (open >= webHoldCap.allowed) return NextResponse.json({ error: BUSY_MESSAGE }, { status: 429 });
            }
        }

        // a guest still checked in past their check-out date is still in the room tonight
        const today = lagosToday();
        if (dates.includes(today)) {
            const overstay = (await overstayRooms(supabase)).has(roomId as string);
            if (overstay) return NextResponse.json({ error: isInternalBooking
                ? 'A guest is still checked in to this room past their check-out. Check them out (or extend them) first.'
                : 'Sorry, this room is not free tonight. Please pick another room or date.' }, { status: 409 });
        }

        const property = (room as any).property;
        const owner = property?.owner;
        const pricePerNight = roomTypePricing
            ? roomTypePricing.perNight
            : (room.price_per_night || property.price_per_night);
        const nightCount = dates.length;

        // Validate minimum stay
        if (property.minimum_stay && nightCount < property.minimum_stay) {
            return NextResponse.json(
                { error: `Minimum stay is ${property.minimum_stay} nights. You selected ${nightCount}.` },
                { status: 400 }
            );
        }

        // Handle Maintenance vs Guest Booking type
        const bookingType = body.bookingType || 'guest';

        // Room-type stays price per-date (overrides included); plain rooms
        // stay on the flat nightly rate.
        let totalAmount = roomTypePricing ? roomTypePricing.total : pricePerNight * nightCount;

        // Apply discount from property's discount_rules (the same function the pages quote with)
        if (bookingType !== 'maintenance') totalAmount = applyDiscount(totalAmount, nightCount, property.discount_rules, resolvedRoomTypeId);
        // the guest is charged what they were shown, or told the new price before anything is held
        if (!isInternalBooking && body.expectedTotal != null && Math.abs(body.expectedTotal - totalAmount) > 1) {
            return NextResponse.json({ error: `The price for these dates is ₦${Math.round(totalAmount).toLocaleString('en-NG')}. Check it and tap Pay again.`, priceChanged: true, total: totalAmount }, { status: 409 });
        }

        if (bookingType === 'maintenance') {
            totalAmount = 0;
        }
        const standardTotal = totalAmount;
        // staff: the price agreed with the guest is the price (and what a Paystack link charges)
        if (isInternalBooking && body.totalAmount != null && bookingType !== 'maintenance') totalAmount = Math.round(body.totalAmount);

        // Payments land in the main Paystack account unless an owner
        // sub-account is still set (9jaRooms manages every property now).
        const subaccount = (owner as any)?.paystack_subaccount_code || null;

        // 3. Create Booking
        const initialStatus = isInternalBooking && !isHold ? 'confirmed' : 'pending';
        const reference = generateReference();
        const expiresAt = holdExpiry(Date.now(), viewing ? viewing.hours * 60 : isHold ? (body.lockMinutes ?? HOLD_MINUTES) : WEBSITE_HOLD_MINUTES);

        // Determine booking source for CRM tracking
        let source = bookingSource || 'website';
        if (!bookingSource) {
            if (isInternalBooking && bookingType === 'maintenance') source = 'maintenance';
            else if (isInternalBooking) source = 'caretaker';
            else if (whatsappUserPhone) source = 'whatsapp';
        }

        const bookingNotes = body.notes || (isInternalBooking
            ? (bookingType === 'maintenance' ? 'Blocked for Maintenance' : 'Manual Booking (Caretaker/Agent)')
            : null);

        // If it's a manual booking from an operator, we WANT to use the guestEmail they entered
        // Only fallback to user.email if it's a maintenance block or caretaker booking themselves
        // For standard guests, use the provided guestEmail, or fallback to their session user email
        const finalGuestEmail = (guestEmail || (user?.email ? user.email : null))?.trim().toLowerCase() || null;

        const { data: booking, error: bookingError } = await supabase
            .from('bookings')
            .insert({
                room_id: roomId,
                // only reference the column for pooled bookings so plain
                // bookings keep working before the CRM migration runs
                ...(resolvedRoomTypeId ? { room_type_id: resolvedRoomTypeId } : {}),
                property_id: propertyId,
                guest_name: guestName,
                guest_email: finalGuestEmail,
                guest_phone: guestPhone || null,
                user_id: user?.id || null,
                check_in: checkIn,
                check_out: checkOut,
                nights: nightCount,
                price_per_night: pricePerNight,
                total_amount: totalAmount,
                status: initialStatus,
                booking_mode: 'single',
                paystack_reference: reference,
                expires_at: initialStatus === 'pending' ? expiresAt.toISOString() : null,
                notes: bookingNotes,
                booking_source: source,
                created_by: isInternalBooking && bookingType !== 'maintenance' ? user.id : null,
                client_request_id: isInternalBooking ? body.requestId || null : null,
                client_ip: isInternalBooking ? null : clientNet,
                link_amount: isInternalBooking ? null : totalAmount,
                standard_rate: Math.round(standardTotal / Math.max(nightCount, 1)),
                ...(viewing ? { viewing_with: viewing.caretakerId, viewing_when: viewing.when } : {}),
                ...(isInternalBooking && body.totalAmount != null ? { price_per_night: Math.round(totalAmount / Math.max(nightCount, 1)) } : {}),
            })
            .select()
            .single();

        if (bookingError) throw new Error(bookingError.message);
        if (!isInternalBooking) {
            const mine = await overHoldLimit(supabase, clientNet, mode, { email: guestEmail, phone: guestPhone, userId: user?.id }, true);
            if (mine || (webHoldCap && await openWebsiteHolds(supabase, webHoldCap.scope, checkIn, checkOut, booking) >= webHoldCap.allowed)) {
                await rollbackReservation(supabase, booking.id);
                return NextResponse.json({ error: mine ? WAITING_MESSAGE : BUSY_MESSAGE }, { status: 429 });
            }
        }

        // Record the single room in booking_rooms (mirrors the bundle path).
        await supabase.from('booking_rooms').insert({
            booking_id: booking.id,
            room_id: roomId,
            price_per_night: pricePerNight,
            is_locked: false,
        });

        // 4. Atomic date reservation with race-condition protection
        // Strategy: INSERT availability rows. If a row already exists for a date
        // with a non-available status, upsert will overwrite — so we verify after.
        const availabilityStatus: 'held' | 'booked' = initialStatus === 'pending' ? 'held' : 'booked';

        // 5. VERIFY: Check that ALL dates now belong to OUR booking
        // This catches the race condition: if another booking snuck in
        // between our check and our upsert, some dates will have a
        // different booking_id
        const conflictDates = await claimDates(supabase, [roomId as string], dates, availabilityStatus, booking.id);

        if (conflictDates.length > 0 && resolvedRoomTypeId && !tonightByLink) {
            // same room type, another unit: the guest does not care which identical room they get
            await releaseClaim(supabase, booking.id);
            const pool = await allowedUnits();
            const others = await tightestFirst(supabase,
                (await findFreeUnits(supabase, resolvedRoomTypeId, dates, pool.only)).filter(u => u.id !== roomId && !pool.not?.has(u.id)),
                checkIn, checkOut);
            for (const u of others) {
                const c = await reclaim(supabase, booking.id, [u.id], dates, availabilityStatus);
                if (c.length === 0) {
                    roomId = u.id;
                    await supabase.from('bookings').update({ room_id: u.id }).eq('id', booking.id);
                    await supabase.from('booking_rooms').update({ room_id: u.id }).eq('booking_id', booking.id);
                    conflictDates.length = 0;
                    break;
                }
            }
        }
        if (conflictDates.length > 0) {
            // RACE LOST: Another booking claimed some dates first
            // Roll back: delete our availability rows and cancel booking
            console.warn(`[Race Condition] Booking ${booking.id} lost race for dates: ${conflictDates.map(d => d.date).join(', ')}`);

            await rollbackReservation(supabase, booking.id);

            return NextResponse.json(
                { error: 'Sorry, those dates were just booked by someone else. Please try different dates.' },
                { status: 409 }
            );
        }

        if (isInternalBooking && body.totalAmount != null && Math.round(body.totalAmount) !== standardTotal) {
            await supabase.from('audit_log').insert({ actor: user.id, booking_id: booking.id, action: 'agreed_price', detail: { standard: standardTotal, agreed: Math.round(body.totalAmount) } });
            // far from the listed price, in either direction: the owner sees it straight away
            if (standardTotal > 0 && (body.totalAmount < standardTotal * 0.7 || body.totalAmount > standardTotal * 1.5)) {
                await pushToAdmins(supabase, 'Unusual price on a booking', `${guestName}: agreed ₦${Math.round(body.totalAmount).toLocaleString('en-NG')}, listed ₦${Math.round(standardTotal).toLocaleString('en-NG')}`, user.id);
            }
        }
        if (isInternalBooking && !isHold && body.deposit && bookingType !== 'maintenance') {
            const { error: depErr } = await supabase.from('booking_payments').insert({
                booking_id: booking.id, amount: body.deposit.amount, method: body.deposit.method || null, note: 'At booking', recorded_by: user.id,
                reference: body.deposit.reference || null,
            });
            if (depErr) {
                // the money could not be recorded: undo the booking rather than leave it without its deposit
                await rollbackReservation(supabase, booking.id);
                return NextResponse.json({ error: /reference/i.test(depErr.message) ? 'That transfer reference was just recorded on another booking.' : 'Could not record the payment. Nothing was booked; try again.' }, { status: 409 });
            }
        }
        if (viewing) {
            await pushToUser(supabase, viewing.caretakerId, {
                title: 'Viewing for you', tag: `viewing-${booking.id}`, url: '/dashboard',
                body: `${guestName}${guestPhone ? ` (${guestPhone})` : ''} wants to see ${room?.unit_code || room?.name || 'the room'}${viewing.when ? ` · ${viewing.when}` : ''}. Held for ${viewing.hours} h.`,
            });
            await audit(supabase, user.id, booking.id, 'viewing_handed', { to: viewing.name, hours: viewing.hours, when: viewing.when });
        }
        if (transferHold) return transferHoldResponse(supabase, booking.id, expiresAt, { total: totalAmount, roomId, viewingWith: viewing?.name || null });
        // who sent this guest, saved before they can pay
        if (link) await recordLinkUse(supabase, booking.id, link);
        // 6. Initialize Paystack for public bookings AND operator bookings (operator sends link to client)
        if (!isInternalBooking || bookingSource === 'operator' || isHold) {
            try {
                // Secure the origin against Host Header Injection
                let origin = request.nextUrl.origin;
                const allowedOrigins = ['https://9jarooms.com', 'https://www.9jarooms.com', 'http://localhost:3000'];
                if (!allowedOrigins.includes(origin) && !origin.endsWith('.vercel.app') && !origin.startsWith('http://localhost:')) {
                    origin = process.env.NEXT_PUBLIC_APP_URL || 'https://9jarooms.com';
                }

                const payment = await initializePayment({
                    email: finalGuestEmail ? finalGuestEmail.trim() : 'booking@9jarooms.com',
                    amount: withFee(totalAmount) * 100, // kobo; the guest pays Paystack's fee on top
                    reference: reference,
                    subaccount: subaccount,
                    callbackUrl: `${origin}/booking/confirm`, // Verifies payment
                    metadata: {
                        booking_id: booking.id,
                        property_name: property.name,
                        room_name: room.name,
                        guest_name: guestName,
                        whatsapp_user_phone: whatsappUserPhone, // Pass sender phone for confirmation
                        // the guest's browser, for Meta's server copy of the Purchase (lib/meta-capi.ts)
                        ...(isInternalBooking ? {} : { meta: metaOf(request) }),
                    },
                });

                // Update booking with Paystack URL
                await saveLink(supabase, booking.id, payment.data, totalAmount);

                if (!isInternalBooking) {
                    notifyCaretakersHold(supabase, booking.id).catch(e => console.warn('[Booking API] caretaker alert failed:', e?.message));
                    await recordConsent(supabase, booking.id, !!body.marketingConsent, guestPhone, finalGuestEmail);
                }

                return NextResponse.json({
                    success: true,
                    bookingId: booking.id,
                    paystackUrl: payment.data.authorization_url,
                    payUrl: `${origin}/booking/pay/${booking.id}`,
                    reference: reference,
                    total: totalAmount,
                    expiresAt: expiresAt.toISOString(),
                    holdMinutes: Math.max(Math.round((expiresAt.getTime() - Date.now()) / 60000), 1),
                });

            } catch (payError: any) {
                console.error('Paystack Init Error:', payError);
                return paystackFailed(supabase, booking.id, isHold, request.nextUrl.origin, expiresAt, payError?.message || null);
            }
        } else {
            // Return success for internal booking immediately
            if (bookingType !== 'maintenance') await pushBooking(supabase, booking.id);
            else await logMaintenance(supabase, user?.id, roomId as string, propertyId, checkIn, checkOut, nightCount);
            return NextResponse.json({
                success: true,
                bookingId: booking.id,
                roomId,
                total: totalAmount,
                message: 'Booking confirmed successfully (Manual Block)',
            });
        }

    } catch (error) {
        console.error('Booking Error:', error);
        return NextResponse.json(
            { error: 'Failed to create booking' },
            { status: 500 }
        );
    }
}
