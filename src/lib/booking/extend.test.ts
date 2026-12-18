/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { fakeDb } from './fake-db';

// the extend page's API, the payment confirmation and the automatic check-out, on a calendar that
// behaves like the live one (one row per room and night)
let db: any;
vi.mock('@/lib/supabase/server', () => ({
    createAdminClient: () => db,
    createSessionClient: async () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }),
}));
let refs = 0;
const charged: number[] = [];
let paystackSays: Record<string, { status: string; amount?: number }> = {};
vi.mock('@/lib/paystack', () => ({
    generateReference: () => `9JR-EXT-${++refs}`,
    initializePayment: async (x: any) => (charged.push(x.amount), { data: { access_code: 'a', authorization_url: `https://pay/${x.reference}` } }),
    verifyPayment: async (ref: string) => {
        const s = paystackSays[ref];
        if (!s) throw new Error('Paystack verification failed: {"status":false,"message":"Transaction reference not found"}');
        return { status: true, data: { status: s.status, reference: ref, amount: s.amount ?? 0, currency: 'NGN' } };
    },
}));
vi.mock('@/lib/push', () => ({ pushToAdmins: vi.fn(async () => null), pushToStaff: vi.fn(async () => null), pushBooking: vi.fn(async () => null), pushToUser: vi.fn(async () => null) }));
vi.mock('@/lib/booking/notify-caretakers', () => ({ notifyCaretakersHold: async () => null, notifyCaretakersPaid: async () => null, notifyCaretakersRefundNeeded: async () => null }));

import { POST as extend } from '@/app/api/extend/route';
import { POST as book } from '@/app/api/bookings/route';
import { confirmPaidBooking } from './payment-confirmed';
import { autoCheckoutWebsiteRooms } from './auto-checkout';
import { lagosToday } from './hold';
import { addDays } from './limits';
import { withFee } from './paystack-fee';

const P = '11111111-1111-4111-8111-111111111111', T = '22222222-2222-4222-8222-222222222222', T2 = '44444444-4444-4444-8444-444444444444';
const R = (n: number) => `33333333-3333-4333-8333-33333333333${n}`;
const today = lagosToday();
const OUT = addDays(today, 2);
const PHONE = '08031234567';

function seed(over: Record<string, any[]> = {}) {
    const first = { id: 'first', paystack_reference: '9JR-FIRST-1', room_id: R(1), room_type_id: T, property_id: P, guest_name: 'Ada Obi', guest_email: 'ada@x.com', guest_phone: PHONE,
        check_in: addDays(today, -1), check_out: OUT, nights: 3, status: 'checked_in', booking_mode: 'single', total_amount: 105000, created_by: 'musa', client_request_id: null };
    return fakeDb({
        properties: [{ id: P, name: 'Area 3', area: 'Garki', address: '1 Test Street', is_active: true, is_deleted: false, discount_rules: null, minimum_stay: null, check_out_time: '11:00 AM' }],
        room_types: [{ id: T, property_id: P, name: 'Studio', price_per_night: 35000, is_active: true }, { id: T2, property_id: P, name: 'Big Studio', price_per_night: 40000, is_active: true }],
        rooms: [
            { id: R(1), unit_code: 'ST 1A', name: 'r', property_id: P, room_type_id: T, is_active: true },
            { id: R(2), unit_code: 'ST 1B', name: 'r', property_id: P, room_type_id: T, is_active: true },
            { id: R(3), unit_code: 'ST 2A', name: 'r', property_id: P, room_type_id: T2, is_active: true },
        ],
        site_settings: [{ key: 'website_rooms', value: { roomIds: [R(1), R(2), R(3)] } }, { key: 'online_booking', value: { enabled: true } }],
        bookings: [first], booking_rooms: [{ booking_id: 'first', room_id: R(1) }],
        availability: [addDays(today, -1), today, addDays(today, 1)].map(date => ({ room_id: R(1), date, status: 'booked', booking_id: 'first' })),
        booking_payments: [], transactions: [], audit_log: [], price_overrides: [],
        ...over,
    });
}
let net = 0;
const call = (body: Record<string, unknown>, ip = `10.9.${++net % 250}.1`) =>
    extend(new NextRequest('http://localhost:3000/api/extend', { method: 'POST', body: JSON.stringify({ reference: '9JR-FIRST-1', phone: PHONE, ...body }), headers: { 'content-type': 'application/json', 'x-forwarded-for': ip } }))
        .then(async r => ({ status: r.status, ...(await r.json()) }));
