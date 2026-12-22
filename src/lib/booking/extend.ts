import type { SupabaseClient } from '@supabase/supabase-js';
import { claimDates, releaseClaim, stayDates, lagosToday, holdExpiry, WEBSITE_HOLD_MINUTES } from '@/lib/booking/hold';
import { isBlockedSlot, priceRoomTypeStay } from '@/lib/booking/room-types';
import { websiteRoomIds, siteUrl, bookingLink } from '@/lib/booking/website-rooms';
import { quoteRoomType, applyDiscount } from '@/lib/booking/quote';
import { addDays } from '@/lib/booking/limits';
import { audit } from '@/lib/booking/crm-ops';

// EXTEND YOUR STAY (owner, 18 Dec 2026). A website guest types the reference from their confirmation
// email and the phone number on the booking, picks how many more nights, and pays. Everything goes
// through the same calendar as any booking, so an extension can never double-book a room.
//
// The extra nights are a booking of their own (the "extension"), never added to the first booking:
//  - its money is its own, and no staff member earns commission on it (commission is worked out from
//    a booking's total, and the owner said extensions carry none)
//  - while the guest is paying, its nights are held for WEBSITE_HOLD_MINUTES like any website checkout,
//    and released by themselves if they walk away
// It is marked by client_request_id = "ext:<first booking id>" (unique, so one open extension per stay;
// staff requests may never start with "ext:"). Once paid it hands the stay over: on the first booking's
// check-out day the guest is checked out of it and checked in to the extension, with no staff tap.
//
// If the guest's own room is taken for those nights, they are offered the other rooms of the same
// building that are free (the normal booking form, dates filled in), then any room on the website.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const EXT_PREFIX = 'ext:';
export const isExtension = (b: { client_request_id?: string | null } | null | undefined) => String(b?.client_request_id || '').startsWith(EXT_PREFIX);
export const extensionOf = (b: { client_request_id?: string | null } | null | undefined) => (isExtension(b) ? String(b!.client_request_id).slice(EXT_PREFIX.length) : null);

const LIVE = ['confirmed', 'paid', 'checked_in'];
export const MAX_EXTRA_NIGHTS = 30;         // one extension adds up to a month (it was the website's 14-night limit until 22 Dec 2026)
export const MAX_TRIES_A_DAY = 5;          // payment attempts per stay in 24 hours

// What Paystack says about a payment: paid, still going (a bank transfer, an open checkout), or not paid.
async function paystackState(reference: string): Promise<'paid' | 'in_progress' | 'unpaid' | 'error'> {
    try {
        const { verifyPayment } = await import('@/lib/paystack');
        const st = String((await verifyPayment(reference))?.data?.status || '');
        if (st === 'success') return 'paid';
        if (['ongoing', 'pending', 'processing', 'queued'].includes(st)) return 'in_progress';
        return 'unpaid';
    } catch (e) {
        // Paystack has never seen the reference: the guest never reached the payment page
        return /not found/i.test(String((e as Error)?.message)) ? 'unpaid' : 'error';
    }
}

const last10 = (s: unknown) => String(s ?? '').replace(/\D/g, '').slice(-10);
// what a reference looks like (9JR-…): anything else is refused before the database is asked
export const cleanReference = (s: unknown) => {
    const r = String(s ?? '').trim().toUpperCase().replace(/\s+/g, '');
    // a short reference typed without its dashes (9JRK7M4Q2XWBC) is put back in shape
    const bare = r.replace(/-/g, '');
    if (/^9JR[A-Z0-9]{10}$/.test(bare)) return `9JR-${bare.slice(3, 8)}-${bare.slice(8)}`;
    return /^[A-Z0-9-]{6,60}$/.test(r) ? r : null;
};

export interface Stay {
    id: string; paystack_reference: string; room_id: string; room_type_id: string | null; property_id: string;
    guest_name: string; guest_email: string | null; guest_phone: string | null; user_id: string | null;
    check_in: string; check_out: string; nights: number; status: string; booking_mode: string | null;
    room: { unit_code: string | null; name: string | null } | null;
    property: { id: string; name: string | null; area: string | null; address: string | null; city: string | null; is_active: boolean | null; is_deleted: boolean | null; discount_rules: unknown } | null;
}
const STAY_FIELDS = 'id, paystack_reference, room_id, room_type_id, property_id, guest_name, guest_email, guest_phone, user_id, check_in, check_out, nights, status, booking_mode, client_request_id, room:rooms(unit_code, name), property:properties(id, name, area, address, city, is_active, is_deleted, discount_rules)';

