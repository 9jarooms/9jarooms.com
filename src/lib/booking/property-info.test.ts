/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { fakeDb } from './fake-db';
import { lagosToday } from './hold';
import { addDays } from './limits';

// the console's Property info page: the caretaker guests get, each room's state tonight, admin-only edits
let db: any;
let staff: { id: string } | null = null;
vi.mock('@/lib/supabase/server', () => ({
    createAdminClient: () => db,
    createServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: staff }, error: null }) } }),
}));
import { GET, PUT } from '@/app/api/crm/property-info/route';

const P1 = '11111111-1111-4111-8111-111111111111', P2 = '22222222-2222-4222-8222-222222222222', T = '33333333-3333-4333-8333-333333333333';
const R = (n: number) => `44444444-4444-4444-8444-44444444444${n}`;
const today = lagosToday();
const seed = () => fakeDb({
    properties: [
        { id: P1, name: 'Area 2 - Oyo Street', area: 'Area 2 Garki', address: '6 Oyo Street', is_active: true, is_deleted: false, merged_into: null, check_in_time: '2:00 PM', check_out_time: '11:00 AM', minimum_stay: null, discount_rules: [{ min_nights: 7, discount_percent: 10 }, { min_nights: 30, fixed_total: 650000 }], house_rules: null, check_in_instructions: null },
        { id: P2, name: 'Studio in Wuye', area: 'Wuye', address: '', is_active: false, is_deleted: false, merged_into: null, check_in_time: '2:00 PM', check_out_time: '11:00 AM', minimum_stay: 2, discount_rules: null, house_rules: 'No pets', check_in_instructions: null },
    ],
    room_types: [{ id: T, property_id: P1, name: 'Studio Garki', price_per_night: 35000, is_active: true }],
    rooms: [
        { id: R(1), unit_code: 'ST7', name: 'r', property_id: P1, room_type_id: T, is_active: true },
        { id: R(2), unit_code: 'ST8', name: 'r', property_id: P1, room_type_id: T, is_active: true },
        { id: R(3), unit_code: 'ST10', name: 'r', property_id: P1, room_type_id: T, is_active: true },
        { id: R(4), unit_code: 'C1_A', name: 'r', property_id: P2, room_type_id: null, price_per_night: 40000, is_active: true },
    ],
    site_settings: [
        { key: 'website_rooms', value: { roomIds: [R(1)] } },
        { key: 'contact_whatsapp', value: '09111101012' },
        { key: 'caretaker_contacts', value: { note: 'keep me', byArea: { Wuye: { name: 'Chijoke', phone: '08065765464' } }, byProperty: { [P1]: { name: 'Emmanuel', phone: '07047749800' } } } },
    ],
    user_roles: [{ user_id: 'boss', role: 'admin' }, { user_id: 'ada', role: 'customer_rep' }],
    bookings: [{ id: 'b1', room_id: R(2), guest_name: 'Abdul', check_in: addDays(today, -3), check_out: addDays(today, -1), status: 'checked_in' }],
    availability: [{ room_id: R(3), date: today, status: 'maintenance', booking_id: null }],
    audit_log: [], booking_rooms: [], price_overrides: [],
});
const put = (body: unknown) => PUT(new NextRequest('http://localhost/api/crm/property-info', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

describe('property info', () => {
    it('shows each building with its caretaker, rooms and what they are doing tonight', async () => {
        db = seed(); staff = { id: 'ada' };
        const j = await (await GET()).json();
        expect(j.canEdit).toBe(false);
        const [oyo, wuye] = j.buildings;
        expect(oyo.name).toBe('Area 2 - Oyo Street');                       // live buildings first
        expect(oyo.caretaker).toEqual({ name: 'Emmanuel', phone: '07047749800', from: 'property' });
        expect(wuye.caretaker).toMatchObject({ name: 'Chijoke', from: 'area' });
        expect(oyo.rooms.map((r: any) => r.code)).toEqual(['ST7', 'ST8', 'ST10']);
        const [st7, st8, st10] = oyo.rooms;
        expect(st7).toMatchObject({ website: true, status: 'free', price: 35000 });
        expect(st8).toMatchObject({ status: 'guest', guest: { name: 'Abdul', overdue: true, leavingToday: false } });   // not checked out yet
        expect(st10.status).toBe('blocked');
        expect(oyo.discounts).toEqual([{ text: '7+ nights: 10% off', applied: true }, { text: '30+ nights: ₦650,000 for the stay', applied: false }]);
        expect(wuye).toMatchObject({ live: false, minimumStay: 2, houseRules: 'No pets', address: '' });
        expect(wuye.rooms[0].price).toBe(40000);
    });
    it('only an admin changes a caretaker; the other contacts are kept', async () => {
        db = seed(); staff = { id: 'ada' };
        expect((await put({ propertyId: P2, name: 'Grace', phone: '0803 123 4567' })).status).toBe(403);
        staff = null;
        expect((await put({ propertyId: P2, name: 'Grace', phone: '0803 123 4567' })).status).toBe(401);
        staff = { id: 'boss' };
        expect((await put({ propertyId: P2, name: 'Grace', phone: '123' })).status).toBe(400);
        expect((await put({ propertyId: P2, name: 'Grace', phone: '0803 123 4567' })).status).toBe(200);
        const v = db.tables.site_settings.find((s: any) => s.key === 'caretaker_contacts').value;
        expect(v.byProperty[P2]).toEqual({ name: 'Grace', phone: '0803 123 4567' });
        expect(v.byProperty[P1].name).toBe('Emmanuel');
        expect(v.byArea.Wuye.name).toBe('Chijoke');
        expect(v.note).toBe('keep me');
        expect(db.tables.audit_log.at(-1)).toMatchObject({ action: 'caretaker_contact_changed', actor: 'boss' });
        const j = await (await GET()).json();
        expect(j.buildings[1].caretaker).toMatchObject({ name: 'Grace', from: 'property' });
    });
});
