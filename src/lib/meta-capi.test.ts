import { describe, it, expect, vi, afterEach } from 'vitest';
import { hashPhone, hashEmail, sendMetaEvent, sendPurchase, browserOf } from './meta-capi';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('meta-capi', () => {
    it('hashes a Nigerian number the same way with or without the 0', () => {
        expect(hashPhone('0803 123 4567')).toBe(hashPhone('+234 803 123 4567'));
        expect(hashPhone('123')).toBeNull();
        expect(hashEmail(' Ada@Gmail.com ')).toBe(hashEmail('ada@gmail.com'));
        expect(hashEmail('booking@9jarooms.com')).toBeNull();   // the placeholder email is not the guest's
    });

    it('does nothing until the token is set', async () => {
        vi.stubEnv('META_CAPI_TOKEN', '');
        const f = vi.fn(); vi.stubGlobal('fetch', f);
        expect(await sendMetaEvent({ name: 'Lead', id: 'lead-x' })).toEqual({ sent: false, reason: 'META_CAPI_TOKEN not set' });
        expect(f).not.toHaveBeenCalled();
    });

    it('sends a Purchase with the browser saved at payment, hashed contact details and the shared event id', async () => {
        vi.stubEnv('META_CAPI_TOKEN', 'tok');
        const f = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }); vi.stubGlobal('fetch', f);
        const r = await sendPurchase({ id: 'b1', total_amount: 105000, guest_email: 'a@b.co', guest_phone: '08031234567', nights: 3 },
            { booking_id: 'b1', meta: { fbp: 'fb.1.1.2', ip: '1.2.3.4', ua: 'UA', url: 'https://9jarooms.com/stay/book' } });
        expect(r.sent).toBe(true);
        const body = JSON.parse(f.mock.calls[0][1].body);
        const ev = body.data[0];
        expect(ev).toMatchObject({ event_name: 'Purchase', event_id: 'purchase-b1', action_source: 'website', event_source_url: 'https://9jarooms.com/stay/book', custom_data: { value: 105000, currency: 'NGN' } });
        expect(ev.user_data.fbp).toBe('fb.1.1.2');
        expect(ev.user_data.ph[0]).toBe(hashPhone('08031234567'));
        expect(JSON.stringify(body)).not.toContain('08031234567');
    });

    it('skips staff bookings (no website browser saved with the payment)', async () => {
        vi.stubEnv('META_CAPI_TOKEN', 'tok');
        const f = vi.fn(); vi.stubGlobal('fetch', f);
        expect((await sendPurchase({ id: 'b2', total_amount: 1 }, { booking_id: 'b2' })).sent).toBe(false);
        expect(f).not.toHaveBeenCalled();
    });

    it('reads only Meta cookies from the request', () => {
        const req = new Request('https://9jarooms.com/api/track', { headers: { cookie: 'sb-token=secret; _fbp=fb.1.123.456; _fbc=fb.1.123.abc', 'x-forwarded-for': '5.6.7.8, 10.0.0.1', 'user-agent': 'UA' } });
        expect(browserOf(req)).toEqual({ fbp: 'fb.1.123.456', fbc: 'fb.1.123.abc', ip: '5.6.7.8', ua: 'UA' });
    });
});