// A stay the guest can still extend: it has not ended (a guest checked out this morning may still stay on).
const stillOn = (b: { status: string; check_out: string }, today: string) =>
    (LIVE.includes(b.status) && b.check_out >= today) || (b.status === 'completed' && b.check_out === today);

// The guest's stay from their reference and phone number. Follows any extensions already paid, so the
// first email's reference always finds the latest check-out. null when anything does not match (one
// answer for every failure, so nobody can learn which half they got right).
export async function findStay(db: Db, reference: unknown, phone: unknown): Promise<Stay | null> {
    const ref = cleanReference(reference);
    const p = last10(phone);
    if (!ref || p.length !== 10) return null;
    const { data: first, error } = await db.from('bookings').select(STAY_FIELDS).eq('paystack_reference', ref).maybeSingle();
    if (error) throw new Error(`Could not read the booking: ${error.message}`);
    if (!first || last10(first.guest_phone) !== p) return null;
    let cur = first as unknown as Stay & { client_request_id: string | null };
    for (let i = 0; i < 20; i++) {
        const { data: next } = await db.from('bookings').select(STAY_FIELDS)
            .eq('client_request_id', `${EXT_PREFIX}${cur.id}`).in('status', [...LIVE, 'completed']).maybeSingle();
        if (!next) break;
        cur = next as unknown as Stay & { client_request_id: string | null };
    }
    return stillOn(cur, lagosToday()) && cur.booking_mode !== 'two_bed' && cur.booking_mode !== 'whole' ? cur : null;
}

// How many nights after check-out the guest's own room is free, in a row (at most MAX_EXTRA_NIGHTS).
// Nights held by this guest's own unpaid extension do not count against them: paying again replaces it.
export async function freeNightsAfter(db: Db, stay: Stay): Promise<number> {
    const from = stay.check_out;
    const until = addDays(from, MAX_EXTRA_NIGHTS);
    const window = stayDates(from, until);
    const mine = `${EXT_PREFIX}${stay.id}`;
    const [{ data: cells, error }, { data: direct, error: e2 }, { data: viaRooms, error: e3 }] = await Promise.all([
        db.from('availability').select('date, status, booking_id, booking:bookings(status, expires_at, client_request_id)')
            .eq('room_id', stay.room_id).in('date', window),
        db.from('bookings').select('id, check_in, check_out').eq('room_id', stay.room_id).in('status', LIVE)
            .lt('check_in', until).gt('check_out', from),
        db.from('booking_rooms').select('booking:bookings!inner(id, status, check_in, check_out)').eq('room_id', stay.room_id)
            .in('booking.status', LIVE).lt('booking.check_in', until).gt('booking.check_out', from),
    ]);
    // a read that failed must never look like "free"
    if (error || e2 || e3) throw new Error(`Could not read the calendar: ${(error || e2 || e3)!.message}`);
    const now = new Date();
    const taken = new Set<string>();
    for (const c of (cells || []) as unknown as { date: string; status: string; booking_id: string | null; booking?: { status: string; expires_at: string | null; client_request_id: string | null } | null }[]) {
        if (c.booking_id === stay.id) continue;
        if (c.booking?.client_request_id === mine && c.booking.status === 'pending') continue;
        if (isBlockedSlot(c, now)) taken.add(c.date);
    }
    const stays = [...(direct || []), ...((viaRooms || []) as unknown as { booking: { id: string; check_in: string; check_out: string } }[]).map(r => r.booking)];
    for (const b of stays as { id: string; check_in: string; check_out: string }[]) {
        if (b.id === stay.id) continue;
        for (const d of stayDates(b.check_in, b.check_out)) taken.add(d);
    }
    let n = 0;
    for (const d of window) { if (taken.has(d)) break; n++; }
    return n;
}

