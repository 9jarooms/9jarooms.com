/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { fakeDb } from './fake-db';

// the real booking route, payment confirmation and link code, on a calendar that behaves like the live one
let db: any;
let staff: { id: string } | null = null;
vi.mock('@/lib/supabase/server', () => ({
    createAdminClient: () => db,
    createSessionClient: async () => ({ auth: { getUser: async () => ({ data: { user: staff }, error: null }) } }),
    createServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: staff }, error: null }) } }),
}));
let refs = 0;
const charged: number[] = [];   // what each Paystack link asked for, in kobo
vi.mock('@/lib/paystack', () => ({
    generateReference: () => `9JR-TEST-${++refs}`,
    initializePayment: async (x: any) => (charged.push(x.amount), { data: { access_code: 'a', authorization_url: `https://pay/${x.reference}` } }),
}));
vi.mock('@/lib/push', () => ({ pushToAdmins: vi.fn(async () => null), pushToStaff: vi.fn(async () => null), pushBooking: vi.fn(async () => null), pushToUser: vi.fn(async () => null), pushPayment: vi.fn(async () => null) }));
vi.mock('@/lib/booking/notify-caretakers', () => ({ notifyCaretakersHold: async () => null }));
vi.mock('@/lib/staff-names', () => ({ staffDirectory: async () => ({ roles: [], byId: new Map() }), displayName: () => 'Musa' }));

import { POST as book } from '@/app/api/bookings/route';
import { POST as makeLink, GET as listLinks } from '@/app/api/ops/booking-links/route';
import { GET as openLink } from '@/app/b/[code]/route';
import { confirmPaidBooking } from './payment-confirmed';
import { requireCrm } from '@/lib/auth/require-crm';
import { findLink, roomStates, newLinkCode, CODE_RE } from './booking-links';
import { lagosToday } from './hold';
import { paystackFee, withFee, roomMoney, FEE_RATE, FEE_FLAT, FEE_CAP } from './paystack-fee';
import { addDays } from './limits';

const P = '11111111-1111-4111-8111-111111111111', T = '22222222-2222-4222-8222-222222222222';
const R = (n: number) => `33333333-3333-4333-8333-33333333333${n}`;
const IN = addDays(lagosToday(), 5), OUT = addDays(lagosToday(), 7);

