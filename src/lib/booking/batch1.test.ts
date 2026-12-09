import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/push', () => ({ pushToAdmins: vi.fn(), pushPayment: vi.fn() }));
vi.mock('@/lib/staff-names', () => ({ displayName: () => 'x' }));

import { statusChangeRefused, checkTransferReference } from './crm-ops';
import { findClashes } from './conflicts';

// A tiny stand-in for the Supabase query builder: in / eq / gte / lt / ilike / range / limit, all read-only.
function fakeDb(tables: Record<string, any[]>) {
    const like = (v: string, pattern: string) => {
        const re = new RegExp('^' + pattern.replace(/\\([%_\\])|([%_])|([.*+?^${}()|[\]])/g, (_m, esc, wild, meta) =>
            esc ? `\\${esc}` : wild === '%' ? '.*' : wild === '_' ? '.' : `\\${meta}`) + '$', 'i');
        return re.test(v);
    };
    return {
        from(table: string) {
            let rows = [...(tables[table] || [])];
            const q: any = {
                select: () => q,
                in: (c: string, vals: any[]) => { rows = rows.filter(r => vals.includes(r[c])); return q; },
                eq: (c: string, v: any) => { rows = rows.filter(r => r[c] === v); return q; },
                gte: (c: string, v: any) => { rows = rows.filter(r => r[c] >= v); return q; },
                lt: (c: string, v: any) => { rows = rows.filter(r => r[c] < v); return q; },
                gt: (c: string, v: any) => { rows = rows.filter(r => r[c] > v); return q; },
                ilike: (c: string, p: string) => { rows = rows.filter(r => r[c] && like(r[c], p)); return q; },
                or: () => q, order: () => q,
                limit: (n: number) => { rows = rows.slice(0, n); return q; },
                range: (a: number, b: number) => { rows = rows.slice(a, b + 1); return q; },
                then: (res: any) => res({ data: rows, error: null }),
            };
            return q;
        },
    } as any;
}

describe('status changes staff may make (B2-02)', () => {
    const today = '2026-12-10';
    it('lets normal flows through', () => {
        expect(statusChangeRefused({ status: 'confirmed', check_in: today }, 'checked_in', 'customer_rep', today)).toBeNull();
        expect(statusChangeRefused({ status: 'checked_in', check_in: today }, 'completed', 'caretaker', today)).toBeNull();
        expect(statusChangeRefused({ status: 'pending', check_in: today }, 'cancelled', 'caretaker', today)).toBeNull();
        expect(statusChangeRefused({ status: 'cancelled', check_in: today }, 'confirmed', 'customer_rep', today)).toBeNull();
        expect(statusChangeRefused({ status: 'confirmed', check_in: '2026-12-09' }, 'no_show', 'customer_rep', today)).toBeNull();
    });
    it('refuses checking out a guest who never checked in', () => {
        expect(statusChangeRefused({ status: 'confirmed', check_in: '2026-12-20' }, 'completed', 'customer_rep', today)).toMatch(/checked in can be checked out/);
    });
    it('refuses cancelling a guest who is in the room', () => {
        expect(statusChangeRefused({ status: 'checked_in', check_in: today }, 'cancelled', 'customer_rep', today)).toMatch(/Check them out instead/);
    });
    it('refuses turning a cancelled booking into a completed stay', () => {
        expect(statusChangeRefused({ status: 'cancelled', check_in: today }, 'completed', 'customer_rep', today)).not.toBeNull();
    });
    it('refuses a no-show before the guest is due, even for an admin', () => {
        expect(statusChangeRefused({ status: 'confirmed', check_in: '2026-12-20' }, 'no_show', 'admin', today)).toMatch(/not due/);
    });
    it('lets an admin correct a wrong check-in', () => {
        expect(statusChangeRefused({ status: 'checked_in', check_in: today }, 'cancelled', 'admin', today)).toBeNull();
    });
});

describe('transfer references (A2-03)', () => {
    const db = fakeDb({ booking_payments: [{ booking_id: 'b1', reference: '000013241209101530123456789012', booking: { guest_name: 'Ada' } }] });
    it('needs a reference for a bank transfer', async () => {
        expect((await checkTransferReference(db, 'Bank Transfer', '', 35000)).error).toMatch(/reference/);
        expect((await checkTransferReference(db, 'Bank Transfer', 'abc', 35000)).error).toMatch(/reference/);
    });
    it('does not need one for cash', async () => {
        expect((await checkTransferReference(db, 'Cash', '', 35000)).error).toBeUndefined();
    });
    it('catches the same transfer however it is typed', async () => {
        const r = await checkTransferReference(db, 'Bank Transfer', '0000-1324 1209 1015 3012 3456 7890 12', 35000, 'b2');
        expect(r.status).toBe(409); expect(r.error).toMatch(/Ada/);
    });
    it('catches the same transfer with characters missing at the front', async () => {
        expect((await checkTransferReference(db, 'Bank Transfer', '30123456789012', 35000, 'b2')).status).toBe(409);
    });
    it('accepts a new transfer', async () => {
        const r = await checkTransferReference(db, 'Bank Transfer', '000013241209101530999999999999', 35000, 'b2');
        expect(r.error).toBeUndefined(); expect(r.reference).toBe('000013241209101530999999999999');
    });
});