export interface OtherRoom { roomTypeId: string; name: string; total: number; nights: number; link: string }
export type ExtensionQuote =
    | { sameRoom: true; nights: number; checkIn: string; checkOut: string; total: number; freeNights: number }
    | { sameRoom: false; nights: number; checkIn: string; checkOut: string; freeNights: number; others: OtherRoom[]; searchLink: string };

// The price of the extra nights in the guest's own room: the same sum a new booking of that room pays
// (price changes for special dates, then the long-stay discount on the extra nights).
async function sameRoomPrice(db: Db, stay: Stay, dates: string[]): Promise<number | null> {
    if (!stay.room_type_id) return null;
    const { data: type } = await db.from('room_types').select('id, price_per_night, is_active').eq('id', stay.room_type_id).maybeSingle();
    if (!type || type.is_active === false) return null;
    const price = await priceRoomTypeStay(db as never, type, dates);
    return applyDiscount(price.total, dates.length, stay.property?.discount_rules, stay.room_type_id);
}

// Is the guest's room a website room on a live listing? Only those are extended online.
export async function extendsOnline(db: Db, stay: Stay): Promise<boolean> {
    const web = await websiteRoomIds(db);
    return !!web?.has(stay.room_id) && !!stay.room_type_id && !!stay.property && !stay.property.is_deleted && !!stay.property.is_active;
}

export async function quoteExtension(db: Db, stay: Stay, nights: number): Promise<ExtensionQuote> {
    const checkIn = stay.check_out, checkOut = addDays(stay.check_out, nights);
    const dates = stayDates(checkIn, checkOut);
    const freeNights = await freeNightsAfter(db, stay);
    if (nights <= freeNights) {
        const total = await sameRoomPrice(db, stay, dates);
        if (total != null) return { sameRoom: true, nights, checkIn, checkOut, total, freeNights };
    }
    // the guest's own room is taken: every other room type of the same building with a room free for
    // ALL those nights, at the price the booking form will charge
    // ONLY website rooms (owner, 18 Dec 2026): a type is offered only for a free room on the website
    // list, never one staff sell. No list (or an unreadable one) means nothing is offered here.
    const web = (await websiteRoomIds(db)) || new Set<string>();
    const { data: rooms } = await db.from('rooms').select('id, room_type_id').eq('property_id', stay.property_id).eq('is_active', true);
    const typeIds = [...new Set(((rooms || []) as { id: string; room_type_id: string | null }[])
        .filter(r => r.room_type_id && web.has(r.id)).map(r => r.room_type_id as string))];
    const others: OtherRoom[] = [];
    for (const typeId of typeIds) {
        const q = await quoteRoomType(db as never, typeId, checkIn, checkOut, web);
        if (!q?.available || !q.live) continue;
        const { data: t } = await db.from('room_types').select('name').eq('id', typeId).maybeSingle();
        others.push({ roomTypeId: typeId, name: String(t?.name || 'Room'), total: q.total, nights: q.nights, link: `${bookingLink(stay.property_id, typeId, checkIn, checkOut)}&ext=1` });
    }
    others.sort((a, b) => a.total - b.total);
    // the search page takes no stay that starts today, so on check-out day there is no link to give:
    // the page sends the guest to WhatsApp instead (it used to send them to a "no same-day bookings" error)
    return { sameRoom: false, nights, checkIn, checkOut, freeNights, others, searchLink: checkIn > lagosToday() ? `${siteUrl()}/rooms?in=${checkIn}&out=${checkOut}` : '' };
}

