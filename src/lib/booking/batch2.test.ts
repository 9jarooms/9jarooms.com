import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/push', () => ({ pushToAdmins: vi.fn(async () => null), pushToStaff: vi.fn(async () => null), pushBooking: vi.fn() }));

import { confirmPaidBooking } from './payment-confirmed';
import { applyDiscount } from './quote';
import { validDate, checkStayDates, nightsBetween, phoneDigits, emailSuggestion, ONLINE_MAX_NIGHTS, nearDeal, appliedRules } from './limits';
import { readAll } from '@/lib/supabase/read-all';
import { pushToAdmins } from '@/lib/push';

// A small in-memory stand-in for Supabase: select / eq / maybeSingle / insert / update, with the two
// unique indexes the payment code relies on (one ledger row and one transaction per Paystack reference).
function memoryDb(seed: Record<string, any[]>) {
    const tables: Record<string, any[]> = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map(r => ({ ...r }))]));
    const unique: Record<string, string> = { booking_payments: 'paystack_reference', transactions: 'paystack_reference' };
    return {
        tables,
        from(table: string) {
            const rows = () => (tables[table] ||= []);
            const filters: ((r: any) => boolean)[] = [];
            let patch: any = null;
            const run = () => {
                const hit = rows().filter(r => filters.every(f => f(r)));
                if (patch) hit.forEach(r => Object.assign(r, patch));
                return hit;
            };
            const q: any = {
                select: () => q,
                eq: (c: string, v: any) => { filters.push(r => r[c] === v); return q; },
                in: (c: string, vals: any[]) => { filters.push(r => vals.includes(r[c])); return q; },
                maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
                single: async () => ({ data: run()[0] ?? null, error: null }),
                update: (p: any) => { patch = p; return q; },
                insert: async (row: any) => {
                    const key = unique[table];
                    if (key && row[key] && rows().some(r => r[key] === row[key])) return { error: { message: 'duplicate key value violates unique constraint' } };
                    rows().push({ created_at: new Date().toISOString(), ...row });
                    return { error: null };
                },
                then: (res: any) => res({ data: run(), error: null }),
            };
            return q;
        },
    } as any;
}

const booking = (over: Record<string, any> = {}) => ({
    id: 'b1', status: 'confirmed', total_amount: 70000, link_amount: null, created_by: 'rep1', booking_source: 'operator',
    paystack_reference: '9JR-REF1', paystack_authorization_url: 'https://checkout.paystack.com/x', expires_at: null,
    check_in: '2026-12-14', check_out: '2026-12-16', guest_name: 'Ada', notes: null, room_type_id: null, room: null, property: { name: 'Kaura' },
    ...over,
});

beforeEach(() => vi.mocked(pushToAdmins).mockClear());

describe('"already paid" comes from the ledger, not the status (A2-01)', () => {
    it('a guest checked in with nothing paid who pays the link gets a confirmation, not a refund note', async () => {
        const db = memoryDb({ bookings: [booking({ status: 'checked_in' })], booking_payments: [], transactions: [] });
        const r = await confirmPaidBooking(db, { reference: '9JR-REF1', amountKobo: 7_000_000, currency: 'NGN' });
        expect(r.alreadyPaid).toBe(false);
        expect(r.refundNeeded).toBeFalsy();
        const b = db.tables.bookings[0];
        expect(b.status).toBe('checked_in');            // never moved back to "paid"
        expect(String(b.notes || '')).not.toMatch(/refund/i);
        expect(db.tables.booking_payments).toHaveLength(1);
    });
    it('a booking already fully paid by transfer that is paid again online is flagged as overpaid, with no new messages', async () => {
        const db = memoryDb({
            bookings: [booking({ status: 'paid' })],
            booking_payments: [{ booking_id: 'b1', amount: 70000, method: 'Bank Transfer', paystack_reference: null, created_at: '2026-12-13T10:00:00Z' }],
            transactions: [],
        });
        const r = await confirmPaidBooking(db, { reference: '9JR-REF1', amountKobo: 7_000_000, currency: 'NGN' });
        expect(r.alreadyPaid).toBe(true);
        expect(db.tables.bookings[0].notes).toMatch(/OVERPAID by ₦70,000/);
    });
});

