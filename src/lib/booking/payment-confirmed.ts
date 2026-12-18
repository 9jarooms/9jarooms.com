import { Resend } from 'resend';
import { roomMoney } from './paystack-fee';
import type { createAdminClient } from '@/lib/supabase/server';
import { reclaim, releaseClaim, roomsOfBooking, stayDates } from '@/lib/booking/hold';
import { findFreeUnits } from '@/lib/booking/room-types';
import { websiteRoomIds } from '@/lib/booking/website-rooms';
import { creditLink } from '@/lib/booking/booking-links';

// Everything that must happen when Paystack says a booking is paid.
// Called directly from the Paystack webhook and from /api/bookings/verify
// (the guest's redirect back), so confirmation + team email never depend
// on a background queue. Idempotent: the second caller finds the booking
// already paid and sends nothing.

type Db = ReturnType<typeof createAdminClient>;

const FROM = '9jaRooms <team@9jarooms.com>';
const SITE = process.env.NEXT_PUBLIC_APP_URL || 'https://www.9jarooms.com';

function fmtDate(d: string) {
    return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
function naira(n: number | string | null | undefined) {
    return '₦' + Math.round(Number(n || 0)).toLocaleString('en-NG');
}
function esc(s: unknown) {
    return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
}

// from Paystack's message: only what is needed to reconcile. Card, customer and IP details are not kept.
function trimPayload(raw: any) {
    if (!raw || typeof raw !== 'object') return null;
    const { reference, amount, currency, status, channel, paid_at, gateway_response } = raw;
    return { reference, amount, currency, status, channel, paid_at, gateway_response };
}

export class BookingNotFound extends Error {
    constructor(ref: string) { super(`Booking not found for ${ref}`); }
}

export interface PaidBookingResult {
    booking: any;
    alreadyPaid: boolean;
    // money arrived after the hold expired and the unit was gone: the
    // booking is cancelled, the payment logged, and someone must refund
    refundNeeded?: boolean;
}



// Mark the booking paid, log the transaction, turn held dates into booked
// and write the payment to the ledger. Safe to call more than once.
export async function confirmPaidBooking(supabase: Db, input: {
    reference: string;
    bookingId?: string | null;
    amountKobo?: number | null;
    currency?: string | null;
    raw?: unknown;
}): Promise<PaidBookingResult> {
    const select = '*, room:rooms(id, name, unit_code, room_type_id), room_type:room_types(name), property:properties(*, owner:owners(name, email))';
    // the payment reference is the key; a booking id from metadata is only trusted when it matches it
    // a database error is not "not found": throw, so Paystack retries
    const first = await supabase.from('bookings').select(select).eq('paystack_reference', input.reference).maybeSingle();
    if (first.error) throw new Error(`Booking lookup failed: ${first.error.message}`);
    const booking = first.data;   // a payment only ever belongs to the booking its reference was made for
    if (!booking) throw new BookingNotFound(input.reference);

    // each Paystack payment is processed once: a replay (webhook retry, the guest reopening the
    // confirm page later, even after a cancel and refund) changes nothing
    const { data: existingTx } = await supabase.from('transactions').select('id')
        .eq('paystack_reference', input.reference).eq('paystack_event', 'charge.success').maybeSingle();
    if (existingTx) return { booking, alreadyPaid: true };

    // what Paystack took from the guest, and the room money in it (the guest pays Paystack's fee on top
    // of the room price; only room money goes in the ledger, the balance and the commission)
    const paid = input.amountKobo != null ? input.amountKobo / 100 : Number(booking.total_amount);
    const { room: amount, fee } = roomMoney(paid, Number(booking.link_amount ?? booking.total_amount));
    const total = Number(booking.total_amount);

    // "Already paid" comes from the money in the ledger BEFORE this payment, never from the status
    // (audit 9 Dec, A2-01): a guest checked in with nothing paid who then pays the link is a first
    // payment, and must get their confirmation, not a "paid again, refund" note.
    const { data: prior, error: priorErr } = await supabase.from('booking_payments')
        .select('amount, paystack_reference, created_at').eq('booking_id', booking.id);
    if (priorErr) throw new Error(`Ledger read failed: ${priorErr.message}`);
    const same = (prior || []).find(r => r.paystack_reference === input.reference);
    // this very payment is being confirmed right now by the other caller (the guest's redirect and the
    // webhook arrive within a second): let that one finish and send the messages (audit B3-01). If
    // that caller died, the 5-minute job re-checks the booking with Paystack and finishes it.
    if (same && Date.now() - new Date(same.created_at).getTime() < 2 * 60 * 1000) return { booking, alreadyPaid: true };
    const paidBefore = (prior || []).filter(r => r.paystack_reference !== input.reference).reduce((t, r) => t + Number(r.amount), 0);
    const live = !['pending', 'expired', 'cancelled', 'no_show'].includes(booking.status);
    const done = live && total > 0 && paidBefore + 1 >= total;
    // the guest is already in the room (or has left): their nights are theirs, nothing to claim
    const inStay = ['checked_in', 'completed'].includes(booking.status);

    // Money that did not come through the link we made for this booking (audit A2-02): a staff lock,
    // viewing or maintenance block never gets a Paystack link, and a staff booking's link is for its
    // full price. Such a payment is recorded (the money is real) but never confirms anything: no
    // status change, no "booking confirmed" messages; the owner is told to look at it.
    // made by staff in the app. A website booking can carry a staff name too (their booking link sold it),
    // but it stays a website booking: only those record the guest's network.
    const byStaff = !!booking.created_by && !booking.client_ip;
    const linkAsked = Number(booking.link_amount ?? booking.total_amount);
    const notOurLink = !done && (
        (!booking.paystack_authorization_url && booking.link_amount == null) ||
        booking.booking_source === 'maintenance' ||
        (byStaff && amount + 1 < Math.min(linkAsked, Math.max(total - paidBefore, 1))));
    if (notOurLink) {
        const { error: ledgerErr } = await supabase.from('booking_payments').insert({
            booking_id: booking.id, amount: paid, method: 'Paystack', note: `Paid online · ref ${input.reference} · NOT from this booking's payment link`, paystack_reference: input.reference,
        });
        if (ledgerErr && !/duplicate|unique/i.test(ledgerErr.message)) throw new Error(`Ledger write failed: ${ledgerErr.message}`);
        const note = `PAYMENT DID NOT MATCH THE LINK (₦${Math.round(paid).toLocaleString('en-NG')}, ${input.reference}): ${!booking.paystack_authorization_url && booking.link_amount == null ? 'this booking never had a payment link' : booking.booking_source === 'maintenance' ? 'this is a maintenance block' : `the link asked ₦${Math.round(linkAsked).toLocaleString('en-NG')}`}. Nothing was confirmed: check who paid before doing anything.`;
        await supabase.from('bookings').update({ notes: [booking.notes, note].filter(Boolean).join('\n') }).eq('id', booking.id);
        const { error: txErr } = await supabase.from('transactions').insert({
            paystack_reference: input.reference, paystack_event: 'charge.success', amount: paid, currency: 'NGN', status: 'success', booking_id: booking.id, raw_payload: trimPayload(input.raw),
        });
        if (!txErr) {
            const { pushToAdmins } = await import('@/lib/push');
            await pushToAdmins(supabase, 'Odd online payment', `${booking.guest_name}: ₦${Math.round(paid).toLocaleString('en-NG')} (${input.reference}) did not come from this booking's link. Nothing was confirmed.`).catch(() => null);
        }
        return { booking, alreadyPaid: true };
    }

    // Whatever the status, the nights must be ours before calling it paid: a hold can run out while
    // the guest is on Paystack and the room can be taken.
    let refundNeeded = false;
    let movedTo: string | null = null;
    // the money does not earn the room when: it is the wrong currency, a website guest paid less than
    // their link asked for, the booking was cancelled, or the link is over a day past its time (old price).
    // Judged against the link, not today's total: if staff raised the total while the guest was on
    // Paystack, the guest still has the room and simply owes the difference.
    const asked = Number(booking.link_amount ?? booking.total_amount);
    // when the guest actually paid (a webhook can be retried a day later through no fault of theirs)
    const paidAtMs = Date.parse(String((input.raw as any)?.paid_at || '')) || Date.now();
    const lateBy = booking.expires_at ? paidAtMs - new Date(booking.expires_at).getTime() : 0;
    const refused = !done && (
        (!!input.currency && input.currency !== 'NGN') ||
        (!byStaff && ['pending', 'expired'].includes(booking.status) && amount + 1 < asked) ||
        ['cancelled', 'no_show'].includes(booking.status) ||
        (['pending', 'expired'].includes(booking.status) && lateBy > 24 * 60 * 60 * 1000));
    if (refused) {
        refundNeeded = true;
        await releaseClaim(supabase, booking.id);
    }
    if (!done && !refused && !inStay) {
        const roomIds = await roomsOfBooking(supabase, booking);
        const dates = stayDates(booking.check_in, booking.check_out);
        const conflicts = await reclaim(supabase, booking.id, roomIds, dates, 'booked');
        if (conflicts.length > 0) {
            // the room went, but an identical room of the same type may be free: give them that one
            // instead (they booked the type, not the unit) rather than a refund
            if (booking.room_type_id && roomIds.length === 1) {
                // a website guest is moved only to another website room (staff rooms are the sales team's)
                // and a staff booking never into one (those are sold only on the website)
                const web = await websiteRoomIds(supabase);
                const pool = (await findFreeUnits(supabase, booking.room_type_id, dates, byStaff ? null : web))
                    .filter(u => !byStaff || !web?.has(u.id));
                for (const u of pool) {
                    if ((await reclaim(supabase, booking.id, [u.id], dates, 'booked')).length === 0) { movedTo = u.id; break; }
                }
            }
            if (movedTo) {
                await supabase.from('bookings').update({ room_id: movedTo }).eq('id', booking.id);
                await supabase.from('booking_rooms').update({ room_id: movedTo }).eq('booking_id', booking.id);
                // emails and messages must name the room they actually have
                const { data: room } = await supabase.from('rooms').select('id, name, unit_code, room_type_id').eq('id', movedTo).single();
                booking.room = room; booking.room_id = movedTo;
            } else {
                refundNeeded = true;
                await releaseClaim(supabase, booking.id);   // no leftover nights blocking the room
            }
        }
    }

    // the money, in the ledger once (unique per Paystack reference)
    const { error: ledgerErr } = await supabase.from('booking_payments').insert({
        booking_id: booking.id, amount, method: 'Paystack', note: `Paid online · ref ${input.reference}${fee ? ` · the guest also paid the ₦${fee.toLocaleString('en-NG')} Paystack fee` : ''}`, paystack_reference: input.reference,
    });
    if (ledgerErr && !/duplicate|unique/i.test(ledgerErr.message)) throw new Error(`Ledger write failed: ${ledgerErr.message}`);
    const { data: rows } = await supabase.from('booking_payments').select('amount').eq('booking_id', booking.id);
    const paidSoFar = (rows || []).reduce((t, r) => t + Number(r.amount), 0);
    booking.paid_so_far = paidSoFar;   // what the emails print as paid (never the price)

    const notes: string[] = [];
    if (movedTo) notes.push(`PAID AFTER THE LOCK RAN OUT (${input.reference}): first room was taken, moved to another identical room. Tell the guest their room number.`);
    if (done) notes.push(`EXTRA ONLINE PAYMENT (${input.reference}) on a booking that was already fully paid.`);
    if (refused) notes.push(`PAYMENT NOT ACCEPTED (₦${Math.round(paid).toLocaleString('en-NG')}, ${input.reference}): the booking was ${booking.status === 'cancelled' ? 'cancelled' : ['expired', 'pending'].includes(booking.status) && lateBy > 24 * 60 * 60 * 1000 ? 'long expired' : 'not fully paid'}. Refund or rebook the guest.`);
    if (paidSoFar > total + 1) notes.push(`OVERPAID by ₦${Math.round(paidSoFar - total).toLocaleString('en-NG')} (${input.reference}): refund the difference.`);
    if (paidSoFar + 1 < total) notes.push(`PART-PAID online: ₦${Math.round(amount).toLocaleString('en-NG')} of ₦${Math.round(total).toLocaleString('en-NG')} (${input.reference}).`);

    if (done) {
        await supabase.from('bookings').update({ notes: [booking.notes, ...notes].filter(Boolean).join('\n') }).eq('id', booking.id);
    } else if (refundNeeded) {
        notes.unshift(`PAID AFTER HOLD EXPIRED (${input.reference}): unit no longer free, refund or move the guest.`);
        await supabase.from('bookings')
            .update({ status: 'cancelled', expires_at: null, notes: [booking.notes, ...notes].filter(Boolean).join('\n') })
            .eq('id', booking.id);
    } else if (inStay) {
        // checked in (or left) and now paid: record it, keep the status, send the confirmation
        if (notes.length) await supabase.from('bookings').update({ notes: [booking.notes, ...notes].filter(Boolean).join('\n') }).eq('id', booking.id);
    } else {
        const status = paidSoFar + 1 >= total || booking.status === 'paid' ? 'paid' : 'confirmed';
        const { error: upErr } = await supabase.from('bookings')
            .update({ status, expires_at: null, ...(notes.length ? { notes: [booking.notes, ...notes].filter(Boolean).join('\n') } : {}) })
            .eq('id', booking.id);
        if (upErr) throw new Error(`Failed to mark booking paid: ${upErr.message}`);
        booking.status = status;
        // the expiry job may have run in the same instant: make sure every night is still ours
        const again = await reclaim(supabase, booking.id, await roomsOfBooking(supabase, booking), stayDates(booking.check_in, booking.check_out), 'booked');
        if (again.length) {
            await releaseClaim(supabase, booking.id);
            await supabase.from('bookings').update({ status: 'cancelled', notes: [booking.notes, ...notes, `ROOM LOST WHILE CONFIRMING (${input.reference}): refund or move the guest.`].filter(Boolean).join('\n') }).eq('id', booking.id);
            await supabase.from('transactions').insert({ paystack_reference: input.reference, paystack_event: 'charge.success', amount: paid, currency: 'NGN', status: 'success', booking_id: booking.id, raw_payload: trimPayload(input.raw) });
            return { booking: { ...booking, status: 'cancelled' }, alreadyPaid: false, refundNeeded: true };
        }
    }

    // the staff member whose booking link this guest used: the booking is theirs from here (My earnings)
    if (!refundNeeded && !done) booking.created_by = await creditLink(supabase, booking) || booking.created_by;

    // logged last: if anything above failed, a retry processes the payment again. Unique per
    // reference: if two confirmations raced, only the one that logs it sends the messages.
    const { error: txErr } = await supabase.from('transactions').insert({
        paystack_reference: input.reference, paystack_event: 'charge.success', amount: paid, currency: 'NGN',
        status: 'success', booking_id: booking.id, raw_payload: trimPayload(input.raw),
    });
    if (txErr && /duplicate|unique/i.test(txErr.message)) return { booking, alreadyPaid: true };

    if (refundNeeded) return { booking: { ...booking, status: 'cancelled' }, alreadyPaid: false, refundNeeded: true };
    // an extra payment on a finished booking: no "new booking" emails, the note flags the refund
    return { booking, alreadyPaid: done };
}

function resendClient() {
    const key = process.env.RESEND_API_KEY;
    if (!key || key.startsWith('re_placeholder')) return null;
    return new Resend(key);
}

// Who gets told about a new paid booking: TEAM_NOTIFY_EMAILS (comma
// separated) plus the property's caretaker. Falls back to the owner email.
async function teamRecipients(supabase: Db, booking: any): Promise<string[]> {
    const set = new Set<string>();
    for (const e of (process.env.TEAM_NOTIFY_EMAILS || '').split(',')) {
        const t = e.trim();
        if (t) set.add(t);
    }
    if (booking.property?.caretaker_id) {
        const { data: caretaker } = await supabase
            .from('caretakers')
            .select('email')
            .eq('id', booking.property.caretaker_id)
            .maybeSingle();
        // caretaker logins use fake internal emails; only real ones get mail
        if (caretaker?.email && !caretaker.email.endsWith('@9jarooms.internal') && caretaker.email.includes('.')) {
            set.add(caretaker.email);
        }
    }
    if (set.size === 0 && booking.property?.owner?.email) set.add(booking.property.owner.email);
    return [...set];
}

// "A room has been booked" — everything the team needs to receive the guest.
export async function notifyTeamNewBooking(supabase: Db, booking: any): Promise<{ sent: boolean; to?: string[]; reason?: string }> {
    const resend = resendClient();
    if (!resend) return { sent: false, reason: 'RESEND_API_KEY not set' };
    const to = await teamRecipients(supabase, booking);
    if (to.length === 0) return { sent: false, reason: 'no recipients' };

    const p = booking.property || {};
    const unit = booking.room?.unit_code || booking.room?.name || '—';
    const roomType = booking.room_type?.name ? ` (${booking.room_type.name})` : '';
    const crmLink = `${SITE}/crm/reservations`;
    const row = (label: string, value: unknown) =>
        `<tr><td style="padding:8px 0;color:#6b7280;width:38%">${label}</td><td style="padding:8px 0;font-weight:600;color:#111827">${esc(value)}</td></tr>`;

    const { error } = await resend.emails.send({
        from: FROM,
        to,
        subject: `New booking · ${p.name} · Unit ${unit} · ${fmtDate(booking.check_in)}`,
        html: `
<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:600px;margin:0 auto;color:#111827">
  <h2 style="color:#008737;margin:0 0 4px">A room has just been booked and paid</h2>
  <p style="margin:0 0 20px;color:#6b7280">${esc(p.name)} · Unit ${esc(unit)}${esc(roomType)}</p>

  <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;padding:16px 20px;margin-bottom:16px">
    <table style="width:100%;border-collapse:collapse;font-size:15px">
      ${row('Guest', booking.guest_name)}
      ${row('Phone', booking.guest_phone || 'not given')}
      ${row('Email', booking.guest_email || 'not given')}
      ${row('Check-in', `${fmtDate(booking.check_in)}${p.check_in_time ? ' · ' + p.check_in_time : ''}`)}
      ${row('Check-out', `${fmtDate(booking.check_out)}${p.check_out_time ? ' · ' + p.check_out_time : ''}`)}
      ${row('Nights', booking.nights)}
      ${row('Paid', naira(booking.paid_so_far ?? booking.total_amount))}${Number(booking.paid_so_far ?? booking.total_amount) + 1 < Number(booking.total_amount) ? row('Still owed', naira(Number(booking.total_amount) - Number(booking.paid_so_far))) : ''}
    </table>
  </div>

  <div style="background:#f9fafb;border-radius:12px;padding:16px 20px;margin-bottom:16px">
    <table style="width:100%;border-collapse:collapse;font-size:15px">
      ${row('Property', p.name)}
      ${row('Address', [p.address, p.area, p.city].filter(Boolean).join(', '))}
      ${row('Unit', `${unit}${roomType}`)}
      ${row('Reference', booking.paystack_reference)}
    </table>
  </div>

  ${booking.guest_phone ? `<p style="margin:0 0 20px"><a href="https://wa.me/${String(booking.guest_phone).replace(/[^0-9]/g, '').replace(/^0/, '234')}" style="display:inline-block;background:#25D366;color:#fff;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:10px">WhatsApp the guest</a>&nbsp;&nbsp;<a href="tel:${esc(booking.guest_phone)}" style="display:inline-block;background:#111827;color:#fff;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:10px">Call</a></p>` : ''}

  <p style="font-size:13px;color:#6b7280">Open it in the CRM: <a href="${crmLink}" style="color:#008737">${crmLink}</a></p>
</div>`,
    });
    if (error) {
        console.error('[notifyTeamNewBooking] Resend error:', error);
        return { sent: false, to, reason: error.message };
    }
    return { sent: true, to };
}

// Guest-facing confirmation with address, check-in instructions and rules.
export async function notifyGuestBookingConfirmed(booking: any): Promise<{ sent: boolean; reason?: string }> {
    const resend = resendClient();
    if (!resend) return { sent: false, reason: 'RESEND_API_KEY not set' };
    const to = booking.guest_email;
    if (!to || to.endsWith('@9jarooms.com') || !to.includes('@')) return { sent: false, reason: 'no guest email' };

    const p = booking.property || {};
    const { error } = await resend.emails.send({
        from: FROM,
        to: [to],
        subject: 'Booking Confirmed - 9jaRooms',
        html: `
<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:600px;margin:0 auto;color:#374151">
  <div style="text-align:center;margin-bottom:30px"><img src="${SITE}/WHITE.jpg" alt="9jaRooms" style="height:60px;width:auto"/></div>
  <h1 style="color:#008737;text-align:center;margin-bottom:24px">Booking Confirmed!</h1>
  <p style="font-size:16px">Hi <strong>${esc(booking.guest_name)}</strong>,</p>
  <p style="font-size:16px">We are excited to host you at <strong>${esc(p.name)}</strong>.</p>
  <div style="background:#f3f4f6;padding:24px;border-radius:12px;margin:24px 0">
    <h3 style="margin-top:0;color:#111827">Booking Details</h3>
    <table style="width:100%;border-collapse:collapse">
      <tr><td style="padding:8px 0;color:#6b7280">Reference</td><td style="padding:8px 0;font-weight:bold;text-align:right">${esc(booking.paystack_reference)}</td></tr>
      <tr><td style="padding:8px 0;color:#6b7280">Amount Paid</td><td style="padding:8px 0;font-weight:bold;text-align:right">${naira(booking.paid_so_far ?? booking.total_amount)}</td></tr>
      <tr><td style="padding:8px 0;color:#6b7280">Check-in</td><td style="padding:8px 0;font-weight:bold;text-align:right">${fmtDate(booking.check_in)}${p.check_in_time ? ' (' + esc(p.check_in_time) + ')' : ''}</td></tr>
      <tr><td style="padding:8px 0;color:#6b7280">Check-out</td><td style="padding:8px 0;font-weight:bold;text-align:right">${fmtDate(booking.check_out)}${p.check_out_time ? ' (' + esc(p.check_out_time) + ')' : ''}</td></tr>
    </table>
  </div>
  <div style="margin-bottom:24px">
    <h3 style="color:#111827;border-bottom:1px solid #e5e7eb;padding-bottom:8px">📍 Location</h3>
    <p style="margin-top:8px;line-height:1.5;font-size:15px"><strong>${esc(p.name)}</strong><br/>${String(p.address || '').trim() ? esc(p.address) : 'We will send you the exact address on WhatsApp shortly.'}<br/>${esc([p.area, p.city, p.state].filter(Boolean).join(', '))}</p>
  </div>
  ${p.check_in_instructions ? `<div style="margin-bottom:24px"><h3 style="color:#111827;border-bottom:1px solid #e5e7eb;padding-bottom:8px">🔑 Check-in Instructions</h3><div style="background:#fff;border:1px solid #e5e7eb;padding:16px;border-radius:8px;font-size:14px;margin-top:8px;line-height:1.6;white-space:pre-line">${esc(p.check_in_instructions)}</div></div>` : ''}
  ${p.house_rules ? `<div style="margin-bottom:24px"><h3 style="color:#111827;border-bottom:1px solid #e5e7eb;padding-bottom:8px">🏠 House Rules</h3><div style="background:#fff;border:1px solid #e5e7eb;padding:16px;border-radius:8px;font-size:14px;margin-top:8px;line-height:1.6;white-space:pre-line">${esc(p.house_rules)}</div></div>` : ''}
  <div style="margin-bottom:24px;background:#0c1a0e;color:#fff;border-radius:12px;padding:16px 20px">
    <p style="margin:0;font-weight:700;font-size:15px">Our promise: not happy with your room?</p>
    <p style="margin:6px 0 0;font-size:14px;line-height:1.5;color:#d1fae5">Check the room when you arrive. If you are not happy, tell us within 1 hour of arriving and we will move you to another room or refund you in full.</p>
  </div>
  <p style="font-size:13px;color:#6b7280;margin:0 0 8px">Your booking terms: <a href="${SITE}/terms" style="color:#008737">${SITE.replace(/^https?:\/\//, '')}/terms</a></p>
  <div style="margin-top:32px;padding-top:24px;border-top:1px solid #e5e7eb;font-size:14px;color:#4b5563">
    <p style="margin:0;font-weight:600;color:#111827;font-size:16px">9jaRooms Host</p>
    <p style="margin:0">Need help? Reply to this email.</p>
  </div>
  <div style="text-align:center;margin-top:32px;font-size:12px;color:#9ca3af"><p>&copy; ${new Date().getFullYear()} 9jaRooms. All rights reserved.</p></div>
</div>`,
    });
    if (error) {
        console.error('[notifyGuestBookingConfirmed] Resend error:', error);
        return { sent: false, reason: error.message };
    }
    return { sent: true };
}

// Money taken and no room for it: whoever can act must hear at once, not only a WhatsApp that Meta
// may drop (audit 9 Dec, B3-02). Never throws.
export async function alertRefundNeeded(supabase: Db, booking: any) {
    const { notifyCaretakersRefundNeeded } = await import('@/lib/booking/notify-caretakers');
    const { pushToAdmins } = await import('@/lib/push');
    const paid = naira(booking.paid_so_far ?? booking.total_amount);
    const who = `${booking.guest_name || 'A guest'}${booking.guest_phone ? ` (${booking.guest_phone})` : ''}`;
    await Promise.all([
        notifyCaretakersRefundNeeded(supabase, booking.id).catch(() => null),
        pushToAdmins(supabase, 'Paid, but no room', `${who} paid ${paid} online (${booking.paystack_reference}) but the room was gone. Call them today: another room or a full refund.`).catch(() => null),
        (async () => {
            const resend = resendClient();
            const to = resend ? await teamRecipients(supabase, booking) : [];
            if (!resend || !to.length) return;
            await resend.emails.send({
                from: FROM, to, subject: `PAID, NO ROOM · ${booking.guest_name} · ${booking.paystack_reference}`,
                html: `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:600px;margin:0 auto;color:#111827">
  <h2 style="color:#b91c1c;margin:0 0 8px">A guest paid, but the room was no longer free</h2>
  <p style="margin:0 0 12px">${esc(who)} paid ${esc(paid)} online for ${fmtDate(booking.check_in)} to ${fmtDate(booking.check_out)}. The booking was cancelled because the room had gone.</p>
  <p style="margin:0 0 12px"><b>Call them today</b>: offer another room, or refund in full. Reference ${esc(booking.paystack_reference)}.</p>
  ${booking.guest_phone ? `<p><a href="https://wa.me/${String(booking.guest_phone).replace(/[^0-9]/g, '').replace(/^0/, '234')}" style="display:inline-block;background:#25D366;color:#fff;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:10px">WhatsApp the guest</a></p>` : ''}
</div>`,
            });
        })().catch(e => console.error('[alertRefundNeeded] email', e?.message)),
    ]);
}

// The guest email did not go (no email, a typo, a bounce): staff must send the address on WhatsApp
// (audit B3-03). Never throws.
export async function alertGuestEmailNotSent(supabase: Db, booking: any, result: { sent: boolean; reason?: string }) {
    if (result.sent) return;
    try {
        const { pushToStaff } = await import('@/lib/push');
        await pushToStaff(supabase, {
            title: 'Send the address on WhatsApp',
            body: `${booking.guest_name}${booking.guest_phone ? ` (${booking.guest_phone})` : ''} paid online, but the confirmation email did not go (${result.reason || 'unknown'}). Send them the address now.`,
            tag: `address-${booking.id}`, url: '/dashboard',
        });
    } catch (e: any) {
        console.error('[alertGuestEmailNotSent]', e?.message);
    }
}

// Tell everyone what a Paystack confirmation means: refund alert, or the paid booking messages.
// Never throws (a failed message must not undo or block a processed payment).
export async function announcePayment(supabase: Db, r: PaidBookingResult) {
    const { notifyCaretakersPaid } = await import('@/lib/booking/notify-caretakers');
    try {
        if (r.refundNeeded) { await alertRefundNeeded(supabase, r.booking); return; }
        if (r.alreadyPaid) return;
        const { pushBooking } = await import('@/lib/push');
        const [, , guest] = await Promise.all([
            pushBooking(supabase, r.booking.id),
            notifyTeamNewBooking(supabase, r.booking).catch(() => null),
            notifyGuestBookingConfirmed(r.booking).catch(e => ({ sent: false, reason: e?.message } as { sent: boolean; reason?: string })),
            notifyCaretakersPaid(supabase, r.booking.id).catch(() => null),
        ]);
        if (guest) await alertGuestEmailNotSent(supabase, r.booking, guest);
    } catch (e: any) {
        console.error('[announcePayment]', e?.message);
    }
}