// Start paying for the extra nights: the extension booking is made and its nights held for the guest
// while they pay. Their own earlier unpaid try (the back button, a failed card) is replaced, not stacked.
export async function startExtension(db: Db, stay: Stay, nights: number, opts: { clientNet: string | null }): Promise<
    { ok: true; booking: { id: string; paystack_reference: string; total_amount: number; expires_at: string }; quote: Extract<ExtensionQuote, { sameRoom: true }> }
    | { ok: false; status: number; error: string; quote?: ExtensionQuote }> {
    const key = `${EXT_PREFIX}${stay.id}`;
    // no stay can tie its room up with endless unpaid tries (each holds the nights for 10 minutes)
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count: tries } = await db.from('audit_log').select('id', { count: 'exact', head: true })
        .eq('action', 'extension_started').eq('detail->>of', stay.id).gte('at', since);
    if ((tries || 0) >= MAX_TRIES_A_DAY) return { ok: false, status: 429, error: 'Too many payment tries for this stay today. Call or WhatsApp us and we will extend it for you.' };

    // an earlier try: ask Paystack about it BEFORE letting it go. Money already taken (a bank transfer,
    // another tab) must confirm that try, never be cancelled under the guest (review 18 Dec).
    const { data: old } = await db.from('bookings').select('id, status, paystack_reference, paystack_access_code').eq('client_request_id', key).maybeSingle();
    if (old) {
        if (LIVE.includes(old.status) || old.status === 'completed') return { ok: false, status: 409, error: 'This stay was just extended. Refresh the page to see your new check-out date.' };
        if (old.paystack_access_code && old.paystack_reference) {
            const state = await paystackState(old.paystack_reference);
            if (state === 'error') return { ok: false, status: 503, error: 'We could not check your earlier payment just now. Please try again in a minute.' };
            if (state === 'paid') {
                const { verifyPayment } = await import('@/lib/paystack');
                const { confirmPaidBooking, announcePayment } = await import('@/lib/booking/payment-confirmed');
                const v = await verifyPayment(old.paystack_reference);
                const r = await confirmPaidBooking(db as never, { reference: old.paystack_reference, amountKobo: v.data.amount, currency: v.data.currency, raw: v.data });
                await announcePayment(db as never, r);
                // paid is not always extended: money that came in after the room was taken (or after the try
                // was cancelled) is flagged for a refund, and that try is over. Say so, and free the guest to
                // try again; they used to be told "it went through" on every try, for ever (review 22 Dec).
                const { data: after } = await db.from('bookings').select('status').eq('id', old.id).maybeSingle();
                if (after && !LIVE.includes(after.status) && after.status !== 'completed') {
                    await db.from('bookings').update({ client_request_id: null }).eq('id', old.id);
                    return { ok: false, status: 409, error: 'Your earlier payment came in after those nights were no longer held, so it did not extend your stay. Our team has been told and will refund it. You can try again now, or message us on WhatsApp.' };
                }
                return { ok: false, status: 409, error: 'Your earlier payment for this extension went through. Refresh the page to see your new check-out date.' };
            }
            if (state === 'in_progress') return { ok: false, status: 409, error: 'Your earlier payment is still being processed. Wait a few minutes, then refresh this page.' };
        }
        if (old.status === 'pending') { await releaseClaim(db as never, old.id); }
        await db.from('bookings').update({ client_request_id: null, ...(old.status === 'pending' ? { status: 'cancelled', expires_at: null } : {}) }).eq('id', old.id);
    }

    const quote = await quoteExtension(db, stay, nights);
    if (!quote.sameRoom) return { ok: false, status: 409, error: 'Your room is not free for all of those nights.', quote };

    const dates = stayDates(quote.checkIn, quote.checkOut);
    const { generateReference } = await import('@/lib/paystack');
    const expiresAt = holdExpiry(Date.now(), WEBSITE_HOLD_MINUTES);
    const perNight = Math.round(quote.total / Math.max(nights, 1));
    const { data: booking, error } = await db.from('bookings').insert({
        room_id: stay.room_id, room_type_id: stay.room_type_id, property_id: stay.property_id,
        guest_name: stay.guest_name, guest_email: stay.guest_email, guest_phone: stay.guest_phone, user_id: stay.user_id,
        check_in: quote.checkIn, check_out: quote.checkOut, nights, price_per_night: perNight, total_amount: quote.total,
        status: 'pending', booking_mode: 'single', paystack_reference: generateReference(), expires_at: expiresAt.toISOString(),
        notes: `Extension: the guest of booking ${stay.paystack_reference} is staying on in the same room.`,
        booking_source: 'website', created_by: null, client_request_id: key, client_ip: opts.clientNet,
        link_amount: quote.total, standard_rate: perNight,
    }).select('id, paystack_reference, total_amount, expires_at').single();
    if (error || !booking) {
        // two taps at once: the other one made it
        if (error && /duplicate|unique/i.test(error.message)) return { ok: false, status: 409, error: 'You are already paying for this extension in another tab. Finish that one, or try again in a minute.' };
        throw new Error(`Could not start the extension: ${error?.message}`);
    }
    await db.from('booking_rooms').insert({ booking_id: booking.id, room_id: stay.room_id, price_per_night: perNight, is_locked: false });
    const conflicts = await claimDates(db as never, [stay.room_id], dates, 'held', booking.id);
    if (conflicts.length) {
        await cancelExtension(db, booking.id, 'Auto-cancelled: the room was taken for those nights');
        return { ok: false, status: 409, error: 'Sorry, your room was just booked for those nights. Pick fewer nights or another room.', quote: await quoteExtension(db, stay, nights) };
    }
    await audit(db as never, null, booking.id, 'extension_started', { of: stay.id, reference: stay.paystack_reference, nights, check_out: quote.checkOut, total: quote.total });
    return { ok: true, booking: { ...booking, total_amount: Number(booking.total_amount) }, quote };
}