describe('the guest redirect and the webhook arriving together (B3-01)', () => {
    it('the second caller stands back while the first is still confirming the same payment', async () => {
        const db = memoryDb({
            bookings: [booking({ status: 'paid' })],
            booking_payments: [{ booking_id: 'b1', amount: 70000, method: 'Paystack', paystack_reference: '9JR-REF1', created_at: new Date().toISOString() }],
            transactions: [],
        });
        const r = await confirmPaidBooking(db, { reference: '9JR-REF1', amountKobo: 7_000_000, currency: 'NGN' });
        expect(r.alreadyPaid).toBe(true);
        expect(db.tables.bookings[0].notes).toBeNull();      // no false "paid again, refund" note
        expect(db.tables.transactions).toHaveLength(0);      // left for the first caller to log
    });
});

describe('payments that did not come from the booking link (A2-02)', () => {
    it('a staff lock (no link ever made) is not confirmed by a Paystack payment', async () => {
        const db = memoryDb({ bookings: [booking({ status: 'pending', paystack_authorization_url: null, expires_at: '2026-12-14T10:00:00Z' })], booking_payments: [], transactions: [] });
        const r = await confirmPaidBooking(db, { reference: '9JR-REF1', amountKobo: 100, currency: 'NGN' });
        expect(r.alreadyPaid).toBe(true);
        expect(db.tables.bookings[0].status).toBe('pending');
        expect(db.tables.bookings[0].notes).toMatch(/DID NOT MATCH THE LINK/);
        expect(db.tables.booking_payments[0].amount).toBe(1);  // the money is still recorded
        expect(pushToAdmins).toHaveBeenCalled();
    });
    it('₦100 on a ₦70,000 staff booking link confirms nothing', async () => {
        const db = memoryDb({ bookings: [booking()], booking_payments: [], transactions: [] });
        const r = await confirmPaidBooking(db, { reference: '9JR-REF1', amountKobo: 10_000, currency: 'NGN' });
        expect(r.alreadyPaid).toBe(true);
        expect(db.tables.bookings[0].status).toBe('confirmed');
        expect(db.tables.bookings[0].notes).toMatch(/link asked ₦70,000/);
    });
    it('a staff booking whose price went up after the link was sent is still confirmed by paying that link (review fix)', async () => {
        const db = memoryDb({ bookings: [booking({ status: 'checked_in', total_amount: 125000, link_amount: 100000 })], booking_payments: [], transactions: [] });
        const r = await confirmPaidBooking(db, { reference: '9JR-REF1', amountKobo: 10_000_000, currency: 'NGN' });
        expect(r.alreadyPaid).toBe(false);
        expect(db.tables.bookings[0].notes).toMatch(/PART-PAID online: ₦100,000 of ₦125,000/);
        expect(pushToAdmins).not.toHaveBeenCalled();
    });
    it('a website payment is not treated as "no link" when only the link address failed to save (review fix)', async () => {
        const db = memoryDb({ bookings: [booking({ status: 'paid', created_by: null, booking_source: 'website', paystack_authorization_url: null, link_amount: 70000 })],
            booking_payments: [{ booking_id: 'b1', amount: 70000, method: 'Paystack', paystack_reference: 'OTHER', created_at: '2026-12-13T10:00:00Z' }], transactions: [] });
        await confirmPaidBooking(db, { reference: '9JR-REF1', amountKobo: 7_000_000, currency: 'NGN' });
        expect(db.tables.bookings[0].notes).not.toMatch(/DID NOT MATCH/);
    });
    it('a maintenance block is never "paid"', async () => {
        const db = memoryDb({ bookings: [booking({ created_by: null, booking_source: 'maintenance', total_amount: 0 })], booking_payments: [], transactions: [] });
        const r = await confirmPaidBooking(db, { reference: '9JR-REF1', amountKobo: 100, currency: 'NGN' });
        expect(r.alreadyPaid).toBe(true);
        expect(db.tables.bookings[0].status).toBe('confirmed');
    });
});

