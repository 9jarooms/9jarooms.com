import type { SupabaseClient } from '@supabase/supabase-js';
import { claimDates, releaseClaim, stayDates, lagosToday, roomsOfBooking } from '@/lib/booking/hold';
import { priceRoomTypeStay } from '@/lib/booking/room-types';
import { websiteRoomIds, siteUrl } from '@/lib/booking/website-rooms';
import { applyDiscount } from '@/lib/booking/quote';
import { addDays } from '@/lib/booking/limits';
import { audit, checkTransferReference } from '@/lib/booking/crm-ops';
import { EXT_PREFIX, handOverToExtension } from '@/lib/booking/extend';
import { pushToStaff, pushToAdmins } from '@/lib/push';
import { displayName } from '@/lib/staff-names';

// RENEW BY TRANSFER (owner, 23 Dec 2026): "a guest renews the same way they came in".
// A website room is sold only on the website, and a guest who booked there extends online. But a guest
// who came through WhatsApp or walked in, and is ALREADY inside a website room, pays the team by
// transfer when they stay on. Staff could not log that (only an admin could), so the room looked free
// on the website and could be sold over the guest's head.
//
// So staff may now renew such a guest, and only such a guest:
//  - the same guest, in the same room, who is checked in (or was checked out in the last few days and
//    nobody else has been booked into the room since)
//  - only for nights nobody has taken: it goes through the same calendar claim as every booking
//  - the money is recorded with it, in full, with the transfer reference
//  - every renewal is told to the admins, the reps and the building's caretaker at once
//  - no commission on it (the same rule as an online extension): the line is marked "not counted"
//
// Like an online extension it is a booking of its own, marked "ext:<first booking id>", so the
// automatic check-out hands the guest over to it on the day with no staff tap, and the extend page
// follows it to the newest check-out date.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const RENEW_BACK_DAYS = 7;       // a guest checked out up to a week ago can still be renewed
export const MAX_RENEW_NIGHTS = 60;     // one renewal adds up to two months
export const RENEW_METHODS = ['Cash', 'Bank Transfer', 'Transfer', 'POS', 'Moniepoint', 'Other'];
const OPEN = ['confirmed', 'paid', 'checked_in', 'completed'];

type Fail = { ok: false; status: number; error: string; warning?: string };
const no = (error: string, status = 409, warning?: string): Fail => ({ ok: false, status, error, ...(warning ? { warning } : {}) });
const naira = (n: unknown) => `₦${Math.round(Number(n || 0)).toLocaleString('en-NG')}`;

// A guest who booked and paid on the website (their own checkout, a staff link, or an online extension).
export const bookedOnline = (b: { client_ip?: string | null; booking_source?: string | null; created_by?: string | null }) =>
    !!b.client_ip || ((b.booking_source || 'website') === 'website' && !b.created_by);

export interface RenewPlan {
    ok: true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    prev: any;              // the stay being renewed
    checkIn: string;        // where the extra nights start
    perNight: number;       // the room's listed nightly price, for the form
}

// May this stay be renewed by hand, and from which date? Every "no" says what to do instead.
export async function renewalPlan(db: Db, bookingId: string, today = lagosToday()): Promise<RenewPlan | Fail> {
    const { data: prev } = await db.from('bookings')
        .select('*, room:rooms(unit_code, name), property:properties(id, name, discount_rules)')
        .eq('id', bookingId).maybeSingle();
    if (!prev) return no('Booking not found', 404);
    const web = await websiteRoomIds(db);
    if (!web?.has(prev.room_id)) return no('This is not a website room: use "Extend stay or change unit" on the booking.');
    if (prev.booking_source === 'maintenance') return no('This is a room block, not a guest.');
    if (prev.booking_mode === 'whole' || prev.booking_mode === 'two_bed' || (await roomsOfBooking(db as never, prev)).length > 1) {
        return no('This is a whole-flat booking. Ask an admin to renew it.');
    }
    if (bookedOnline(prev)) {
        return no(`This guest booked online, so they extend and pay online too. Send them this link (they enter their phone number): ${siteUrl()}/extend?ref=${encodeURIComponent(prev.paystack_reference || '')}`);
    }
    let checkIn: string;
    if (prev.status === 'checked_in') {
        checkIn = prev.check_out;
    } else if (prev.status === 'completed') {
        if (prev.check_out < addDays(today, -RENEW_BACK_DAYS)) return no('This guest checked out more than a week ago. Ask an admin to book them in.');
        // the stay carries on from its check-out when that was in the last two days; older than that
        // (or a guest who had left early) starts today, and an admin sorts out the nights in between
        checkIn = prev.check_out <= today && prev.check_out >= addDays(today, -2) ? prev.check_out : today;
    } else {
        return no('Renew is for a guest who is already in the room. Check them in first.');
    }

    // nobody else may have been given the room since (a paid extension of this very stay included).
    // "Since" counts from the day this stay began, not from its check-out date: a guest who left early
    // keeps a check-out date in the future, and the next guest's stay starts before it.
    const [{ data: direct, error: e1 }, { data: via, error: e2 }] = await Promise.all([
        db.from('bookings').select('id, guest_name, check_in, check_out, client_request_id, booking_source')
            .eq('room_id', prev.room_id).in('status', OPEN).gt('check_in', prev.check_in).lte('check_in', today),
        db.from('booking_rooms').select('booking:bookings!inner(id, guest_name, check_in, check_out, client_request_id, booking_source, status)')
            .eq('room_id', prev.room_id).in('booking.status', OPEN).gt('booking.check_in', prev.check_in).lte('booking.check_in', today),
    ]);
    // a read that failed must never look like "nobody else"
    if (e1 || e2) return no('Could not read the room\'s bookings. Try again.', 503);
    type Later = { id: string; guest_name: string; check_out: string; client_request_id: string | null; booking_source: string | null };
    const later = [...((direct || []) as Later[]), ...((via || []) as unknown as { booking: Later }[]).map(r => r.booking)]
        .filter(b => b && b.id !== prev.id && b.booking_source !== 'maintenance');
    const mine = later.find(b => b.client_request_id === `${EXT_PREFIX}${prev.id}`);
    if (mine) return no(`This stay was already renewed to ${mine.check_out}. Open that booking to renew again.`);
    if (later.length) return no(`${later[0].guest_name} has been booked into this room since. Ask an admin.`);

    return { ok: true, prev, checkIn, perNight: Number(prev.standard_rate || prev.price_per_night || 0) };
}

