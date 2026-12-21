import { createHash } from 'node:crypto';

// Meta Conversions API (CAPI), added 20 Dec 2026 for the /stay split test: the same events the browser
// pixel sends (Lead on a WhatsApp tap, Purchase when a booking is paid), sent again from the server so
// Meta still counts them when the browser blocks the pixel. Each pair shares one event_id, so Meta
// counts it once.
//
// The token: META_CAPI_TOKEN in the environment, or, on the live site, the 'meta_capi_token' row of
// site_settings (20 Dec 2026: there is no Vercel access to set the env var, and only the server can read
// that row, because the public read rule names the three public keys). Off while neither is set, and
// always off in local dev, so testing on a laptop never reaches Meta. META_TEST_EVENT_CODE, when set,
// sends to Events Manager's "Test events" tab. Never throws: tracking must never break a booking.

const PIXEL_ID = process.env.META_PIXEL_ID || '1306721788058369';   // the pixel in app/Trackers.tsx
const GRAPH = 'https://graph.facebook.com/v21.0';

let saved: { token: string | null; at: number } | null = null;
async function capiToken(): Promise<string | null> {
    if (process.env.META_CAPI_TOKEN) return process.env.META_CAPI_TOKEN;
    if (process.env.NODE_ENV !== 'production') return null;
    if (saved && Date.now() - saved.at < 5 * 60_000) return saved.token;
    let token: string | null = null;
    try {
        const { createAdminClient } = await import('@/lib/supabase/admin');
        const { data } = await createAdminClient().from('site_settings').select('value').eq('key', 'meta_capi_token').maybeSingle();
        token = typeof data?.value === 'string' && data.value.trim() ? data.value.trim() : null;
    } catch { /* stays off */ }
    saved = { token, at: Date.now() };
    return token;
}
// is the server copy switched on? (true/false only, for a check that sends nothing)
export async function capiReady() { return process.env.NODE_ENV !== 'development' && !!(await capiToken()); }

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

// Meta wants the email lower case and trimmed, the phone as digits with the country code, both hashed
export function hashEmail(e: string | null | undefined) {
    const v = (e || '').trim().toLowerCase();
    return v && v.includes('@') && !v.endsWith('@9jarooms.com') ? sha(v) : null;
}
export function hashPhone(p: string | null | undefined) {
    let d = (p || '').replace(/[^0-9]/g, '');
    if (d.startsWith('0') && d.length === 11) d = `234${d.slice(1)}`;
    return d.length >= 10 ? sha(d) : null;
}

export type MetaBrowser = { fbp?: string | null; fbc?: string | null; ip?: string | null; ua?: string | null };

// what the browser that made the request tells Meta who it is (no personal data: cookies Meta set itself)
export function browserOf(req: Request): MetaBrowser {
    const cookies = Object.fromEntries((req.headers.get('cookie') || '').split(';').map(c => {
        const i = c.indexOf('=');
        return [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1).trim())];
    }));
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || null;
    return {
        fbp: /^fb\.\d\.\d+\.\d+$/.test(cookies._fbp || '') ? cookies._fbp : null,
        fbc: /^fb\.\d\.\d+\./.test(cookies._fbc || '') ? cookies._fbc.slice(0, 500) : null,
        ip: ip && ip.length <= 45 ? ip : null,
        ua: (req.headers.get('user-agent') || '').slice(0, 400) || null,
    };
}

export type MetaEvent = {
    name: 'Lead' | 'Purchase' | 'Contact' | 'InitiateCheckout';
    id: string;                             // the same id the browser pixel sent
    url?: string | null;
    browser?: MetaBrowser | null;
    email?: string | null;
    phone?: string | null;
    data?: Record<string, unknown>;         // value, currency, content_name ...
    time?: number;                          // seconds; defaults to now
};

export async function sendMetaEvent(e: MetaEvent): Promise<{ sent: boolean; reason?: string }> {
    if (process.env.NODE_ENV === 'development') return { sent: false, reason: 'local dev' };
    const token = await capiToken();
    if (!token) return { sent: false, reason: 'META_CAPI_TOKEN not set' };
    const b = e.browser || {};
    const em = hashEmail(e.email), ph = hashPhone(e.phone);
    const user_data: Record<string, unknown> = {
        ...(b.ip ? { client_ip_address: b.ip } : {}),
        ...(b.ua ? { client_user_agent: b.ua } : {}),
        ...(b.fbp ? { fbp: b.fbp } : {}),
        ...(b.fbc ? { fbc: b.fbc } : {}),
        ...(em ? { em: [em] } : {}),
        ...(ph ? { ph: [ph] } : {}),
        country: [sha('ng')],
    };
    const body = {
        data: [{
            event_name: e.name,
            event_time: e.time || Math.floor(Date.now() / 1000),
            event_id: e.id,
            action_source: 'website',
            ...(e.url ? { event_source_url: e.url } : {}),
            user_data,
            ...(e.data ? { custom_data: e.data } : {}),
        }],
        ...(process.env.META_TEST_EVENT_CODE ? { test_event_code: process.env.META_TEST_EVENT_CODE } : {}),
    };
    try {
        const res = await fetch(`${GRAPH}/${PIXEL_ID}/events?access_token=${encodeURIComponent(token)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            console.warn(`[meta-capi] ${e.name} refused: ${res.status} ${err?.error?.message || ''}`);
            return { sent: false, reason: `HTTP ${res.status}` };
        }
        return { sent: true };
    } catch (err) {
        console.warn(`[meta-capi] ${e.name} failed:`, err instanceof Error ? err.message : err);
        return { sent: false, reason: 'network' };
    }
}

// A website booking that has just been paid: one Purchase, same id as the confirm page's pixel event.
// The browser details come from the Paystack metadata saved when the guest started paying.
export async function sendPurchase(booking: { id: string; total_amount?: unknown; guest_email?: string | null; guest_phone?: string | null; nights?: unknown; client_ip?: string | null }, metadata: unknown) {
    const m = (metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>).meta : null) as MetaBrowser & { url?: string } | null;
    // staff bookings (no website browser behind them) are not ad conversions
    if (!m) return { sent: false, reason: 'not a website booking' };
    return sendMetaEvent({
        name: 'Purchase',
        id: `purchase-${booking.id}`,
        url: m.url || null,
        browser: m,
        email: booking.guest_email,
        phone: booking.guest_phone,
        data: { value: Math.round(Number(booking.total_amount) || 0), currency: 'NGN', num_items: Number(booking.nights) || 1 },
    });
}
