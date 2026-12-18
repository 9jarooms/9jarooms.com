import { describe, it, expect } from 'vitest';
import { guestEmailHtml, guestEmailText, caretakerFor, STANDARD_RULES } from './guest-email';
import { cleanTypeName, publicTitle, publicPropertyName, publicDescription } from '@/lib/public-names';

const booking = (over: any = {}) => ({
    guest_name: 'Amaka Obi', paystack_reference: '9JR-K7M4Q2XW', total_amount: 70000, paid_so_far: 70000, nights: 2,
    check_in: '2026-12-20', check_out: '2026-12-22',
    room: { unit_code: 'ST3', name: 'ST3' }, room_type: { name: 'Studio Garki' },
    property: { id: 'p-oyo', name: 'Area 2 - Oyo Street', area: 'Area 2 Garki', city: 'Abuja', address: '6 Oyo Street, Garki Area 2',
        check_in_time: '2:00 PM', check_out_time: '11:00 AM', house_rules: '', check_in_instructions: '' },
    ...over,
});
const settings = (rows: Record<string, any>) => ({
    from: () => ({ select: () => ({ in: async () => ({ data: Object.entries(rows).map(([key, value]) => ({ key, value })) }) }) }),
});
const E = { name: 'Emmanuel', phone: '07047749800' };

describe('names guests see', () => {
    it('drops the area from a room type name', () => {
        expect(cleanTypeName('Studio Garki', 'Area 2 Garki')).toBe('Studio');
        expect(cleanTypeName('Studio Garki', 'Garki')).toBe('Studio');
        expect(cleanTypeName('Studio Room (Wuye)', 'Wuye')).toBe('Studio Room');
        expect(cleanTypeName('Single Room Wuse 2', 'Wuse 2')).toBe('Single Room');
        expect(cleanTypeName('Room with No Balcony', 'Kaura')).toBe('Room with No Balcony');
        expect(cleanTypeName('Garki', 'Garki')).toBe('Garki');   // never an empty name
    });
    it('titles a group by type and area', () => {
        expect(publicTitle('Studio Garki', 'Area 2 Garki')).toBe('Studio in Area 2 Garki');
        expect(publicTitle('Studio Garki', 'Area 3 Garki')).toBe('Studio in Area 3 Garki');
        expect(publicTitle('Studio Room (Wuye)', 'Wuye')).toBe('Studio Room in Wuye');
        expect(publicTitle('Single Room Wuse 2', 'Wuse 2')).toBe('Single Room in Wuse 2');
        expect(publicTitle('Room with No Balcony', 'Kaura')).toBe('Room with No Balcony in Kaura');
    });
    it('names a listing by its area, never the street', () => {
        expect(publicPropertyName({ name: 'Area 2 - Oyo Street', area: 'Area 2 Garki' })).toBe('Area 2 Garki');
        expect(publicPropertyName({ name: 'Area 2 - Ikeja Close', area: 'Area 2 Garki' })).toBe('Area 2 Garki');
        expect(publicPropertyName({ name: 'Area 3', area: 'Area 3 Garki' })).toBe('Area 3 Garki');
        expect(publicPropertyName({ name: 'Wuse 2 Rooms', area: 'Wuse 2' })).toBe('Wuse 2');
        expect(publicPropertyName({ name: 'Studio in Wuye', area: 'Wuye' })).toBe('Studio in Wuye');
        expect(publicPropertyName({ name: 'Single Room in Kaura', area: 'Kaura' })).toBe('Single Room in Kaura');
        expect(publicPropertyName({ name: 'Room in Oyo Street', area: 'Garki' })).toBe('Garki');
    });
    it('never shows the team\'s own notes', () => {
        expect(publicDescription('Placeholder created 2026-09-08 from the occupancy log so existing stays can be tracked. Rename, add photos and set prices before making it live.')).toBeNull();
        expect(publicDescription('')).toBeNull();
        expect(publicDescription('Comfortable, fully-serviced single room')).toBe('Comfortable, fully-serviced single room');
    });
});

describe('the caretaker a guest calls', () => {
    it('is the one set for the listing, then the area, then the office', async () => {
        const rows = { caretaker_contacts: { byProperty: { 'p-oyo': E }, byArea: { Wuye: { name: 'Chijoke', phone: '08065765464' } } }, contact_phone: '09067779344' };
        expect(await caretakerFor(settings(rows), { id: 'p-oyo', area: 'Area 2 Garki' })).toEqual(E);
        expect((await caretakerFor(settings(rows), { id: 'other', area: 'wuye ' }))?.name).toBe('Chijoke');
        expect(await caretakerFor(settings(rows), { id: 'other', area: 'Maitama' })).toEqual({ name: '9jaRooms', phone: '09067779344' });
        expect(await caretakerFor(settings({}), { id: 'p-oyo', area: 'Garki' })).toBeNull();
    });
    it('never breaks the email when settings cannot be read', async () => {
        expect(await caretakerFor({ from: () => { throw new Error('down'); } }, { id: 'p-oyo' })).toBeNull();
    });
});