function seed(rooms = 1, over: Record<string, any[]> = {}) {
    return fakeDb({
        properties: [{ id: P, name: 'Area 3', area: 'Garki', address: '1 Test Street', is_active: true, is_deleted: false, discount_rules: null, minimum_stay: null, caretaker_id: 'musa' }],
        room_types: [{ id: T, property_id: P, name: 'Studio', price_per_night: 35000, is_active: true }],
        rooms: Array.from({ length: rooms }, (_, i) => ({ id: R(i + 1), unit_code: `ST ${i + 1}A`, name: 'r', property_id: P, room_type_id: T, is_active: true })),
        site_settings: [{ key: 'website_rooms', value: { roomIds: Array.from({ length: rooms }, (_, i) => R(i + 1)) } }, { key: 'online_booking', value: { enabled: true } }],
        user_roles: [{ user_id: 'musa', role: 'caretaker' }, { user_id: 'ada', role: 'customer_rep' }, { user_id: 'boss', role: 'admin' }, { user_id: 'zed', role: 'caretaker' }],
        availability: [], bookings: [], booking_rooms: [], booking_payments: [], transactions: [], audit_log: [], price_overrides: [],
        ...over,
    });
}
const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`http://localhost:3000${url}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
let guestNo = 0;
// every guest is on their own phone and network
function guest(extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
    const n = ++guestNo;
    return book(json('/api/bookings', { propertyId: P, roomTypeId: T, guestName: `Guest ${n}`, guestPhone: `0803${String(1000000 + n)}`, guestEmail: `g${n}@x.com`, checkIn: IN, checkOut: OUT, ...extra },
        { 'x-forwarded-for': `10.${Math.floor(n / 250)}.${n % 250}.1`, ...headers }));
}
async function link(who = 'musa', body: Record<string, unknown> = {}) {
    staff = { id: who };
    const res = await makeLink(json('/api/ops/booking-links', { roomId: R(1), checkIn: IN, checkOut: OUT, ...body }));
    staff = null;
    return { status: res.status, ...(await res.json()) };
}
const liveHolders = () => {
    const by = new Map<string, Set<string>>();
    for (const c of db.tables.availability) { const k = `${c.room_id}|${c.date}`; by.set(k, (by.get(k) || new Set()).add(c.booking_id)); }
    return by;
};
const pay = (b: any) => confirmPaidBooking(db, { reference: b.paystack_reference, amountKobo: b.total_amount * 100, currency: 'NGN' });

beforeEach(() => { staff = null; });

describe('two guests at the same moment', () => {
    it('one room, 2 guests, 60 times over: exactly one gets it, the other is told', async () => {
        for (let i = 0; i < 60; i++) {
            db = seed(1);
            const r = await Promise.all([guest(), guest()]);
            const won = r.filter(x => x.status === 200);
            expect(won.length).toBe(1);
            const live = db.tables.bookings.filter((b: any) => b.status === 'pending');
            expect(live.length).toBe(1);
            for (const s of liveHolders().values()) expect(s.size).toBe(1);
            expect(db.tables.availability.filter((c: any) => c.booking_id === live[0].id)).toHaveLength(2);
            expect(db.tables.availability).toHaveLength(2);       // nothing left behind by the one who lost
        }
    });
    it('3 rooms and 8 guests from staff links: never two guests in one room, and no room oversold', async () => {
        for (let i = 0; i < 25; i++) {
            db = seed(3);
            const l = await link();
            const r = await Promise.all(Array.from({ length: 8 }, () => guest({ linkCode: l.code })));
            const live = db.tables.bookings.filter((b: any) => b.status === 'pending');
            expect(r.filter(x => x.status === 200).length).toBe(live.length);
            expect(live.length).toBe(3);       // every room sold, none twice
            expect(new Set(live.map((b: any) => b.room_id)).size).toBe(live.length);
        }
    });
    it('a guest on the website and staff booking the same room by hand: one of them gets it', async () => {
        for (let i = 0; i < 40; i++) {
            db = seed(1);
            staff = { id: 'boss' };     // an admin may still book a website room by hand
            const mine = book(json('/api/bookings', { propertyId: P, roomId: R(1), guestName: 'Walk in', guestPhone: '08031112222', checkIn: IN, checkOut: OUT, isManualBooking: true }));
            await new Promise(x => setTimeout(x, Math.random() * 12));
            const other = guest();
            await Promise.all([mine, other]);
            staff = null;
            const live = db.tables.bookings.filter((b: any) => ['pending', 'confirmed'].includes(b.status));
            expect(live.length).toBeLessThanOrEqual(1);
            for (const s of liveHolders().values()) expect(s.size).toBe(1);
        }
    });
    it('overlapping dates count as the same room-night', async () => {
        db = seed(1);
        expect((await guest()).status).toBe(200);
        expect((await guest({ checkIn: addDays(IN, 1), checkOut: addDays(OUT, 1) })).status).not.toBe(200);
        expect((await guest({ checkIn: OUT, checkOut: addDays(OUT, 1) })).status).toBe(200);   // check-out day is free for the next guest
    });
});

describe('a caretaker works in their own buildings only', () => {
    const byHand = (who: string, extra: Record<string, unknown> = {}) => {
        staff = { id: who };
        return book(json('/api/bookings', { propertyId: P, roomId: R(1), guestName: 'Walk in', guestPhone: '08031112222', checkIn: IN, checkOut: OUT, isManualBooking: true, ...extra }, { 'x-forwarded-for': `10.9.${++guestNo % 250}.1` })).finally(() => { staff = null; });
    };
    // no website rooms here, so staff book by hand
    const staffRooms = () => seed(1, { site_settings: [{ key: 'online_booking', value: { enabled: true } }] });
    it('no booking link for someone else\'s building, and its rooms are not listed', async () => {
        db = seed(1);
        const r = await link('zed');
        expect(r.status).toBe(403);
        expect(r.error).toMatch(/not one of yours/);
        expect(db.tables.audit_log).toHaveLength(0);
        const list = async (who: string) => { staff = { id: who }; const x = await (await listLinks(new NextRequest(`http://localhost:3000/api/ops/booking-links?in=${IN}&out=${OUT}`))).json(); staff = null; return x.rooms.length; };
        expect(await list('zed')).toBe(0);
        expect(await list('musa')).toBe(1);
        expect(await list('ada')).toBe(1);
    });
    it('no booking by hand in someone else\'s building; their own and a rep\'s go through', async () => {
        db = staffRooms();
        expect((await byHand('zed')).status).toBe(403);
        expect(db.tables.bookings).toHaveLength(0);
        expect((await byHand('musa')).status).toBe(200);
        db = staffRooms();
        expect((await byHand('ada')).status).toBe(200);
    });
    it('naming their own building does not get them a room in another', async () => {
        const mine = '44444444-4444-4444-8444-444444444444';
        db = staffRooms();
        db.tables.properties.push({ id: mine, name: 'Zed House', is_active: true, is_deleted: false, caretaker_id: 'zed' });
        expect((await byHand('zed', { propertyId: mine })).status).toBe(400);
        expect(db.tables.bookings).toHaveLength(0);
    });
    it('the console is for reps and admins; routes that let caretakers in give them their buildings', async () => {
        db = seed(1);
        const as = async (who: string, o?: { caretakers?: boolean }) => { staff = { id: who }; const r = await requireCrm(o); staff = null; return r; };
        expect((await as('musa')).status).toBe(403);
        expect((await as('musa', { caretakers: true })).propertyIds).toEqual([P]);
        expect((await as('zed', { caretakers: true })).propertyIds).toEqual([]);
        expect((await as('ada')).propertyIds).toBeNull();
        expect((await as('boss')).propertyIds).toBeNull();
    });
});

