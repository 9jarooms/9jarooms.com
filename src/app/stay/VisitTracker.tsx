'use client';

import { useEffect } from 'react';
import { onVisitEvent } from '@/lib/visit-track';

// Records one visit to a landing page for the owner's Visitors screen (lib/visits.ts): the ad it came
// from, how far down they went, how long on each part, every button and link they tapped, WhatsApp
// taps. It never reads what a guest types (only that a field was touched), and keeps no name, number
// or address. The whole visit so far is sent every few seconds and when the guest leaves.

type Ev = { t: number; k: string; l?: string; s?: string; r?: string; c?: number };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuid = () => {
    const c = window.crypto as Crypto & { randomUUID?: () => string };
    if (c.randomUUID) return c.randomUUID();
    const b = c.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

export default function VisitTracker({ page }: { page: string }) {
    useEffect(() => {
        if (/bot|crawl|spider|headless|lighthouse/i.test(navigator.userAgent)) return;
        const get = (k: string) => { try { return window.localStorage.getItem(k); } catch { return null; } };
        const set = (k: string, v: string) => { try { window.localStorage.setItem(k, v); } catch { /* private mode */ } };

        // the same browser coming back is the same person (a random id, nothing about who they are)
        let me = { id: uuid(), n: 0, first: Date.now() };
        try { const was = JSON.parse(get('9jr_visitor') || 'null'); if (was && UUID.test(was.id)) me = { id: was.id, n: Number(was.n) || 0, first: Number(was.first) || Date.now() }; } catch { /* start again */ }
        me.n += 1;
        set('9jr_visitor', JSON.stringify(me));
        const staff = get('9jr_staff') === '1';          // a phone or laptop that has opened the staff console

        const sid = uuid(), start = Date.now();
        const q = new URLSearchParams(window.location.search);
        let refHost = ''; try { refHost = document.referrer ? new URL(document.referrer).hostname : ''; } catch { /* none */ }
        if (refHost === window.location.hostname) refHost = '';      // moving around our own site is not a source
        const from = { utm_source: q.get('utm_source'), utm_medium: q.get('utm_medium'), utm_campaign: q.get('utm_campaign'), utm_content: q.get('utm_content'), fbclid: q.has('fbclid') };

        const ev: Ev[] = [];
        const dw: Record<string, number> = {};
        let sc = 0, secs = 0, dirty = true, sentSecs = 0, lastActive = Date.now(), over = false;

        const send = (leaving: boolean) => {
            if (over) return;
            dirty = false; sentSecs = secs;
            const body = JSON.stringify({ sid, vid: me.id, nth: me.n, first: me.first, staff, page, path: window.location.pathname, q: from, ref: refHost, w: window.innerWidth, h: window.innerHeight, sc, secs, dw, ev });
            try {
                if (leaving && navigator.sendBeacon?.('/api/visit', new Blob([body], { type: 'application/json' }))) return;
                fetch('/api/visit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: body.length < 60_000 }).catch(() => { });
            } catch { /* tracking never breaks the page */ }
        };
        const push = (k: string, l?: string, extra?: { s?: string; r?: string }) => {
            if (ev.length >= 200) return;
            const last = ev[ev.length - 1];
            if (last && last.k === k && last.l === l && last.r === extra?.r && k !== 'dates') last.c = (last.c || 1) + 1;
            else ev.push({ t: Math.round((Date.now() - start) / 1000), k, ...(l ? { l: l.slice(0, 80) } : {}), ...(extra?.s ? { s: extra.s } : {}), ...(extra?.r ? { r: extra.r.slice(0, 60) } : {}) });
            dirty = true; lastActive = Date.now();
            if (k === 'wa' || k === 'call') send(true);      // they are leaving for WhatsApp or the dialler
        };
        const where = (el: Element) => ({
            s: el.closest('[data-sec]')?.getAttribute('data-sec') || (el.closest('header') ? 'header' : el.closest('footer') ? 'footer' : undefined),
            r: el.closest('[data-room-name]')?.getAttribute('data-room-name') || undefined,
        });

        const onClick = (e: MouseEvent) => {
            const el = (e.target as Element | null)?.closest?.('a,button,summary,video,[role="button"]') as HTMLElement | null;
            if (!el) return;
            const href = el.getAttribute('href') || '';
            const label = el.tagName === 'VIDEO' ? 'The video' : (el.getAttribute('aria-label') || el.innerText || '').replace(/\s+/g, ' ').trim().replace(/\s[+\u2212\u2013-]$/, '');
            if (/^\d{1,2}$/.test(label)) return;            // a calendar day: the 'dates' event says what they chose
            // a WhatsApp button that opens our pop-up first is a button tap; the pop-up's own link is the WhatsApp tap
            const k = el.dataset.wa === 'ask' ? 'btn' : /wa\.me|whatsapp\.com/.test(href) ? 'wa' : href.startsWith('tel:') ? 'call' : el.tagName === 'SUMMARY' ? 'faq' : el.tagName === 'VIDEO' ? 'video' : href.startsWith('#') ? 'jump' : el.tagName === 'A' ? 'link' : 'btn';
            push(k, label || (k === 'wa' ? 'WhatsApp' : k === 'call' ? 'Call' : 'Button'), where(el));
        };
        // a form field was touched: which one, never what went into it
        const touched = new Set<string>();
        const onFocus = (e: FocusEvent) => {
            const el = e.target as HTMLInputElement | null;
            if (!el?.matches?.('input,textarea,select')) return;
            const name = { name: 'Full name', tel: 'WhatsApp number', email: 'Email' }[el.autocomplete as string] || el.getAttribute('aria-label') || el.name || 'A field';
            if (touched.has(name)) return;
            touched.add(name);
            push('field', name, where(el));
        };
        const active = () => { lastActive = Date.now(); };

        // once a second while they are looking: which part is on screen, and how far down they have been
        const tick = () => {
            if (document.visibilityState !== 'visible' || secs >= 1800 || Date.now() - lastActive > 60_000) return;
            secs += 1;
            const mid = window.innerHeight / 2;
            let cur = '';
            document.querySelectorAll('[data-sec]:not([role="dialog"])').forEach(n => { const r = n.getBoundingClientRect(); if (r.top <= mid && r.bottom > mid) cur = n.getAttribute('data-sec') || cur; });
            if (cur) { dw[cur] = (dw[cur] || 0) + 1; if (dw[cur] === 2) push('see', cur); }
            const depth = Math.min(100, Math.round(((window.scrollY + window.innerHeight) / Math.max(document.documentElement.scrollHeight, 1)) * 100));
            if (depth > sc) { for (const m of [25, 50, 75, 100]) if (sc < m && depth >= m) push('scroll', String(m)); sc = depth; dirty = true; }
            if (secs % 5 === 0 && (dirty || secs - sentSecs >= 15)) send(false);
        };
        const onHide = () => { if (document.visibilityState === 'hidden' && (dirty || secs !== sentSecs)) send(true); };
        const onLeave = () => { if (dirty || secs !== sentSecs) send(true); };

        const off = onVisitEvent(push);
        document.addEventListener('click', onClick, true);
        document.addEventListener('focusin', onFocus, true);
        for (const t of ['scroll', 'touchstart', 'keydown', 'mousemove'] as const) window.addEventListener(t, active, { passive: true });
        document.addEventListener('visibilitychange', onHide);
        window.addEventListener('pagehide', onLeave);
        const timer = window.setInterval(tick, 1000);
        const hello = window.setTimeout(() => send(false), 300);     // the visit counts from the start, even if they leave at once

        return () => {
            window.clearTimeout(hello); window.clearInterval(timer);
            if (dirty || secs !== sentSecs) send(true);
            over = true; off();
            document.removeEventListener('click', onClick, true);
            document.removeEventListener('focusin', onFocus, true);
            for (const t of ['scroll', 'touchstart', 'keydown', 'mousemove'] as const) window.removeEventListener(t, active);
            document.removeEventListener('visibilitychange', onHide);
            window.removeEventListener('pagehide', onLeave);
        };
    }, [page]);
    return null;
}