// An extension that will not go ahead: its nights back, the key freed for the next try.
export async function cancelExtension(db: Db, bookingId: string, note: string) {
    await releaseClaim(db as never, bookingId);
    await db.from('bookings').update({ status: 'cancelled', expires_at: null, client_request_id: null, notes: note }).eq('id', bookingId);
}

// The extension is paid (called from the payment confirmation, after its nights are booked). If the
// guest is already on or past their first check-out day, the stay is handed over now; otherwise the
// automatic check-out does it on the day. Never throws: the payment is already safe either way.
export async function extensionPaid(db: Db, ext: { id: string; room_id: string; check_in: string; check_out: string; paystack_reference: string; client_request_id?: string | null }, now = new Date()): Promise<{ parentReference: string | null }> {
    try {
        const parentId = extensionOf(ext);
        if (!parentId) return { parentReference: null };
        const { data: first } = await db.from('bookings').select('id, status, room_id, check_out, paystack_reference, notes').eq('id', parentId).maybeSingle();
        if (!first) return { parentReference: null };
        const line = `Extended online to ${ext.check_out} (paid, booking ${ext.paystack_reference}).`;
        await db.from('bookings').update({ notes: [first.notes, line].filter(Boolean).join('\n') }).eq('id', first.id);
        if (first.room_id === ext.room_id && first.check_out === ext.check_in && first.check_out <= lagosToday()) await handOver(db, first, ext, now);
        return { parentReference: first.paystack_reference };
    } catch (e) {
        console.error('[extensionPaid]', (e as Error)?.message);
        return { parentReference: null };
    }
}

// The guest stays on: out of the first booking, into the extension. Only from a check-in that really
// happened (checked in, or checked out today by the automatic check-out).
async function handOver(db: Db, first: { id: string; status: string }, ext: { id: string }, now: Date) {
    if (first.status === 'checked_in') {
        const { data: moved } = await db.from('bookings').update({ status: 'completed', checked_out_at: now.toISOString() })
            .eq('id', first.id).eq('status', 'checked_in').select('id');
        if (!moved?.length) return false;
    } else if (first.status !== 'completed') return false;
    const { data: inside } = await db.from('bookings').update({ status: 'checked_in', checked_in_at: now.toISOString() })
        .eq('id', ext.id).in('status', ['confirmed', 'paid']).select('id');
    if (inside?.length) await audit(db as never, null, ext.id, 'extension_handover', { from: first.id });
    return !!inside?.length;
}

// For the automatic check-out: the paid extension that continues this stay, if there is one.
// Only one that carries on in the same room from that day: one that ended up in another room (the
// room went while the guest was paying) is a normal arrival, and staff move the guest.
export async function paidExtensionOf(db: Db, first: { id: string; room_id: string; check_out: string }): Promise<{ id: string; check_out: string } | null> {
    const { data } = await db.from('bookings').select('id, room_id, check_in, check_out').eq('client_request_id', `${EXT_PREFIX}${first.id}`).in('status', ['confirmed', 'paid']).maybeSingle();
    return data && data.room_id === first.room_id && data.check_in === first.check_out ? { id: data.id, check_out: data.check_out } : null;
}

export async function handOverToExtension(db: Db, first: { id: string; status: string }, ext: { id: string }, now = new Date()) {
    return handOver(db, first, ext, now);
}