describe('no link for a room that is not free', () => {
    it('refused while a guest is paying, and after they pay; allowed again if they never pay', async () => {
        db = seed(1);
        expect((await link()).status).toBe(200);
        await guest();
        const paying = await link('ada');
        expect(paying.status).toBe(409);
        expect(paying.error).toMatch(/being paid for right now/);
        const b = db.tables.bookings[0];
        await pay(b);
        expect((await link('ada')).error).toMatch(/already booked/);
        // a different guest who walked away without paying
        db = seed(1);
        await guest();
        db.tables.bookings[0].expires_at = new Date(Date.now() - 1000).toISOString();
        expect((await link('ada')).status).toBe(200);
    });
    it('refused for a booking whose nights are missing from the calendar, a blocked room, and a guest who has not left', async () => {
        db = seed(1, { bookings: [{ id: 'x', room_id: R(1), status: 'confirmed', check_in: IN, check_out: OUT }] });
        expect((await link()).error).toMatch(/already booked/);
        expect((await guest()).status).toBe(409);          // and the website will not sell it either
        db = seed(1, { availability: [{ id: 'c', room_id: R(1), date: IN, status: 'maintenance', booking_id: null }] });
        expect((await link()).error).toMatch(/blocked for maintenance/);
        db = seed(1, { bookings: [{ id: 'x', room_id: R(1), status: 'checked_in', check_in: addDays(lagosToday(), -3), check_out: addDays(lagosToday(), -1) }] });
        expect((await link('musa', { checkIn: lagosToday(), checkOut: addDays(lagosToday(), 1) })).error).toMatch(/has not been checked out/);
    });
    it('refused with no address, with payments off, for a staff room and for past dates', async () => {
        db = seed(1); db.tables.properties[0].address = '';
        expect((await link()).error).toMatch(/no address/);
        db = seed(1); db.tables.site_settings[1].value = { enabled: false };
        expect((await link()).error).toMatch(/not switched on/);
        expect((await link('boss')).status).toBe(200);     // an admin can test
        db = seed(1); db.tables.site_settings[0].value = { roomIds: [] };
        expect((await link()).error).toMatch(/not a website room/);
        db = seed(1);
        expect((await link('musa', { checkIn: addDays(lagosToday(), -1), checkOut: OUT })).status).toBe(400);
    });
    it('offers the other free rooms of the same kind', async () => {
        db = seed(2, { availability: [{ id: 'c', room_id: R(1), date: IN, status: 'maintenance', booking_id: null }] });
        expect((await link()).others).toEqual([{ id: R(2), label: 'ST 2A' }]);
    });
    it('a guest is not a staff member', async () => {
        db = seed(1); db.tables.user_roles = [];
        expect((await link('stranger')).status).toBe(403);
    });
});