describe('the confirmation email', () => {
    it('has the room, the address, the caretaker, the times and the rules', () => {
        const html = guestEmailHtml(booking(), E);
        expect(html).toContain('Hi Amaka, your room in');
        expect(html).toContain('>Area 2 Garki</span> is booked and paid for.');
        expect(html).toContain('Studio · ST3');
        expect(html).toContain('Studio in Area 2 Garki · Room ST3');
        expect(html).toContain('6 Oyo Street, Garki Area 2, Abuja');
        expect(html).toContain('2 nights');
        expect(html).toContain('Emmanuel · 0704 774 9800');
        expect(html).toContain('href="tel:+2347047749800"');
        expect(html).toContain('href="https://wa.me/2347047749800"');
        expect(html).toContain('from 2:00 PM');
        expect(html).toContain('by 11:00 AM');
        for (const r of STANDARD_RULES) expect(html).toContain(r);
        expect(html).toContain('₦70,000');
        expect(html).not.toContain('Area 2 - Oyo Street');   // the building label stays with the team
        expect(html).not.toContain('undefined');
        expect(html).not.toContain('null');
    });
    it('uses a listing\'s own rules and arrival notes when it has them', () => {
        const b = booking();
        b.property.house_rules = 'No pets.\nNo cooking after midnight.';
        b.property.check_in_instructions = 'Gate code is with the caretaker.';
        const html = guestEmailHtml(b, E);
        expect(html).toContain('No pets.');
        expect(html).toContain('Gate code is with the caretaker.');
        expect(html).not.toContain(STANDARD_RULES[0]);
    });
    it('still reads well with no caretaker, and with only the office line', () => {
        const none = guestEmailHtml(booking(), null);
        expect(none).not.toContain('Your caretaker');
        expect(none).toContain('Message us before you set off');
        const office = guestEmailHtml(booking(), { name: '9jaRooms', phone: '09067779344' });
        expect(office).toContain('Contact us');
        expect(office).not.toContain('Your caretaker');
    });
    it('names a room that is its own type once, by its unit', () => {
        const html = guestEmailHtml(booking({ room: { unit_code: 'ST1' }, room_type: { name: 'ST1' } }), E);
        expect(html).toContain('>ST1</td>');
        expect(html).not.toContain('ST1 · ST1');
        expect(html).toContain('>Area 2 Garki · Room ST1</p>');
    });
    it('ignores an area field that is not a place', () => {
        const b = booking(); b.property.area = 'WiFi, Air Conditioning, Generator / Solar Power, TV'; b.property.name = 'Executive Room';
        const html = guestEmailHtml(b, E);
        expect(html).not.toContain('WiFi');
        expect(html).toContain('>Executive Room</span> is booked and paid for.');
    });
    it('says the address is coming when the listing has none', () => {
        const b = booking(); b.property.address = '';
        expect(guestEmailHtml(b, E)).toContain('We will send you the exact address on WhatsApp shortly, or call Emmanuel below.');
    });
    it('looks the same in every mail app (Yahoo blew up bold text and headings, 18 Dec 2026)', () => {
        const b = booking(); b.property.house_rules = 'No pets.'; b.property.check_in_instructions = 'Gate code is with the caretaker.';
        for (const html of [guestEmailHtml(booking(), E), guestEmailHtml(b, null), guestEmailHtml(booking(), { name: '9jaRooms', phone: '09067779344' })]) {
            expect(html).toMatch(/^<!DOCTYPE html>/);
            expect(html).toContain('name="viewport"');
            expect(html).not.toMatch(/<(h[1-6]|strong|b|ul|li)[\s>]/i);           // tags mail apps size their own way
            // every element that holds text says its own size
            for (const m of html.matchAll(/<(p|span|a|td)\b([^>]*)>([^<]*)/g)) {
                if (!m[3].trim() || m[3].trim() === '&#8226;' && m[1] === 'td' && m[2].includes('font-size')) continue;
                expect(m[2], `<${m[1]}> "${m[3].trim().slice(0, 30)}" has no font size`).toMatch(/font-size:\d+px/);
            }
            expect(html).not.toContain('WHITE.jpg');                              // white-box logo on dark screens
        }
    });
    it('has a plain-text copy with the address, caretaker and dates', () => {
        const txt = guestEmailText(booking(), E);
        expect(txt).toContain('6 Oyo Street, Garki Area 2, Abuja');
        expect(txt).toContain('Emmanuel · 0704 774 9800');
        expect(txt).toContain('Check-in: ');
        expect(txt).toContain('9JR-K7M4Q2XW');
        expect(txt).not.toContain('undefined');
        expect(txt).not.toContain('<');
    });
    it('cannot be used to slip code into the email', () => {
        const html = guestEmailHtml(booking({ guest_name: '<script>alert(1)</script>"\'' }), { name: '<b>x</b>', phone: '0704 774 9800<script>' });
        expect(html).not.toContain('<script>');
        expect(html).not.toContain('<b>x</b>');
        expect(html).toContain('&lt;script&gt;');
        expect(html).toContain('href="tel:+2347047749800"');   // only the digits reach the link
    });
});
