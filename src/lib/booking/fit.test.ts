/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { fakeDb } from './fake-db';

// which free room a stay goes into: the one it fits tightest (owner, 22 Dec 2026)
let db: any;
vi.mock('@/lib/supabase/server', () => ({
    createAdminClient: () => db,
    createSessionClient: async () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }),
    createServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: null }, error: null }) } }),
}));
let refs = 0;
vi.mock('@/lib/paystack', () => ({
    generateReference: () => `9JR-FIT-${++refs}`,
    initializePayment: async (x: any) => ({ data: { access_code: 'a', authorization_url: `https://pay/${x.reference}` } }),
}));
vi.mock('@/lib/push', () => ({ pushToAdmins: vi.fn(async () => null), pushToStaff: vi.fn(async () => null), pushBooking: vi.fn(async () => null), pushToUser: vi.fn(async () => null), pushPayment: vi.fn(async () => null) }));
vi.mock('@/lib/booking/notify-caretakers', () => ({ notifyCaretakersHold: async () => null }));
vi.mock('@/lib/staff-names', () => ({ staffDirectory: async () => ({ roles: [], byId: new Map() }), displayName: () => 'Musa' }));

import { POST as book } from '@/app/api/bookings/route';
import { fitGap, sortByFit, tightestFirst, FIT_HORIZON } from './fit';
import { lagosToday, stayDates } from './hold';
import { addDays } from './limits';

const P = '11111111-1111-4111-8111-111111111111', T = '22222222-2222-4222-8222-222222222222';
const R = (n: number) => `33333333-3333-4333-8333-33333333333${n}`;
const TODAY = lagosToday();
const day = (n: number) => addDays(TODAY, n);
const IN = day(5), OUT = day(7);