describe('the staff member who sent the link earns the booking', () => {
    it('credited only when the money is in, and once', async () => {
        db = seed(2);
        const l = await link();
        expect(l.code).toMatch(CODE_RE);
        expect(l.total).toBe(70000);
        await guest({ linkCode: l.code });
        const b = db.tables.bookings[0];
        expect(b.room_id).toBe(R(1));                      // the room that was promised
        expect(b.created_by).toBeNull();                   // still a website checkout until paid
        await pay(b);
        expect(db.tables.bookings[0]).toMatchObject({ status: 'paid', created_by: 'musa', booking_source: 'website' });
        const again = await pay(b);                        // webhook retry
        expect(again.alreadyPaid).toBe(true);
        expect(db.tables.booking_payments).toHaveLength(1);
        staff = { id: 'musa' };
        const mine = (await (await listLinks(new NextRequest(`http://localhost:3000/api/ops/booking-links?in=${IN}&out=${OUT}`))).json()).mine;
        expect(mine[0]).toMatchObject({ code: l.code, state: 'paid' });
    });
    it('remembered on the phone when the guest comes back another way; a made-up code credits nobody', async () => {
        db = seed(2);
        const l = await link();
        await guest({}, { cookie: `bk_link=${l.code}` });
        await pay(db.tables.bookings[0]);
        expect(db.tables.bookings[0].created_by).toBe('musa');
        await guest({ linkCode: 'zzzzzzzz' });
        const b = db.tables.bookings[1];
        await pay(b);
        expect(b.created_by).toBeNull();
        expect(b.status).toBe('paid');
    });
    it('a guest who paid too little or whose room was lost earns nobody anything', async () => {
        db = seed(1);
        const l = await link();
        await guest({ linkCode: l.code });
        const b = db.tables.bookings[0];
        const r = await confirmPaidBooking(db, { reference: b.paystack_reference, amountKobo: 100, currency: 'NGN' });
        expect(r.refundNeeded).toBe(true);
        expect(b.created_by).toBeNull();
    });
    it('paid after the 30 minutes, room already sold to another guest: refunded, never two guests', async () => {
        db = seed(1);
        await guest();
        const late = db.tables.bookings[0];
        late.expires_at = new Date(Date.now() - 60_000).toISOString();
        expect((await guest()).status).toBe(200);
        const second = db.tables.bookings[1];
        await pay(second);
        const r = await pay(late);
        expect(r.refundNeeded).toBe(true);
        expect(late.status).toBe('cancelled');
        expect(second.status).toBe('paid');
        for (const s of liveHolders().values()) expect([...s]).toEqual([second.id]);
    });
    it('the short link opens its own checkout page and remembers who sent it', async () => {
        db = seed(1);
        const l = await link();
        const open = (code: string) => openLink(new NextRequest(`http://localhost:3000/b/${code}`), { params: Promise.resolve({ code }) });
        const res = await open(l.code);
        expect(new URL(res.headers.get('location')!).pathname).toBe(`/book/${l.code}`);
        expect(res.cookies.get('bk_link')?.value).toBe(l.code);
        for (const bad of ['nope', 'zzzzzzzz', "a'b--;;;"]) expect(new URL((await open(bad)).headers.get('location')!).pathname).toBe('/rooms');
    });
    it('the checkout page books exactly the linked room and dates, even while other guests are paying', async () => {
        db = seed(3);
        const l = await link();
        // a stranger is paying for another room of the same kind: strangers are now capped
        expect((await guest({ roomId: R(2), roomTypeId: undefined })).status).toBe(200);
        expect((await guest({ roomId: R(3), roomTypeId: undefined })).status).toBe(429);
        // what /book/CODE sends: the exact room, the link's dates, the link code
        const res = await guest({ roomId: R(1), roomTypeId: undefined, linkCode: l.code, expectedTotal: 70000 });
        expect(res.status).toBe(200);
        const b = db.tables.bookings.find((x: any) => x.room_id === R(1))!;
        expect(b).toMatchObject({ check_in: IN, check_out: OUT, total_amount: 70000, status: 'pending' });
        await pay(b);
        expect(b.created_by).toBe('musa');
        // that room is gone now: the next guest on the same link is told, never given a second booking
        expect((await guest({ roomId: R(1), roomTypeId: undefined, linkCode: l.code })).status).toBe(409);
    });
    it('a link for tonight opens tonight for its own room and dates only', async () => {
        const TODAY = lagosToday(), TOMORROW = addDays(TODAY, 1);
        const tonight = (extra: Record<string, unknown>) => guest({ roomId: R(1), roomTypeId: undefined, checkIn: TODAY, checkOut: TOMORROW, ...extra });
        db = seed(3);
        // nobody books today on the website without a link
        const none = await tonight({});
        expect(none.status).toBe(400);
        expect((await none.json()).sameDay).toBe(true);
        const l = await link('musa', { checkIn: TODAY, checkOut: TOMORROW });
        expect(l.status).toBe(200);
        // the same link is not a pass for a longer stay, another room, or "any room of this kind"
        expect((await tonight({ linkCode: l.code, checkOut: addDays(TODAY, 4) })).status).toBe(400);
        expect((await tonight({ linkCode: l.code, roomId: R(2) })).status).toBe(400);
        expect(db.tables.bookings).toHaveLength(0);
        // the room and dates staff checked: goes through, in that room
        expect((await tonight({ linkCode: l.code, expectedTotal: 35000 })).status).toBe(200);
        expect(db.tables.bookings[0]).toMatchObject({ room_id: R(1), check_in: TODAY, check_out: TOMORROW });
        // that room is taken now: the link does not slide the next guest into a room nobody checked
        const next = await guest({ linkCode: l.code, checkIn: TODAY, checkOut: TOMORROW });
        expect(next.status).toBe(400);
        expect(db.tables.bookings).toHaveLength(1);
    });
    it('paid late with the first room gone, webhook and return page at the same moment: moved once, never cancelled', async () => {
        for (let i = 0; i < 20; i++) {
            db = seed(2);
            await guest({ roomId: R(1), roomTypeId: undefined });
            const late = db.tables.bookings[0];
            late.expires_at = new Date(Date.now() - 60_000).toISOString();
            // someone else takes and pays for the first room once the hold has run out
            expect((await guest({ roomId: R(1), roomTypeId: undefined })).status).toBe(200);
            await pay(db.tables.bookings[1]);
            const both = await Promise.all([pay(late), pay(late)]);
            expect(both.some(r => r.refundNeeded)).toBe(false);
            expect(late.status).toBe('paid');
            expect(late.room_id).toBe(R(2));
            expect(db.tables.booking_payments.filter((x: any) => x.booking_id === late.id)).toHaveLength(1);
            const mine = db.tables.availability.filter((c: any) => c.booking_id === late.id);
            expect(mine.map((c: any) => c.room_id)).toEqual([R(2), R(2)]);
            for (const set of liveHolders().values()) expect(set.size).toBe(1);
        }
    });
    it('links stop working after a week', async () => {
        db = seed(1);
        const l = await link();
        expect(await findLink(db, l.code)).toBeTruthy();
        db.tables.audit_log[0].at = new Date(Date.now() - 8 * 86_400_000).toISOString();
        expect(await findLink(db, l.code)).toBeNull();
    });
});