describe('limits on what a request may ask for (A1-01 / A1-02)', () => {
    it('accepts only real dates', () => {
        expect(validDate('2026-12-14')).toBe(true);
        expect(validDate('2026-02-30')).toBe(false);
        expect(validDate('9999-12-31')).toBe(false);
        expect(validDate('2026-12-14T00:00')).toBe(false);
        expect(validDate('1000-01-01')).toBe(false);
    });
    it('counts nights without building the list', () => {
        expect(nightsBetween('2026-12-30', '2027-01-02')).toBe(3);
    });
    it('caps a website stay and explains what to do', () => {
        const r = checkStayDates('2026-12-14', '2027-06-14', ONLINE_MAX_NIGHTS, 'message us');
        expect('error' in r && r.error).toBe('message us');
        expect(checkStayDates('2026-12-14', '2026-12-14', 14)).toEqual({ error: 'Check-out must be after check-in' });
        expect(checkStayDates('2026-12-14', '2026-12-20', 14)).toEqual({ nights: 6 });
    });
    it('needs a full phone number', () => {
        expect(phoneDigits('0803 123 4567')).toBe('08031234567');
        expect(phoneDigits('+234 803 123 4567')).toBe('2348031234567');
        expect(phoneDigits('12345')).toBeNull();
    });
    it('spots common email typos', () => {
        expect(emailSuggestion('amaka@gmial.com')).toBe('amaka@gmail.com');
        expect(emailSuggestion('Amaka@Yahooo.com')).toBe('Amaka@yahoo.com');
        expect(emailSuggestion('amaka@gmail.com')).toBeNull();
    });
});

describe('one price for a stay (B3-06)', () => {
    const rules = [{ min_nights: 7, discount_percent: 10 }, { min_nights: 30, discount_amount: 50000 }];
    it('uses the best long-stay rule', () => {
        expect(applyDiscount(245000, 7, rules)).toBe(220500);
        expect(applyDiscount(105000, 3, rules)).toBe(105000);
        expect(applyDiscount(1050000, 30, rules)).toBe(1000000);
        expect(applyDiscount(100, 3, null)).toBe(100);
    });
});

describe('reads past the 1,000-row cap (B1-07)', () => {
    it('asks page by page until a short page', async () => {
        const all = Array.from({ length: 2345 }, (_, i) => i);
        const calls: number[] = [];
        const got = await readAll<number>(async (from, to) => { calls.push(from); return { data: all.slice(from, to + 1), error: null }; });
        expect(got).toHaveLength(2345);
        expect(calls).toEqual([0, 1000, 2000]);
    });
    it('fails loudly instead of returning a short list', async () => {
        await expect(readAll(async () => ({ data: null, error: { message: 'timeout' } }))).rejects.toThrow(/timeout/);
    });
});