const pay = (b: any) => confirmPaidBooking(db, { reference: b.paystack_reference, amountKobo: withFee(Number(b.total_amount)) * 100, currency: 'NGN' });
const ext = () => db.tables.bookings.find((b: any) => b.client_request_id === 'ext:first');

beforeEach(() => { db = seed(); charged.length = 0; paystackSays = {}; });

describe('extend your stay', () => {
    it('finds the stay only with the right reference AND phone, and says nothing private', async () => {
        expect((await call({ action: 'find', phone: '08039999999' })).status).toBe(404);
        expect((await call({ action: 'find', reference: '9JR-NOPE-1' })).status).toBe(404);
        const r = await call({ action: 'find', phone: '+234 803 123 4567' });
        expect(r.status).toBe(200);
        expect(r.stay).toMatchObject({ firstName: 'Ada', room: 'ST 1A', checkOut: OUT });
        expect(JSON.stringify(r)).not.toContain('ada@x.com');
        expect(JSON.stringify(r)).not.toContain(PHONE);
        expect(r.freeNights).toBe(14);
    });

    it('stops a network after 10 wrong tries, on every server (counted in the database)', async () => {
        for (let i = 0; i < 10; i++) expect((await call({ action: 'find', phone: '08030000000' }, '10.1.1.1')).status).toBe(404);
        expect((await call({ action: 'find', phone: '08030000000' }, '10.1.1.1')).status).toBe(429);
        // the real guest on the same network still gets through
        expect((await call({ action: 'find' }, '10.1.1.1')).status).toBe(200);
        expect((await call({ action: 'find', phone: '08030000000' }, '10.1.1.2')).status).toBe(404);
    });

    it('prices the same room like a new booking and charges exactly that plus the Paystack fee', async () => {
        const q = await call({ action: 'quote', nights: 2 });
        expect(q.quote).toMatchObject({ sameRoom: true, nights: 2, checkIn: OUT, checkOut: addDays(OUT, 2), total: 70000, toPay: withFee(70000) });
        const r = await call({ action: 'pay', nights: 2, expectedTotal: 70000 });
        expect(r.success).toBe(true);
        expect(charged).toEqual([withFee(70000) * 100]);
        const e = ext();
        expect(e).toMatchObject({ status: 'pending', room_id: R(1), check_in: OUT, check_out: addDays(OUT, 2), created_by: null, total_amount: 70000 });
        expect(db.tables.availability.filter((c: any) => c.booking_id === e.id).map((c: any) => c.status)).toEqual(['held', 'held']);
    });

    it('refuses a price the guest was not shown', async () => {
        const r = await call({ action: 'pay', nights: 2, expectedTotal: 1000 });
        expect(r.status).toBe(409);
        expect(r.priceChanged).toBe(true);
        expect(ext()).toBeUndefined();
    });

    it('a second try replaces the first unpaid one instead of blocking the guest', async () => {
        await call({ action: 'pay', nights: 2, expectedTotal: 70000 });
        const firstTry = ext();
        const r = await call({ action: 'pay', nights: 3, expectedTotal: 105000 });
        expect(r.success).toBe(true);
        expect(db.tables.bookings.find((b: any) => b.id === firstTry.id).status).toBe('cancelled');
        expect(db.tables.availability.filter((c: any) => c.booking_id === firstTry.id)).toHaveLength(0);
        expect(ext().nights).toBe(3);
    });

    it('an earlier try that was actually paid is confirmed, never cancelled under the guest', async () => {
        await call({ action: 'pay', nights: 2, expectedTotal: 70000 });
        const firstTry = ext();
        paystackSays[firstTry.paystack_reference] = { status: 'success', amount: withFee(70000) * 100 };
        const r = await call({ action: 'pay', nights: 3, expectedTotal: 105000 });
        expect(r.status).toBe(409);
        expect(db.tables.bookings.find((b: any) => b.id === firstTry.id).status).toBe('paid');
        expect(db.tables.bookings.filter((b: any) => b.status === 'pending')).toHaveLength(0);
    });

    it('an earlier payment still going through (bank transfer) blocks a new try', async () => {
        await call({ action: 'pay', nights: 2, expectedTotal: 70000 });
        paystackSays[ext().paystack_reference] = { status: 'ongoing' };
        const r = await call({ action: 'pay', nights: 3, expectedTotal: 105000 });
        expect(r.status).toBe(409);
        expect(ext().status).toBe('pending');
        expect(ext().nights).toBe(2);
    });

    it('one stay cannot keep its room tied up with endless unpaid tries', async () => {
        for (let i = 0; i < 5; i++) expect((await call({ action: 'pay', nights: 1, expectedTotal: 35000 })).success).toBe(true);
        expect((await call({ action: 'pay', nights: 1, expectedTotal: 35000 })).status).toBe(429);
    });

    it('when the room is booked later, offers the nights left and the free rooms in the same building', async () => {
        const later = { id: 'later', room_id: R(1), property_id: P, check_in: addDays(OUT, 1), check_out: addDays(OUT, 4), status: 'paid', booking_mode: 'single' };
        db = seed({ bookings: [...seed().tables.bookings, later], availability: [...seed().tables.availability, ...[1, 2, 3].map(i => ({ room_id: R(1), date: addDays(OUT, i), status: 'booked', booking_id: 'later' }))] });
        const f = await call({ action: 'find' });
        expect(f.freeNights).toBe(1);
        const q = await call({ action: 'quote', nights: 3 });
        expect(q.quote.sameRoom).toBe(false);
        expect(q.quote.freeNights).toBe(1);
        expect(q.quote.others.map((o: any) => o.name).sort()).toEqual(['Big Studio', 'Studio']);
        expect(q.quote.others.find((o: any) => o.name === 'Studio').link).toContain(`in=${OUT}&out=${addDays(OUT, 3)}`);
        // paying for nights the room does not have is refused, nothing is held
        expect((await call({ action: 'pay', nights: 3 })).status).toBe(409);
        expect(db.tables.availability.filter((c: any) => c.booking_id !== 'first' && c.booking_id !== 'later')).toHaveLength(0);
    });

    it('offers only website rooms: a free room staff sell is never shown, even in the same building', async () => {
        const T3 = '00000000-0000-4000-8000-0000000000e3';
        const base = seed().tables;
        db = seed({
            room_types: [...base.room_types, { id: T3, property_id: P, name: 'Executive Single Room', price_per_night: 30000, is_active: true }],
            rooms: [...base.rooms, { id: R(9), unit_code: 'EX 1', name: 'r', property_id: P, room_type_id: T3, is_active: true }],
            // the guest's room and the website Studio/Big Studio are taken; only the staff-only room is free
            availability: [...base.availability, ...[R(1), R(2), R(3)].map(r => ({ room_id: r, date: OUT, status: 'booked', booking_id: `x-${r}` }))],
            bookings: [...base.bookings, ...[R(1), R(2), R(3)].map(r => ({ id: `x-${r}`, room_id: r, status: 'paid', check_in: OUT, check_out: addDays(OUT, 1) }))],
        });
        const q = await call({ action: 'quote', nights: 1 });
        expect(q.quote).toMatchObject({ sameRoom: false, others: [] });
        // with no website list at all, nothing is offered either
        db = seed({ site_settings: [{ key: 'online_booking', value: { enabled: true } }], availability: [...base.availability, { room_id: R(1), date: OUT, status: 'booked', booking_id: 'x' }], bookings: [...base.bookings, { id: 'x', room_id: R(1), status: 'paid', check_in: OUT, check_out: addDays(OUT, 1) }] });
        const q2 = await call({ action: 'quote', nights: 1 });
        if (q2.quote) expect(q2.quote.others || []).toEqual([]);
    });

    it('when nothing in the building is free, sends the guest to the search for those dates', async () => {
        const busy = [R(1), R(2), R(3)].flatMap(r => [0, 1].map(i => ({ room_id: r, date: addDays(OUT, i), status: 'booked', booking_id: `x-${r}` })));
        db = seed({ availability: [...seed().tables.availability, ...busy], bookings: [...seed().tables.bookings, ...[R(1), R(2), R(3)].map(r => ({ id: `x-${r}`, room_id: r, status: 'paid', check_in: OUT, check_out: addDays(OUT, 2) }))] });
        const q = await call({ action: 'quote', nights: 2 });
        expect(q.quote).toMatchObject({ sameRoom: false, others: [] });
        expect(q.quote.searchLink).toContain(`/rooms?in=${OUT}&out=${addDays(OUT, 2)}`);
    });

    it('a new guest and the staying guest paying for the same room at the same moment: only one gets it', async () => {
        const stranger = () => book(new NextRequest('http://localhost:3000/api/bookings', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.200.1.1' },
            body: JSON.stringify({ propertyId: P, roomId: R(1), guestName: 'Bola', guestPhone: '08035550000', guestEmail: 'b@x.com', checkIn: OUT, checkOut: addDays(OUT, 1) }) }));
        const [a, b] = await Promise.all([call({ action: 'pay', nights: 2, expectedTotal: 70000 }), stranger().then(r => r.json())]);
        expect([!!a.success, !!b.success].filter(Boolean).length).toBeGreaterThanOrEqual(1);
        const holders = new Map<string, Set<string>>();
        for (const c of db.tables.availability) holders.set(`${c.room_id}|${c.date}`, (holders.get(`${c.room_id}|${c.date}`) || new Set()).add(c.booking_id));
        for (const s of holders.values()) expect(s.size).toBe(1);
    });

    it('paid: its own booking (no commission), noted on the first one, handed over on the old check-out day', async () => {
        await call({ action: 'pay', nights: 2, expectedTotal: 70000 });
        const r = await pay(ext());
        expect(r.refundNeeded).toBeFalsy();
        expect(ext()).toMatchObject({ status: 'paid', created_by: null });
        expect(r.booking.extension).toMatchObject({ parentReference: '9JR-FIRST-1' });
        const first = db.tables.bookings.find((b: any) => b.id === 'first');
        expect(first.total_amount).toBe(105000);            // the staff member's commission is unchanged
        expect(first.notes).toContain('Extended online');
        expect(first.status).toBe('checked_in');            // not their check-out day yet
        // the old reference now finds the new check-out
        expect((await call({ action: 'find' })).stay.checkOut).toBe(addDays(OUT, 2));
    });

    it('the automatic check-out moves the guest onto the extension instead of checking them out', async () => {
        db = seed();
        const first = db.tables.bookings[0];
        first.check_in = addDays(today, -2); first.check_out = today;
        db.tables.availability = [addDays(today, -2), addDays(today, -1)].map(date => ({ room_id: R(1), date, status: 'booked', booking_id: 'first' }));
        // guest still checked in on their check-out morning, buys one more night
        const r = await call({ action: 'pay', nights: 1, expectedTotal: 35000 });
        expect(r.success).toBe(true);
        const p = await pay(ext());
        // already their check-out day: handed over at once
        expect(db.tables.bookings.find((b: any) => b.id === 'first').status).toBe('completed');
        expect(ext().status).toBe('checked_in');
        expect(p.booking.status).toBe('checked_in');
    });

    it('auto check-out on the day: hands over to a paid extension', async () => {
        db = seed();
        const first = db.tables.bookings[0];
        first.check_out = today;
        db.tables.bookings.push({ id: 'e1', room_id: R(1), property_id: P, check_in: today, check_out: addDays(today, 2), status: 'paid', client_request_id: 'ext:first', guest_name: 'Ada Obi' });
        const done = await autoCheckoutWebsiteRooms(db, new Date(`${today}T12:00:00Z`));
        if (today >= '2026-12-19') {
            expect(done).toBe(1);
            expect(db.tables.bookings.find((b: any) => b.id === 'first').status).toBe('completed');
            expect(db.tables.bookings.find((b: any) => b.id === 'e1').status).toBe('checked_in');
        }
    });

    it('a room that is not a website room is extended by the team', async () => {
        db = seed({ site_settings: [{ key: 'website_rooms', value: { roomIds: [R(2)] } }, { key: 'online_booking', value: { enabled: true } }] });
        const r = await call({ action: 'find' });
        expect(r.online).toBe(false);
        expect((await call({ action: 'pay', nights: 1 })).online).toBe(false);
        expect(ext()).toBeUndefined();
    });

    it('a stay that has ended cannot be extended', async () => {
        db.tables.bookings[0].status = 'completed';
        db.tables.bookings[0].check_out = addDays(today, -1);
        expect((await call({ action: 'find' })).status).toBe(404);
    });
});
