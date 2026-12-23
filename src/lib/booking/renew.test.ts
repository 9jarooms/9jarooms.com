/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeDb } from './fake-db';

// Renewing a guest who is already inside a website room and paid the team by transfer (owner, 23 Dec
// 2026), on a calendar that behaves like the live one (one row per room and night).
let db: any;
vi.mock('@/lib/supabase/server', () => ({
    createAdminClient: () => db,
    createSessionClient: async () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }),
}));
let refs = 0;
vi.mock('@/lib/paystack', () => ({
    generateReference: () => `9JR-REN-${++refs}`,
    initializePayment: async (x: any) => ({ data: { access_code: 'a', authorization_url: `https://pay/${x.reference}` } }),
    verifyPayment: async () => { throw new Error('Transaction reference not found'); },
}));
const pushToStaff = vi.fn(async (...a: any[]) => (void a, null)), pushToAdmins = vi.fn(async (...a: any[]) => (void a, null));
vi.mock('@/lib/push', () => ({ pushToAdmins: (...a: any[]) => pushToAdmins(...a), pushToStaff: (...a: any[]) => pushToStaff(...a), pushBooking: vi.fn(async () => null), pushToUser: vi.fn(async () => null), pushPayment: vi.fn(async () => null) }));
vi.mock('@/lib/booking/notify-caretakers', () => ({ notifyCaretakersHold: async () => null, notifyCaretakersPaid: async () => null, notifyCaretakersRefundNeeded: async () => null }));

import { renewByTransfer, renewalPlan, renewalPrice, bookedOnline, MAX_RENEW_NIGHTS } from './renew';
import { autoCheckoutWebsiteRooms } from './auto-checkout';
import { updateBooking } from './crm-ops';
import { findStay } from './extend';
import { lagosToday } from './hold';
import { addDays } from './limits';

const P = '11111111-1111-4111-8111-111111111111', T = '22222222-2222-4222-8222-222222222222';
const R = (n: number) => `33333333-3333-4333-8333-33333333333${n}`;
const today = lagosToday();
const OUT = addDays(today, 2);
const OLIVE = 'olive-id';

// Ada came through WhatsApp, Musa booked her by hand, and she is in website room ST 1A until OUT
const ada = (over: Record<string, any> = {}) => ({
    id: 'first', paystack_reference: '9JR-FIRST-1', room_id: R(1), room_type_id: T, property_id: P, guest_name: 'Ada Obi', guest_email: null, guest_phone: '08031234567',
    check_in: addDays(today, -1), check_out: OUT, nights: 3, status: 'checked_in', booking_mode: 'single', total_amount: 105000, price_per_night: 35000, standard_rate: 35000,
    created_by: 'musa', client_request_id: null, client_ip: null, booking_source: 'whatsapp', notes: 'Manual Booking (Caretaker/Agent)', ...over,
});
function seed(first = ada(), over: Record<string, any[]> = {}) {
    return fakeDb({
        properties: [{ id: P, name: 'Area 3', area: 'Garki', address: '1 Test Street', is_active: true, is_deleted: false, discount_rules: null, minimum_stay: null, check_out_time: '11:00 AM' }],
        room_types: [{ id: T, property_id: P, name: 'Studio', price_per_night: 35000, is_active: true }],
        rooms: [
            { id: R(1), unit_code: 'ST 1A', name: 'r', property_id: P, room_type_id: T, is_active: true },
            { id: R(2), unit_code: 'ST 4A', name: 'r', property_id: P, room_type_id: T, is_active: true },   // not a website room
        ],
        site_settings: [{ key: 'website_rooms', value: { roomIds: [R(1)] } }, { key: 'online_booking', value: { enabled: true } }],
        bookings: [first], booking_rooms: [{ booking_id: first.id, room_id: first.room_id }],
        availability: first.status === 'checked_in' ? nightsOf(first).map(date => ({ room_id: first.room_id, date, status: 'booked', booking_id: first.id })) : [],
        booking_payments: [], transactions: [], audit_log: [], price_overrides: [],
        ...over,
    });
}
const nightsOf = (b: { check_in: string; check_out: string }) => { const out: string[] = []; for (let d = b.check_in; d < b.check_out; d = addDays(d, 1)) out.push(d); return out; };
const paid = (amount: number, reference = 'SESS1234567890', method = 'Bank Transfer') => ({ amount, method, reference });
const renewal = () => db.tables.bookings.find((b: any) => b.client_request_id === 'ext:first');
const cells = (id: string) => db.tables.availability.filter((c: any) => c.booking_id === id);

beforeEach(() => { db = seed(); pushToStaff.mockClear(); pushToAdmins.mockClear(); });