it('a room being paid for and booked later in the stay reads as booked', async () => {
    db = seed(1, {
        bookings: [{ id: 'h', status: 'pending', room_id: R(1), check_in: IN, check_out: OUT, expires_at: new Date(Date.now() + 60_000).toISOString() }, { id: 'p', status: 'paid', room_id: 'other', check_in: OUT, check_out: OUT }],
        availability: [{ id: '1', room_id: R(1), date: IN, status: 'held', booking_id: 'h' }, { id: '2', room_id: R(1), date: addDays(IN, 1), status: 'booked', booking_id: 'p' }],
    });
    expect((await roomStates(db, [R(1)], IN, OUT)).get(R(1))).toMatchObject({ free: false, why: 'booked' });
    expect(new Set(Array.from({ length: 200 }, newLinkCode)).size).toBe(200);
});

describe('the guest pays the Paystack fee', () => {
    it('adds just enough that we still receive the full room price, never more than the ₦2,000 cap', () => {
        expect(paystackFee(35000)).toBe(635);
        expect(paystackFee(70000)).toBe(1168);
        expect(paystackFee(500000)).toBe(2000);
        expect(paystackFee(0)).toBe(0);
        for (const price of [17500, 25000, 30000, 35000, 40000, 45000, 90000, 120000, 124000, 125000, 300000, 1150000]) {
            const charged = withFee(price);
            const paystackTakes = Math.min(charged * FEE_RATE + FEE_FLAT, FEE_CAP);
            expect(charged - paystackTakes).toBeGreaterThanOrEqual(price);        // we never lose money
            expect(charged - paystackTakes).toBeLessThan(price + 2);              // and the guest pays no more than the fee
        }
        expect(roomMoney(withFee(70000), 70000)).toEqual({ room: 70000, fee: 1168 });
        expect(roomMoney(70000, 70000)).toEqual({ room: 70000, fee: 0 });       // a link made before the fee
    });
    it('the checkout charges room + fee; the booking, ledger and commission count the room price only', async () => {
        db = seed(1);
        const l = await link();
        charged.length = 0;
        await guest({ linkCode: l.code });
        expect(charged).toEqual([withFee(70000) * 100]);
        const b = db.tables.bookings[0];
        expect(b.total_amount).toBe(70000);
        await confirmPaidBooking(db, { reference: b.paystack_reference, amountKobo: withFee(70000) * 100, currency: 'NGN' });
        expect(b).toMatchObject({ status: 'paid', created_by: 'musa', total_amount: 70000 });
        expect(db.tables.booking_payments.map((p: any) => p.amount)).toEqual([70000]);
        expect(db.tables.booking_payments[0].note).toMatch(/₦1,168 Paystack fee/);
        expect(db.tables.transactions[0].amount).toBe(withFee(70000));          // the real money Paystack took
        expect(b.notes || '').not.toMatch(/OVERPAID|PART-PAID/);
    });
    it('a guest who pays the fee but short on the room is not confirmed', async () => {
        db = seed(1);
        await guest();
        const b = db.tables.bookings[0];
        const r = await confirmPaidBooking(db, { reference: b.paystack_reference, amountKobo: (withFee(70000) - 5000) * 100, currency: 'NGN' });
        expect(r.refundNeeded).toBe(true);
        expect(db.tables.availability).toHaveLength(0);
    });
});
