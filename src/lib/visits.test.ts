import { describe, it, expect } from 'vitest';
import { canSeeVisits, cleanVisit, summarise, type VisitRow } from './visits';

const SID = '11111111-1111-4111-8111-111111111111', VID = '22222222-2222-4222-8222-222222222222';
const phone = (extra: Record<string, string> = {}) => new Headers({ 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 Instagram 350.0', 'x-vercel-ip-city': 'Abuja', 'x-vercel-ip-country': 'NG', ...extra });
const body = (over: Record<string, unknown> = {}) => ({
    sid: SID, vid: VID, nth: 1, first: Date.now(), staff: false, page: 'stay-whatsapp', path: '/stay', w: 390, h: 800, sc: 62, secs: 41,
    q: { utm_source: 'meta', utm_campaign: 'dec20-leads', utm_content: '1-kidnapping', fbclid: true }, ref: 'l.instagram.com',
    dw: { hero: 6, rooms: 30, nonsense: 99 },
    ev: [{ t: 2, k: 'see', l: 'hero' }, { t: 9, k: 'scroll', l: '50' }, { t: 20, k: 'dates', l: '2026-12-21 to 2026-12-24' },
        { t: 30, k: 'wa', l: 'Book on WhatsApp', s: 'rooms', r: 'Studio in Area 2 Garki', c: 2 }, { t: 31, k: 'hack', l: 'x' }],
    ...over,
});

describe('visits', () => {
    it('only the owner sign-in may see them', () => {
        expect(canSeeVisits('44402a7c-d999-4467-8fa9-a1b3826bea22')).toBe(true);
        expect(canSeeVisits('someone-else')).toBe(false);
        expect(canSeeVisits(null)).toBe(false);
    });

    it('keeps a visit in a fixed shape and nothing it was not asked for', () => {
        const v = cleanVisit({ ...body(), guestName: 'Ada', phone: '0803' }, phone())!;
        expect(v.sid).toBe(SID);
        expect(v.detail).toMatchObject({ page: 'stay-whatsapp', dev: 'mobile', os: 'iPhone', app: 'Instagram app', city: 'Abuja', wa: 2, call: 0, sc: 62, secs: 41, back: false, staff: false,
            src: { s: 'meta', c: 'dec20-leads', ct: '1-kidnapping', fb: true }, ref: 'l.instagram.com', dw: { hero: 6, rooms: 30 } });
        expect(v.detail.ev).toHaveLength(4);                       // the unknown kind is dropped
        expect(JSON.stringify(v.detail)).not.toMatch(/Ada|0803|nonsense/);
    });

    it('turns away robots, other pages and broken ids', () => {
        expect(cleanVisit(body(), new Headers({ 'user-agent': 'Googlebot/2.1' }))).toBeNull();
        expect(cleanVisit(body(), new Headers())).toBeNull();
        expect(cleanVisit(body({ page: 'crm' }), phone())).toBeNull();
        expect(cleanVisit(body({ sid: 'abc' }), phone())).toBeNull();
        expect(cleanVisit(null, phone())).toBeNull();
    });

    it('cuts long text and silly numbers down', () => {
        const v = cleanVisit(body({ secs: 999999, sc: 500, ev: Array.from({ length: 500 }, (_, i) => ({ t: i, k: 'btn', l: 'x'.repeat(500) })) }), phone())!;
        expect(v.detail.secs).toBe(3600);
        expect(v.detail.sc).toBe(100);
        expect(v.detail.ev).toHaveLength(200);
        expect(v.detail.ev[0].l).toHaveLength(80);
    });

    it('adds the visits up, leaving the team out unless asked', () => {
        const row = (id: string, over: Record<string, unknown>): VisitRow => ({ id, at: '2026-12-20T10:30:00.000Z', detail: cleanVisit(body({ sid: SID, ...over }), phone())!.detail });
        const rows = [
            row('a', {}),
            row('b', { vid: '33333333-3333-4333-8333-333333333333', sc: 10, secs: 2, dw: {}, ev: [], q: {} , ref: '' }),
            row('c', { staff: true }),
        ];
        const s = summarise(rows);
        expect(s).toMatchObject({ visits: 2, staffHidden: 1, people: 2, wa: 1, waTaps: 2, pickedDates: 1, bounced: 1 });
        expect(s.funnel).toEqual([['Opened the page', 2], ['Scrolled past the top', 1], ['Looked at the rooms', 1], ['Picked dates', 1], ['Tapped WhatsApp', 1]]);
        expect(s.sources.map(x => [x.key, x.visits, x.wa])).toEqual(expect.arrayContaining([['Ad: 1-kidnapping', 1, 1], ['Typed the address or no source', 1, 0]]));
        expect(s.rooms[0]).toMatchObject({ room: 'Studio in Area 2 Garki', people: 1, wa: 2 });
        expect(s.stays).toEqual([{ in: '2026-12-21', out: '2026-12-24', nights: 3, people: 1, wa: 1 }]);
        expect(s.nights).toEqual([{ date: '2026-12-21', people: 1 }, { date: '2026-12-22', people: 1 }, { date: '2026-12-23', people: 1 }]);
        expect(s.hours[11]).toBe(2);                               // 10:30 UTC is 11:30 in Lagos
        expect(summarise(rows, { staff: true }).visits).toBe(3);
        expect(summarise(rows, { page: 'lp' }).visits).toBe(0);
    });
});