describe('renew a guest already in a website room (paid by transfer)', () => {
    it('books the extra nights as their own booking, paid in full, with no commission, and tells the team', async () => {
        const r = await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE);
        expect(r).toMatchObject({ ok: true, checkIn: OUT, checkOut: addDays(OUT, 2), nights: 2, total: 70000, checkedIn: false });
        const e = renewal();
        expect(e).toMatchObject({
            status: 'confirmed', room_id: R(1), check_in: OUT, check_out: addDays(OUT, 2), total_amount: 70000, guest_name: 'Ada Obi', guest_phone: '08031234567',
            created_by: OLIVE, client_ip: null, booking_source: 'whatsapp', commission_status: 'rejected',
        });
        expect(cells(e.id).map((c: any) => [c.date, c.status])).toEqual([[OUT, 'booked'], [addDays(OUT, 1), 'booked']]);
        expect(db.tables.booking_payments).toMatchObject([{ booking_id: e.id, amount: 70000, method: 'Bank Transfer', reference: 'SESS1234567890', recorded_by: OLIVE }]);
        // the first stay is untouched until its own check-out day, and carries a note
        const first = db.tables.bookings.find((b: any) => b.id === 'first');
        expect(first).toMatchObject({ status: 'checked_in', check_out: OUT, total_amount: 105000 });
        expect(first.notes).toContain(`Renewed by transfer to ${addDays(OUT, 2)}`);
        expect(db.tables.audit_log.find((a: any) => a.action === 'renewed_by_transfer')).toMatchObject({ actor: OLIVE, booking_id: e.id });
        expect(pushToStaff).toHaveBeenCalledTimes(1);
        expect(pushToStaff.mock.calls[0][2]).toMatchObject({ title: 'Website room renewed by transfer', exceptUserId: OLIVE });
    });

    it('on the check-out day the guest is simply moved into the renewal: no staff tap, room never free', async () => {
        db = seed(ada({ check_in: addDays(today, -2), check_out: today, nights: 2, total_amount: 70000 }));
        const r = await renewByTransfer(db, 'first', { nights: 3, payment: paid(105000) }, OLIVE);
        expect(r).toMatchObject({ ok: true, checkIn: today, checkOut: addDays(today, 3), checkedIn: true });
        expect(db.tables.bookings.find((b: any) => b.id === 'first').status).toBe('completed');
        expect(renewal().status).toBe('checked_in');
        expect(cells(renewal().id).map((c: any) => c.date)).toEqual([today, addDays(today, 1), addDays(today, 2)]);
    });

    it('a renewal made ahead is handed over by the automatic check-out on the day', async () => {
        db = seed(ada({ check_in: addDays(today, -2), check_out: today, nights: 2 }));
        // made yesterday, for a stay that ends today: nothing to hand over yet on that day
        const r = await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE, { today: addDays(today, -1) });
        expect(r).toMatchObject({ ok: true, checkedIn: false });
        expect(renewal().status).toBe('confirmed');
        await autoCheckoutWebsiteRooms(db, new Date(`${today}T12:00:00Z`));
        expect(db.tables.bookings.find((b: any) => b.id === 'first').status).toBe('completed');
        expect(renewal().status).toBe('checked_in');
    });

    it('a guest who booked online is sent to the extend page instead', async () => {
        db = seed(ada({ client_ip: '10.0.0.1', booking_source: 'website', created_by: null }));
        const r = await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE);
        expect(r).toMatchObject({ ok: false, status: 409 });
        expect((r as any).error).toContain('/extend?ref=9JR-FIRST-1');
        expect(renewal()).toBeUndefined();
        // a staff booking link is still an online booking
        expect(bookedOnline({ client_ip: '10.0.0.1', booking_source: 'website', created_by: 'musa' })).toBe(true);
        expect(bookedOnline({ client_ip: null, booking_source: 'walk_in', created_by: 'musa' })).toBe(false);
    });

    it('only for a website room, a single room, and a guest who is in it', async () => {
        db = seed(ada({ room_id: R(2) }));
        expect(await renewalPlan(db, 'first')).toMatchObject({ ok: false, error: expect.stringContaining('not a website room') });
        db = seed(ada({ status: 'confirmed' }));
        expect(await renewalPlan(db, 'first')).toMatchObject({ ok: false, error: expect.stringContaining('already in the room') });
        db = seed(ada({ booking_mode: 'whole' }));
        expect(await renewalPlan(db, 'first')).toMatchObject({ ok: false, error: expect.stringContaining('whole-flat') });
        db = seed(ada({ booking_source: 'maintenance' }));
        expect((await renewalPlan(db, 'first')).ok).toBe(false);
        expect((await renewalPlan(db, 'nope')).ok).toBe(false);
    });

    it('the money comes with it: full amount, a real transfer reference, and one transfer only once', async () => {
        const half = await renewByTransfer(db, 'first', { nights: 2, payment: paid(35000) }, OLIVE);
        expect(half).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('₦70,000') });
        const noRef = await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000, '') }, OLIVE);
        expect(noRef).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('transfer reference') });
        const noMethod = await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000, 'X', '') }, OLIVE);
        expect(noMethod).toMatchObject({ ok: false, status: 400 });
        expect(db.tables.bookings.length).toBe(1);
        expect(db.tables.availability.length).toBe(3);
        // a transfer already recorded on another booking cannot pay for this one
        db.tables.booking_payments.push({ id: 'p0', booking_id: 'first', amount: 105000, method: 'Bank Transfer', reference: 'SESS1234567890' });
        const reused = await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000, 'sess-1234567890') }, OLIVE);
        expect(reused).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('already recorded') });
        expect(renewal()).toBeUndefined();
        // cash needs no reference
        expect(await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000, '', 'Cash') }, OLIVE)).toMatchObject({ ok: true });
    });

    it('an agreed price is recorded as agreed, and a price far from the listed one is told to the admins', async () => {
        const r = await renewByTransfer(db, 'first', { nights: 2, totalAmount: 40000, payment: paid(40000) }, OLIVE);
        expect(r).toMatchObject({ ok: true, total: 40000 });
        expect(renewal()).toMatchObject({ total_amount: 40000, price_per_night: 20000, standard_rate: 35000 });
        expect(db.tables.audit_log.find((a: any) => a.action === 'agreed_price').detail).toEqual({ standard: 70000, agreed: 40000 });
        expect(pushToAdmins).toHaveBeenCalledTimes(1);
    });

    it('never over a night a website guest already booked, and nothing is left behind', async () => {
        db.tables.bookings.push({ id: 'web', room_id: R(1), property_id: P, guest_name: 'Web Guest', status: 'paid', check_in: addDays(OUT, 1), check_out: addDays(OUT, 2), client_ip: '10.0.0.9', booking_source: 'website' });
        db.tables.availability.push({ room_id: R(1), date: addDays(OUT, 1), status: 'booked', booking_id: 'web' });
        const r = await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE);
        expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringContaining(`Not free on ${addDays(OUT, 1)}`) });
        expect((r as any).error).toContain('another guest');
        expect(db.tables.bookings.filter((b: any) => !['first', 'web'].includes(b.id)).map((b: any) => [b.status, b.client_request_id])).toEqual([['cancelled', null]]);
        expect(db.tables.availability.filter((c: any) => !['first', 'web'].includes(c.booking_id))).toEqual([]);
        expect(db.tables.booking_payments).toEqual([]);
        expect(pushToStaff).not.toHaveBeenCalled();
        // the one free night before it can still be renewed
        expect(await renewByTransfer(db, 'first', { nights: 1, payment: paid(35000) }, OLIVE)).toMatchObject({ ok: true, checkOut: addDays(OUT, 1) });
    });

    it('a blocked night says to clear the block first', async () => {
        db.tables.availability.push({ room_id: R(1), date: OUT, status: 'maintenance', booking_id: null });
        const r = await renewByTransfer(db, 'first', { nights: 1, payment: paid(35000) }, OLIVE);
        expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('blocked') });
        expect(db.tables.booking_payments).toEqual([]);
    });

    it('a guest checked out in the last week can be renewed, and is put straight back in the room', async () => {
        // checked out yesterday: the stay carries on from that date
        db = seed(ada({ status: 'completed', check_in: addDays(today, -4), check_out: addDays(today, -1) }));
        const a = await renewByTransfer(db, 'first', { nights: 3, payment: paid(105000) }, OLIVE);
        expect(a).toMatchObject({ ok: true, checkIn: addDays(today, -1), checkOut: addDays(today, 2), checkedIn: true });
        expect(renewal().status).toBe('checked_in');
        // record ended five days ago (staff never updated it): the renewal starts today
        db = seed(ada({ status: 'completed', check_in: addDays(today, -9), check_out: addDays(today, -5) }));
        const b = await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE);
        expect(b).toMatchObject({ ok: true, checkIn: today, checkOut: addDays(today, 2), checkedIn: true });
        // more than a week ago: an admin's job
        db = seed(ada({ status: 'completed', check_in: addDays(today, -12), check_out: addDays(today, -8) }));
        expect(await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE)).toMatchObject({ ok: false, error: expect.stringContaining('more than a week ago') });
    });

    it('not when another guest has been given the room since', async () => {
        db = seed(ada({ status: 'completed', check_in: addDays(today, -5), check_out: addDays(today, -3) }));
        db.tables.bookings.push({ id: 'next', room_id: R(1), property_id: P, guest_name: 'Bola Next', status: 'completed', check_in: addDays(today, -3), check_out: addDays(today, -1), booking_source: 'whatsapp', created_by: 'musa' });
        const r = await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE);
        expect(r).toMatchObject({ ok: false, error: expect.stringContaining('Bola Next has been booked into this room since') });
        // a guest who left early still shows a check-out date ahead, and the next guest came before it
        db = seed(ada({ status: 'completed', check_in: addDays(today, -6), check_out: addDays(today, 2) }));
        db.tables.bookings.push({ id: 'next', room_id: R(1), property_id: P, guest_name: 'Bola Next', status: 'completed', check_in: addDays(today, -3), check_out: addDays(today, -2), booking_source: 'whatsapp', created_by: 'musa' });
        expect(await renewalPlan(db, 'first')).toMatchObject({ ok: false, error: expect.stringContaining('Bola Next has been booked into this room since') });
    });

    it('one renewal at a time: a second one goes on the renewal itself, and two taps make one', async () => {
        expect(await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE)).toMatchObject({ ok: true });
        const again = await renewByTransfer(db, 'first', { nights: 1, payment: paid(35000, 'OTHER9876543') }, OLIVE);
        expect(again).toMatchObject({ ok: false, error: expect.stringContaining(`already renewed to ${addDays(OUT, 2)}`) });
        // two phones at the same moment
        for (let i = 0; i < 15; i++) {
            db = seed();
            const both = await Promise.all([
                renewByTransfer(db, 'first', { nights: 2, payment: paid(70000, 'AAAA1111111') }, OLIVE),
                renewByTransfer(db, 'first', { nights: 2, payment: paid(70000, 'BBBB2222222') }, 'umma-id'),
            ]);
            expect(both.filter(x => x.ok).length).toBe(1);
            expect(db.tables.bookings.filter((b: any) => b.status === 'confirmed').length).toBe(1);
            expect(db.tables.booking_payments.length).toBe(1);
            expect(cells(renewal().id).length).toBe(2);
        }
    });

    it('takes over from the guest\'s own abandoned online try, but waits while one is open', async () => {
        db.tables.bookings.push({ id: 'try', room_id: R(1), property_id: P, guest_name: 'Ada Obi', status: 'pending', check_in: OUT, check_out: addDays(OUT, 1), client_request_id: 'ext:first', paystack_access_code: 'a', expires_at: new Date(Date.now() + 5 * 60_000).toISOString() });
        db.tables.availability.push({ room_id: R(1), date: OUT, status: 'held', booking_id: 'try' });
        expect(await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE)).toMatchObject({ ok: false, error: expect.stringContaining('online payment open') });
        db.tables.bookings.find((b: any) => b.id === 'try').expires_at = new Date(Date.now() - 60_000).toISOString();
        expect(await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE)).toMatchObject({ ok: true });
        expect(db.tables.bookings.find((b: any) => b.id === 'try')).toMatchObject({ status: 'cancelled', client_request_id: null });
        expect(cells('try')).toEqual([]);
    });

    it('prices like a new booking (special dates), and caps one renewal', async () => {
        db.tables.price_overrides.push({ room_type_id: T, start_date: OUT, end_date: OUT, price_per_night: 50000 });
        const plan = await renewalPlan(db, 'first');
        expect(plan.ok && await renewalPrice(db, plan, 2)).toMatchObject({ checkIn: OUT, checkOut: addDays(OUT, 2), standard: 85000 });
        expect(await renewByTransfer(db, 'first', { nights: MAX_RENEW_NIGHTS + 1, payment: paid(1) }, OLIVE)).toMatchObject({ ok: false, status: 400 });
        expect(await renewByTransfer(db, 'first', { nights: 0, payment: paid(1) }, OLIVE)).toMatchObject({ ok: false, status: 400 });
    });

    it('the extend page follows the renewal to the newest check-out date', async () => {
        await renewByTransfer(db, 'first', { nights: 2, payment: paid(70000) }, OLIVE);
        const stay = await findStay(db, '9JR-FIRST-1', '08031234567');
        expect(stay).toMatchObject({ id: renewal().id, check_out: addDays(OUT, 2) });
    });

    it('adding nights on the old booking is still refused for staff, and now points to Renew', async () => {
        const r = await updateBooking(db, 'first', { checkOut: addDays(OUT, 2) } as any, OLIVE, 'customer_rep');
        expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('Renew (paid by transfer)') });
        // a guest who booked online still gets only the extend link
        db = seed(ada({ client_ip: '10.0.0.1', booking_source: 'website', created_by: null }));
        const w = await updateBooking(db, 'first', { checkOut: addDays(OUT, 2) } as any, OLIVE, 'customer_rep');
        expect(w).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('extends and pays online') });
        expect((w as any).error).not.toContain('Renew (paid by transfer)');
    });
});