// a confirmed stay already in a room, with its calendar nights
function stay(id: string, room: number, from: string, to: string, status = 'confirmed') {
    return {
        booking: { id, room_id: R(room), property_id: P, room_type_id: T, status, check_in: from, check_out: to, guest_name: 'In house', guest_phone: '08030000000', total_amount: 1 },
        nights: stayDates(from, to).map(date => ({ id: `${id}-${date}`, room_id: R(room), date, status: 'booked', booking_id: id })),
    };
}
function seed(rooms: number, stays: ReturnType<typeof stay>[] = [], extraNights: any[] = []) {
    return fakeDb({
        properties: [{ id: P, name: 'Area 3', area: 'Garki', address: '1 Test Street', is_active: true, is_deleted: false, discount_rules: null, minimum_stay: null }],
        room_types: [{ id: T, property_id: P, name: 'Studio', price_per_night: 35000, is_active: true }],
        rooms: Array.from({ length: rooms }, (_, i) => ({ id: R(i + 1), unit_code: `ST ${i + 1}A`, name: 'r', property_id: P, room_type_id: T, is_active: true })),
        site_settings: [{ key: 'website_rooms', value: { roomIds: Array.from({ length: rooms }, (_, i) => R(i + 1)) } }, { key: 'online_booking', value: { enabled: true } }],
        user_roles: [],
        availability: [...stays.flatMap(s => s.nights), ...extraNights], bookings: stays.map(s => s.booking),
        booking_rooms: [], booking_payments: [], transactions: [], audit_log: [], price_overrides: [],
    });
}
let guestNo = 0;
function guest(extra: Record<string, unknown> = {}) {
    const n = ++guestNo;
    return book(new NextRequest('http://localhost:3000/api/bookings', {
        method: 'POST',
        body: JSON.stringify({ propertyId: P, roomTypeId: T, guestName: `Guest ${n}`, guestPhone: `0805${String(1000000 + n)}`, guestEmail: `f${n}@x.com`, checkIn: IN, checkOut: OUT, ...extra }),
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.${n % 250}.1` },
    }));
}
const roomOf = (id: string) => db.tables.bookings.find((b: any) => b.id === id)?.room_id;
const newest = () => db.tables.bookings.filter((b: any) => b.status === 'pending').at(-1);

beforeEach(() => { db = null; });

describe('how tight a stay fits a room', () => {
    const none = new Set<string>();
    it('an empty room counts the free nights back to today and a month ahead', () => {
        expect(fitGap(none, IN, OUT, TODAY)).toBe(5 + FIT_HORIZON);
    });
    it('a stay that ends the day the next guest arrives leaves nothing after it', () => {
        expect(fitGap(new Set([OUT]), IN, OUT, TODAY)).toBe(5);
    });
    it('a stay that starts the day the last guest leaves leaves nothing before it', () => {
        expect(fitGap(new Set([day(4)]), IN, OUT, TODAY)).toBe(FIT_HORIZON);
    });
    it('a gap filled exactly scores zero', () => {
        expect(fitGap(new Set([day(4), OUT]), IN, OUT, TODAY)).toBe(0);
    });
    it('nights that have passed are not counted as a gap', () => {
        expect(fitGap(none, TODAY, day(1), TODAY)).toBe(FIT_HORIZON);
        expect(fitGap(none, day(1), day(2), TODAY)).toBe(1 + FIT_HORIZON);
    });
    it('tightest room first, and rooms that tie keep their order', () => {
        const units = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
        const taken = new Map([['b', new Set([day(9)])], ['c', new Set([OUT])]]);
        expect(sortByFit(units, taken, IN, OUT, TODAY).map(u => u.id)).toEqual(['c', 'b', 'a', 'd']);
    });
});

describe('ordering the free rooms from the calendar', () => {
    it('one room, or none, comes back as it is without a read', async () => {
        db = { from: () => { throw new Error('should not read'); } };
        expect(await tightestFirst(db, [{ id: R(1) }], IN, OUT)).toEqual([{ id: R(1) }]);
        expect(await tightestFirst(db, [], IN, OUT)).toEqual([]);
    });
    it('reads bookings and blocks around the stay', async () => {
        db = seed(4, [stay('later', 2, OUT, day(9))], [
            { id: 'blk', room_id: R(3), date: day(8), status: 'maintenance', booking_id: null },
        ]);
        const order = await tightestFirst(db, [1, 2, 3, 4].map(n => ({ id: R(n) })), IN, OUT);
        expect(order.map(u => u.id)).toEqual([R(2), R(3), R(1), R(4)]);
    });
    it('a booking whose calendar nights went missing still counts', async () => {
        const s = stay('lost', 3, OUT, day(10));
        db = seed(3, [{ booking: s.booking, nights: [] }]);
        expect((await tightestFirst(db, [1, 2, 3].map(n => ({ id: R(n) })), IN, OUT))[0].id).toBe(R(3));
    });
    it('a cancelled booking next to the stay is not a neighbour', async () => {
        const gone = stay('gone', 2, OUT, day(9), 'cancelled');
        db = seed(2, [gone]);
        expect((await tightestFirst(db, [1, 2].map(n => ({ id: R(n) })), IN, OUT)).map(u => u.id)).toEqual([R(1), R(2)]);
    });
    it('an unpaid checkout next to the stay, live or run out, is not a neighbour', async () => {
        const hold = (id: string, room: number, mins: number) => {
            const s = stay(id, room, OUT, day(9), 'pending');
            return { booking: { ...s.booking, expires_at: new Date(Date.now() + mins * 60_000).toISOString() }, nights: s.nights.map(n => ({ ...n, status: 'held' })) };
        };
        db = seed(3, [hold('live', 2, 8), hold('dead', 3, -8)]);
        expect((await tightestFirst(db, [1, 2, 3].map(n => ({ id: R(n) })), IN, OUT)).map(u => u.id)).toEqual([R(1), R(2), R(3)]);
    });
    it('a guest due out today who is still checked in is a neighbour for tonight', async () => {
        const leaving = stay('leaving', 2, day(-3), TODAY, 'checked_in');
        db = seed(2, [leaving]);
        // room 2 has someone in it tonight, so a stay from tomorrow starts right behind them
        expect((await tightestFirst(db, [1, 2].map(n => ({ id: R(n) })), day(1), day(3)))[0].id).toBe(R(2));
    });
    it('a room whose guest is days past check-out and still marked inside goes last', async () => {
        const late = stay('late', 1, day(-5), day(-2), 'checked_in');
        // room 1 would be the tightest fit (a guest arrives right after), but nobody has checked its last guest out
        db = seed(3, [{ booking: late.booking, nights: [] }, stay('next', 1, OUT, day(9)), stay('far', 2, day(15), day(16))]);
        expect((await tightestFirst(db, [1, 2, 3].map(n => ({ id: R(n) })), IN, OUT)).map(u => u.id)).toEqual([R(2), R(3), R(1)]);
    });
    it('if the calendar cannot be read the rooms keep their order and nothing throws', async () => {
        db = seed(3);
        const real = db.from;
        db.from = (name: string) => { if (name === 'availability') throw new Error('down'); return real(name); };
        const units = [1, 2, 3].map(n => ({ id: R(n) }));
        expect(await tightestFirst(db, units, IN, OUT)).toEqual(units);
    });
});

describe('a website booking goes where it fits tightest', () => {
    it('into the gap before another guest arrives, not the wide-open rooms', async () => {
        for (let i = 0; i < 15; i++) {
            db = seed(4, [stay('next', 3, OUT, day(10))]);
            const res = await guest();
            expect(res.status).toBe(200);
            expect(newest().room_id).toBe(R(3));
        }
    });
    it('the room with the fewest empty nights around the stay, counting both sides', async () => {
        db = seed(4, [stay('prev', 4, day(1), IN), stay('far', 2, day(20), day(22))]);
        expect((await guest()).status).toBe(200);
        // room 4: nothing before, a month after. Room 2: 5 nights before, 13 after. Rooms 1 and 3: wide open.
        expect(newest().room_id).toBe(R(2));
    });
    it('a long stay still gets a room that is free for all of it', async () => {
        db = seed(3, [stay('a', 1, day(8), day(9)), stay('b', 2, day(12), day(13))]);
        const res = await guest({ checkIn: day(2), checkOut: day(16) });
        expect(res.status).toBe(200);
        expect(newest().room_id).toBe(R(3));
    });
    it('two guests at the same moment for the same gap: both get a room, never the same one', async () => {
        for (let i = 0; i < 25; i++) {
            db = seed(4, [stay('next', 3, OUT, day(10))]);
            const r = await Promise.all([guest(), guest()]);
            expect(r.map(x => x.status)).toEqual([200, 200]);
            const live = db.tables.bookings.filter((b: any) => b.status === 'pending');
            expect(live).toHaveLength(2);
            expect(new Set(live.map((b: any) => b.room_id)).size).toBe(2);
            expect(live.some((b: any) => b.room_id === R(3))).toBe(true);
            // one holder per room and night
            const by = new Map<string, Set<string>>();
            for (const c of db.tables.availability) { const k = `${c.room_id}|${c.date}`; by.set(k, (by.get(k) || new Set()).add(c.booking_id)); }
            for (const s of by.values()) expect(s.size).toBe(1);
        }
    });
    it('a second guest a moment later is given the next room, never turned away while rooms are free', async () => {
        const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
        for (const gap of [1, 3, 6, 10, 15, 20, 30, 40]) for (let i = 0; i < 4; i++) {
            db = seed(6, [stay('next', 3, OUT, day(10))]);
            const r = await Promise.all([guest(), wait(gap).then(() => guest())]);
            expect(r.map(x => x.status)).toEqual([200, 200]);
            const live = db.tables.bookings.filter((b: any) => b.status === 'pending');
            expect(new Set(live.map((b: any) => b.room_id)).size).toBe(2);
        }
    });
    it('the next guest for the same dates gets the next tightest room', async () => {
        db = seed(4, [stay('next', 3, OUT, day(10)), stay('soon', 1, day(9), day(11))]);
        await guest();
        expect(roomOf(newest().id)).toBe(R(3));
        await guest();
        expect(roomOf(newest().id)).toBe(R(1));
    });
});