describe('website rooms: the pilot list (14 Dec)', () => {
    it('reads the saved list, and "no list" means every room as before', async () => {
        const { websiteRoomIds, sellsOnline } = await import('./website-rooms');
        const none = memoryDb({ site_settings: [] });
        expect(await websiteRoomIds(none)).toBeNull();
        expect(sellsOnline(null, 'r1')).toBe(true);
        const some = memoryDb({ site_settings: [{ key: 'website_rooms', value: { roomIds: ['r1', 'r2'] } }] });
        const only = await websiteRoomIds(some);
        expect([...only!]).toEqual(['r1', 'r2']);
        expect(sellsOnline(only, 'r3')).toBe(false);
        const empty = memoryDb({ site_settings: [{ key: 'website_rooms', value: { roomIds: [] } }] });
        expect((await websiteRoomIds(empty))!.size).toBe(0);   // a saved empty list sells nothing online
    });
    it('the website only hands out ticked rooms; staff screens still see every room', async () => {
        const { findFreeUnits } = await import('./room-types');
        const db = memoryDb({
            rooms: [
                { id: 'c1a', room_type_id: 't', unit_code: 'C1-A', is_active: true },
                { id: 'c1b', room_type_id: 't', unit_code: 'C1-B', is_active: true },
                { id: 'c1c', room_type_id: 't', unit_code: 'C1-C', is_active: true },
            ],
            availability: [],
        });
        (db as any).from = ((orig) => (t: string) => { const q = orig(t); q.order = () => q; q.range = () => q; q.lt = () => q; q.gt = () => q; return q; })((db as any).from.bind(db));
        const dates = ['2030-01-01', '2030-01-02'];
        expect((await findFreeUnits(db, 't', dates)).map(u => u.id)).toEqual(['c1a', 'c1b', 'c1c']);
        expect((await findFreeUnits(db, 't', dates, new Set(['c1a', 'c1b']))).map(u => u.id)).toEqual(['c1a', 'c1b']);
    });
    it('a booking link opens the booking form with the dates filled in', async () => {
        const { bookingLink } = await import('./website-rooms');
        expect(bookingLink('p1', 't1', '2026-12-20', '2026-12-22')).toMatch(/\/property\/p1\?type=t1&in=2026-12-20&out=2026-12-22$/);
    });
});

// The monthly price online and the push toward it (owner, 22 Dec 2026)
describe('long stays online', () => {
    const month = [{ min_nights: 30, discount_percent: 20 }];
    it('charges 840,000 for 30 nights of a 35,000 studio, and 28,000 a night after that', () => {
        expect(applyDiscount(35000 * 30, 30, month)).toBe(840000);
        expect(applyDiscount(35000 * 45, 45, month)).toBe(1260000);
        expect(applyDiscount(35000 * 29, 29, month)).toBe(1015000);
    });
    it('pushes only from 10 nights before the monthly price', () => {
        expect(nearDeal(35000, 19, month)).toBeNull();
        expect(nearDeal(35000, 20, month)).toEqual({ nights: 30, more: 10, total: 840000, now: 700000, perNight: 28000 });
        expect(nearDeal(35000, 30, month)).toBeNull();
        expect(nearDeal(35000, 26, null)).toBeNull();
    });
    it('knows when the longer stay is cheaper or the same price', () => {
        expect(nearDeal(35000, 24, month)).toMatchObject({ total: 840000, now: 840000, more: 6 });
        expect(nearDeal(35000, 27, month)).toMatchObject({ total: 840000, now: 945000, more: 3 });
    });
    it('shows only rules the booking system really applies', () => {
        expect(appliedRules([{ min_nights: 30, fixed_total: 650000 }, { min_nights: 7, amount_off_per_night: 3000 }])).toEqual([]);
        expect(appliedRules([{ min_nights: 30, discount_percent: 20 }])).toEqual(month);
        expect(appliedRules(null)).toEqual([]);
    });
    it('keeps a rule for named room kinds away from every other kind', () => {
        const studios = [{ min_nights: 30, discount_percent: 20, room_type_ids: ['studio'] }];
        expect(applyDiscount(35000 * 30, 30, studios, 'studio')).toBe(840000);
        expect(applyDiscount(30000 * 30, 30, studios, 'small-studio')).toBe(900000);
        expect(applyDiscount(30000 * 30, 30, studios)).toBe(900000);
        expect(appliedRules(studios, 'small-studio')).toEqual([]);
        expect(appliedRules(studios, 'studio')).toEqual([{ min_nights: 30, discount_percent: 20 }]);
        expect(nearDeal(35000, 26, appliedRules(studios, 'studio'))).toMatchObject({ total: 840000 });
    });
    it('lets a website guest book a month', () => {
        expect(checkStayDates('2026-12-23', '2027-01-22', ONLINE_MAX_NIGHTS)).toEqual({ nights: 30 });
    });
});