// The listed price of the extra nights: what a new booking of that room would pay (special dates,
// then the long-stay discount on the extra nights).
export async function renewalPrice(db: Db, plan: RenewPlan, nights: number): Promise<{ checkIn: string; checkOut: string; nights: number; standard: number }> {
    const checkOut = addDays(plan.checkIn, nights);
    const dates = stayDates(plan.checkIn, checkOut);
    let standard = Math.round(plan.perNight * nights);
    if (plan.prev.room_type_id) {
        const { data: type } = await db.from('room_types').select('id, price_per_night').eq('id', plan.prev.room_type_id).maybeSingle();
        if (type) standard = applyDiscount((await priceRoomTypeStay(db as never, type, dates)).total, nights, plan.prev.property?.discount_rules, plan.prev.room_type_id);
    }
    return { checkIn: plan.checkIn, checkOut, nights, standard: Math.round(standard) };
}

export interface RenewInput {
    nights: number;
    totalAmount?: number | null;      // the price agreed with the guest, when it is not the listed one
    payment: { amount: number; method: string; reference?: string | null };
    force?: boolean;                  // the transfer reference looks like one already recorded, and it is not
}

export async function renewByTransfer(db: Db, bookingId: string, input: RenewInput, actorId: string, opts: { today?: string; now?: Date } = {}): Promise<
    { ok: true; bookingId: string; checkIn: string; checkOut: string; nights: number; total: number; checkedIn: boolean } | Fail> {
    const today = opts.today || lagosToday();
    const plan = await renewalPlan(db, bookingId, today);
    if (!plan.ok) return plan;
    const { prev } = plan;
    const nights = Math.round(Number(input.nights));
    if (!Number.isFinite(nights) || nights < 1) return no('Pick at least 1 more night.', 400);
    if (nights > MAX_RENEW_NIGHTS) return no(`One renewal adds up to ${MAX_RENEW_NIGHTS} nights. Ask an admin for a longer stay.`, 400);

    const price = await renewalPrice(db, plan, nights);
    const total = input.totalAmount != null ? Math.round(Number(input.totalAmount)) : price.standard;
    if (!Number.isFinite(total) || total <= 0) return no('Type the total the guest paid for the extra nights.', 400);

    // the money comes with it, in full: a website room is never held on a promise
    const amount = Number(input.payment?.amount), method = String(input.payment?.method || '');
    if (!RENEW_METHODS.includes(method)) return no('Pick how it was paid', 400);
    if (!Number.isFinite(amount) || Math.abs(amount - total) > 1) {
        return no(`A renewal in a website room is recorded paid in full. The total for ${nights} night${nights === 1 ? '' : 's'} is ${naira(total)}: enter that as the amount received, or pick "Agreed total" if the guest paid a different price.`, 400);
    }
    const ref = await checkTransferReference(db as never, method, input.payment.reference, amount, undefined, !!input.force);
    if (ref.error) return no(ref.error, ref.status || 400, ref.warning);

    // an earlier extension try on this stay (the guest's own online one, or a colleague a moment ago)
    const key = `${EXT_PREFIX}${prev.id}`;
    const { data: old } = await db.from('bookings').select('id, status, check_out, expires_at, paystack_access_code').eq('client_request_id', key).maybeSingle();
    if (old) {
        if (OPEN.includes(old.status)) return no(`This stay was already renewed to ${old.check_out}. Open that booking to renew again.`);
        if (old.status === 'pending' && old.paystack_access_code && (!old.expires_at || new Date(old.expires_at).getTime() > Date.now())) {
            return no('The guest has an online payment open for this extension right now. Wait 10 minutes and try again.');
        }
        if (old.status === 'pending') await releaseClaim(db as never, old.id);
        await db.from('bookings').update({ client_request_id: null, ...(old.status === 'pending' ? { status: 'cancelled', expires_at: null } : {}) }).eq('id', old.id);
    }

    const { generateReference } = await import('@/lib/paystack');
    const perNight = Math.round(total / nights);
    const { data: booking, error } = await db.from('bookings').insert({
        room_id: prev.room_id, room_type_id: prev.room_type_id ?? null, property_id: prev.property_id,
        guest_name: prev.guest_name, guest_email: prev.guest_email ?? null, guest_phone: prev.guest_phone ?? null, user_id: null,
        check_in: price.checkIn, check_out: price.checkOut, nights, price_per_night: perNight, total_amount: total,
        status: 'confirmed', booking_mode: 'single', paystack_reference: generateReference(), expires_at: null,
        notes: `Renewal by transfer: the guest of booking ${prev.paystack_reference || prev.id} is staying on in the same room.`,
        booking_source: prev.booking_source || 'whatsapp', created_by: actorId, client_request_id: key, client_ip: null,
        link_amount: null, standard_rate: Math.round(price.standard / nights),
        // no commission on a renewal in a website room (owner): it shows as "Not counted"
        commission_status: 'rejected',
    }).select('id, paystack_reference').single();
    if (error || !booking) {
        if (error && /duplicate|unique/i.test(error.message)) return no('Someone else is renewing this stay right now. Close this and open the booking again.');
        return no(`Could not save the renewal: ${error?.message || 'try again'}`, 500);
    }
    const undo = async (note: string) => {
        await releaseClaim(db as never, booking.id);
        await db.from('bookings').update({ status: 'cancelled', client_request_id: null, notes: note }).eq('id', booking.id);
    };
    await db.from('booking_rooms').insert({ booking_id: booking.id, room_id: prev.room_id, price_per_night: perNight, is_locked: false });
    const conflicts = await claimDates(db as never, [prev.room_id], stayDates(price.checkIn, price.checkOut), 'booked', booking.id);
    if (conflicts.length) {
        await undo('Auto-cancelled: the room was not free for those nights');
        const c = conflicts.sort((a, b) => a.date.localeCompare(b.date))[0];
        return no(c.booking_id
            ? `Not free on ${c.date}: another guest has already booked that night. Renew up to that date, and the guest will need another room after it.`
            : `Not free on ${c.date}: the room is blocked on that night. Clear the block on the room first, then renew.`);
    }
    const { error: payErr } = await db.from('booking_payments').insert({
        booking_id: booking.id, amount, method, note: 'Renewal', recorded_by: actorId, reference: ref.reference || null,
    });
    if (payErr) {
        // the money could not be recorded: undo the renewal rather than leave it without its payment
        await undo('Auto-cancelled: the payment could not be recorded');
        return no(/reference/i.test(payErr.message) ? 'That transfer reference was just recorded on another booking.' : 'Could not record the payment. Nothing was renewed; try again.');
    }

    await audit(db as never, actorId, booking.id, 'renewed_by_transfer', {
        of: prev.id, reference: prev.paystack_reference, nights, check_in: price.checkIn, check_out: price.checkOut, total, standard: price.standard, method,
    });
    if (total !== price.standard) await audit(db as never, actorId, booking.id, 'agreed_price', { standard: price.standard, agreed: total });
    const line = `Renewed by transfer to ${price.checkOut} (booking ${booking.paystack_reference}).`;
    await db.from('bookings').update({ notes: [prev.notes, line].filter(Boolean).join('\n') }).eq('id', prev.id);

    // the guest is in the room: once the first stay's nights are over, they are simply in the new one.
    // A renewal made ahead of the check-out date is handed over by the automatic check-out on the day.
    let checkedIn = false;
    if (price.checkIn <= today) checkedIn = await handOverToExtension(db, { id: prev.id, status: prev.status }, { id: booking.id }, opts.now || new Date());

    try {
        const { data: u } = await db.auth.admin.getUserById(actorId);
        const who = u?.user ? displayName(u.user) : 'Staff';
        const where = `${prev.room?.unit_code || prev.room?.name || 'a room'}${prev.property?.name ? `, ${prev.property.name}` : ''}`;
        await pushToStaff(db as never, prev.property_id, {
            title: 'Website room renewed by transfer',
            body: `${who}: ${prev.guest_name} · ${where} · ${nights} more night${nights === 1 ? '' : 's'}, now to ${price.checkOut} · ${naira(total)} ${method}`,
            url: '/dashboard?tab=bookings', tag: `renew-${booking.id}`, exceptUserId: actorId,
        });
        // far from the listed price, in either direction: the owner sees it straight away
        if (price.standard > 0 && (total < price.standard * 0.7 || total > price.standard * 1.5)) {
            await pushToAdmins(db as never, 'Unusual price on a renewal', `${prev.guest_name}: agreed ${naira(total)}, listed ${naira(price.standard)}`, actorId);
        }
    } catch (e) {
        console.error('[renew] alert failed:', (e as Error)?.message);
    }
    return { ok: true, bookingId: booking.id, checkIn: price.checkIn, checkOut: price.checkOut, nights, total, checkedIn };
}
