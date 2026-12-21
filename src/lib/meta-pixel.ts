// The browser side of Meta tracking (the pixel is loaded by app/Trackers.tsx). Waits a few seconds
// for the pixel when it is still loading, and gives each event an id that the server's copy (CAPI,
// lib/meta-capi.ts) reuses, so Meta counts the pair once.

type Fbq = (...args: unknown[]) => void;

export function newEventId(prefix: string) {
    const r = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return `${prefix}-${r}`;
}

export function trackPixel(name: string, data: Record<string, unknown>, eventId: string) {
    if (typeof window === 'undefined') return;
    let tries = 0;
    const send = () => {
        const fbq = (window as unknown as { fbq?: Fbq }).fbq;
        if (fbq) { fbq('track', name, data, { eventID: eventId }); return; }
        if (++tries < 40) setTimeout(send, 250);
    };
    send();
}

// a WhatsApp tap from an ad page: the pixel now, the server copy in the background (survives the
// tab switching to WhatsApp)
export function trackLead(data: { content_name: string; page: string; nights?: number; value?: number }) {
    const id = newEventId('lead');
    trackPixel('Lead', { content_name: data.content_name, content_category: data.page, ...(data.value ? { value: data.value, currency: 'NGN' } : {}) }, id);
    try {
        const body = JSON.stringify({ event: 'Lead', id, url: window.location.href.split('?')[0], ...data });
        if (!navigator.sendBeacon?.('/api/track', new Blob([body], { type: 'application/json' }))) {
            fetch('/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => { });
        }
    } catch { /* tracking never blocks the guest */ }
}