describe('double-booking watch (B1)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-10T08:00:00Z')); });   // 9am in Lagos
    afterEach(() => vi.useRealTimers());
    const room = { id: 'r3', unit_code: 'R3', name: 'R3', property_id: 'p1' };

    it('finds two guests on one room-night', async () => {
        const db = fakeDb({
            bookings: [
                { id: 'a', guest_name: 'Ada', status: 'confirmed', room_id: 'r3', property_id: 'p1', check_in: '2026-12-12', check_out: '2026-12-14' },
                { id: 'b', guest_name: 'Bayo', status: 'confirmed', room_id: 'r3', property_id: 'p1', check_in: '2026-12-13', check_out: '2026-12-15' },
            ],
            booking_rooms: [], rooms: [room],
            availability: [
                { booking_id: 'a', room_id: 'r3', date: '2026-12-12' }, { booking_id: 'a', room_id: 'r3', date: '2026-12-13' },
                { booking_id: 'b', room_id: 'r3', date: '2026-12-14' },
            ],
        });
        const cs = await findClashes(db);
        expect(cs).toHaveLength(1);
        expect(cs[0]).toMatchObject({ kind: 'two_guests', code: 'R3', date: '2026-12-13', nights: 1 });
    });

    it('finds a paid booking whose nights are not held', async () => {
        const db = fakeDb({
            bookings: [{ id: 'a', guest_name: 'Ada', status: 'confirmed', room_id: 'r3', property_id: 'p1', check_in: '2026-12-12', check_out: '2026-12-14' }],
            booking_rooms: [], rooms: [room], availability: [{ booking_id: 'a', room_id: 'r3', date: '2026-12-12' }],
        });
        const cs = await findClashes(db);
        expect(cs).toEqual([expect.objectContaining({ kind: 'not_held', date: '2026-12-13', nights: 1 })]);
    });

    it('does not flag a normal check-out morning', async () => {
        const db = fakeDb({
            bookings: [
                { id: 'a', guest_name: 'Ada', status: 'checked_in', room_id: 'r3', property_id: 'p1', check_in: '2026-12-08', check_out: '2026-12-10' },
                { id: 'b', guest_name: 'Bayo', status: 'confirmed', room_id: 'r3', property_id: 'p1', check_in: '2026-12-10', check_out: '2026-12-11' },
            ],
            booking_rooms: [], rooms: [room], availability: [{ booking_id: 'b', room_id: 'r3', date: '2026-12-10' }],
        });
        expect(await findClashes(db)).toEqual([]);
    });

    it('does not call a late check-out tap a double booking', async () => {
        vi.setSystemTime(new Date('2026-12-10T13:30:00Z'));   // 2:30pm in Lagos
        const db = fakeDb({
            bookings: [
                { id: 'a', guest_name: 'Ada', status: 'checked_in', room_id: 'r3', property_id: 'p1', check_in: '2026-12-08', check_out: '2026-12-10' },
                { id: 'b', guest_name: 'Bayo', status: 'confirmed', room_id: 'r3', property_id: 'p1', check_in: '2026-12-10', check_out: '2026-12-11' },
            ],
            booking_rooms: [], rooms: [room], availability: [{ booking_id: 'b', room_id: 'r3', date: '2026-12-10' }],
        });
        expect(await findClashes(db)).toEqual([]);
    });

    it('ignores an unpaid hold that has run out', async () => {
        const db = fakeDb({
            bookings: [
                { id: 'a', guest_name: 'Ada', status: 'confirmed', room_id: 'r3', property_id: 'p1', check_in: '2026-12-12', check_out: '2026-12-13' },
                { id: 'h', guest_name: 'Web', status: 'pending', expires_at: '2026-12-10T07:00:00Z', room_id: 'r3', property_id: 'p1', check_in: '2026-12-12', check_out: '2026-12-13' },
            ],
            booking_rooms: [], rooms: [room], availability: [{ booking_id: 'a', room_id: 'r3', date: '2026-12-12' }],
        });
        expect(await findClashes(db)).toEqual([]);
    });
});
