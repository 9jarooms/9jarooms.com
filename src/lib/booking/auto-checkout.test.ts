import { describe, it, expect } from 'vitest';
import { checkoutMinutes, lagosMinutesNow, dueNow } from './auto-checkout';

describe('automatic check-out for website rooms', () => {
    it('reads the building check-out time', () => {
        expect(checkoutMinutes('11:00 AM')).toBe(660);
        expect(checkoutMinutes('11am')).toBe(660);
        expect(checkoutMinutes('12 noon')).toBe(720);
        expect(checkoutMinutes('12:00 PM')).toBe(720);
        expect(checkoutMinutes('1:30 pm')).toBe(810);
        expect(checkoutMinutes('10:00')).toBe(600);
        expect(checkoutMinutes('')).toBe(660);
        expect(checkoutMinutes(null)).toBe(660);
        expect(checkoutMinutes('whenever')).toBe(660);
    });
    it('uses Lagos time', () => {
        expect(lagosMinutesNow(new Date('2026-12-18T10:00:00Z'))).toBe(660);   // 11:00 in Lagos
        expect(lagosMinutesNow(new Date('2026-12-18T23:30:00Z'))).toBe(30);
    });
    it('checks out only website-room guests, only after check-out time', () => {
        const row = (id: string, room: string, time = '11:00 AM') => ({ id, room_id: room, property_id: 'p', guest_name: id, check_out: '2026-12-18', property: { name: 'X', check_out_time: time }, room: { unit_code: room } });
        const web = new Set(['web1', 'web2']);
        const rows = [row('a', 'web1'), row('b', 'staff1'), row('c', 'web2', '12:00 PM'), row('d', 'staff2')];
        const multi = new Map([['d', ['staff2', 'web2']]]);     // a booking on two rooms, one of them on the website
        expect(dueNow(rows, web, multi, 10 * 60 + 59).map(b => b.id)).toEqual([]);
        expect(dueNow(rows, web, multi, 11 * 60).map(b => b.id)).toEqual(['a', 'd']);
        expect(dueNow(rows, web, multi, 12 * 60).map(b => b.id)).toEqual(['a', 'c', 'd']);
    });
});
