import { readAll } from '@/lib/supabase/read-all';

// VISITOR TRACKING for the landing pages (owner, 20 Dec 2026: "I want to see the people coming to the
// landing page, where they're scrolling, the buttons they're clicking, who's going to WhatsApp").
//
// One row per page view, kept in audit_log with action 'web_visit' (no new tables, the same way booking
// links are kept). The browser (app/stay/VisitTracker.tsx) sends the whole visit so far every few
// seconds and the server overwrites the row, so nothing is merged. No names, numbers, emails or IP
// addresses are kept: only what was tapped and seen, the ad it came from, the device and the city.
// Only the owner's sign-in can open the screen (/crm/visitors). Rows are removed after KEEP_DAYS.

export const VISIT_ACTION = 'web_visit';
export const VISITS_OWNER_IDS = ['44402a7c-d999-4467-8fa9-a1b3826bea22'];      // the "modi" sign-in
export const KEEP_DAYS = 90;
export const canSeeVisits = (userId: string | null | undefined) => !!userId && VISITS_OWNER_IDS.includes(userId);

export const KINDS = ['wa', 'call', 'btn', 'link', 'jump', 'faq', 'video', 'field', 'dates', 'results', 'see', 'scroll'] as const;
export type Kind = typeof KINDS[number];
// t = seconds after the page opened, k = what happened, l = its words, s = the section, r = the room, c = how many times in a row
export type VisitEvent = { t: number; k: Kind; l?: string; s?: string; r?: string; c?: number };
export type Visit = {
    vid: string; page: string; path: string;
    src: { s?: string; m?: string; c?: string; ct?: string; fb?: boolean };
    ref?: string; dev: 'mobile' | 'tablet' | 'desktop'; w: number; h: number;
    os: string; app: string; city?: string; region?: string; country?: string;
    nth: number; back: boolean; staff: boolean;
    sc: number; secs: number; dw: Record<string, number>; ev: VisitEvent[];
    wa: number; call: number; last: string;
};
export type VisitRow = { id: string; at: string; detail: Visit };

export const SECTIONS: [string, string][] = [
    ['hero', 'Top of the page'], ['video', 'The video'], ['rooms', 'Dates and rooms'], ['room-type', 'Room type explained'], ['stats', 'Numbers strip'],
    ['compare', 'Hotel vs 9jaRooms'], ['steps', 'How it works'], ['promise', 'Our promise'], ['faq', 'Questions and terms'], ['close', 'Last call to book'],
];
export const PAGES: Record<string, string> = { home: 'Home page', 'stay-whatsapp': '/stay (WhatsApp)', 'stay-book': '/stay/book (pay online)', lp: '/lp (pay online, until 22 Dec)' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const BOT = /bot|crawl|spider|slurp|headless|lighthouse|facebookexternalhit|pingdom|uptime|monitor|preview|scrape|curl|wget|python|axios|node-fetch/i;
const txt = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');
const int = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : lo);
const head = (h: Headers, k: string) => { try { return decodeURIComponent(h.get(k) || '').slice(0, 60); } catch { return ''; } };

// what the browser sent, cut down to the shape above. null = not a visit we keep.
export function cleanVisit(body: unknown, headers: Headers, now = new Date()): { sid: string; detail: Visit } | null {
    const b = body as Record<string, unknown> | null;
    if (!b || typeof b !== 'object') return null;
    const sid = txt(b.sid, 40), vid = txt(b.vid, 40), page = txt(b.page, 20);
    if (!UUID.test(sid) || !UUID.test(vid) || !PAGES[page]) return null;
    const ua = headers.get('user-agent') || '';
    if (!ua || BOT.test(ua)) return null;

    const q = (b.q && typeof b.q === 'object' ? b.q : {}) as Record<string, unknown>;
    const src: Visit['src'] = {};
    for (const [k, from] of [['s', 'utm_source'], ['m', 'utm_medium'], ['c', 'utm_campaign'], ['ct', 'utm_content']] as const) { const v = txt(q[from], 60); if (v) src[k] = v; }
    if (q.fbclid === true) src.fb = true;

    const ev: VisitEvent[] = [];
    for (const x of Array.isArray(b.ev) ? b.ev.slice(0, 200) : []) {
        const e = x as Record<string, unknown>;
        if (!e || !KINDS.includes(e.k as Kind)) continue;
        const l = txt(e.l, 80), s = txt(e.s, 20), r = txt(e.r, 60), c = int(e.c, 1, 999);
        ev.push({ t: int(e.t, 0, 86_400), k: e.k as Kind, ...(l ? { l } : {}), ...(s ? { s } : {}), ...(r ? { r } : {}), ...(c > 1 ? { c } : {}) });
    }
    const dw: Record<string, number> = {};
    for (const [k] of SECTIONS) { const n = int((b.dw as Record<string, unknown> | undefined)?.[k], 0, 3600); if (n) dw[k] = n; }

    const w = int(b.w, 0, 10_000), h = int(b.h, 0, 10_000);
    const first = typeof b.first === 'number' ? b.first : now.getTime();
    const taps = (k: Kind) => ev.filter(e => e.k === k).reduce((n, e) => n + (e.c || 1), 0);
    const ref = txt(b.ref, 60).toLowerCase();
    const city = head(headers, 'x-vercel-ip-city'), region = head(headers, 'x-vercel-ip-country-region'), country = head(headers, 'x-vercel-ip-country');
    return {
        sid,
        detail: {
            vid, page, path: txt(b.path, 60) || '/', src, ...(ref && !/9jarooms\.com$/.test(ref) ? { ref } : {}),
            dev: w && w < 768 ? 'mobile' : w && w < 1024 ? 'tablet' : 'desktop', w, h,
            os: /iPhone|iPod/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Macintosh|Mac OS/.test(ua) ? 'Mac' : 'Other',
            app: /Instagram/.test(ua) ? 'Instagram app' : /FBAN|FBAV|FB_IAB/.test(ua) ? 'Facebook app' : /WhatsApp/.test(ua) ? 'WhatsApp' : /TikTok|musical_ly/i.test(ua) ? 'TikTok app'
                : /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'Other',
            ...(city ? { city } : {}), ...(region ? { region } : {}), ...(country ? { country } : {}),
            nth: int(b.nth, 1, 9999), back: first < now.getTime() - 30 * 60_000, staff: b.staff === true,
            sc: int(b.sc, 0, 100), secs: int(b.secs, 0, 3600), dw, ev,
            wa: taps('wa'), call: taps('call'), last: now.toISOString(),
        },
    };
}

// ── where the rows live ────────────────────────────────────────────────────────────────────────────
// Local dev shares the live database, so there a visit stays in this process's memory and never
// reaches the real log.
type Db = { from: (t: string) => any };       // eslint-disable-line @typescript-eslint/no-explicit-any
const g = globalThis as unknown as { __visits?: Map<string, VisitRow> };
const mem = () => (g.__visits ||= new Map<string, VisitRow>());
const live = () => process.env.NODE_ENV === 'production';

export async function saveVisit(db: Db, sid: string, detail: Visit): Promise<'new' | 'updated' | 'old'> {
    if (!live()) {
        const was = mem().get(sid);
        if (was && was.detail.secs > detail.secs) return 'old';
        mem().set(sid, { id: sid, at: was?.at || detail.last, detail });
        return was ? 'updated' : 'new';
    }
    // an earlier send that arrives late must not undo a later one: only move forward in time
    const up = await db.from('audit_log').update({ detail }).eq('id', sid).eq('action', VISIT_ACTION).lte('detail->secs', detail.secs).select('id');
    if (up.error) throw new Error(up.error.message);
    if (up.data?.length) return 'updated';
    const ins = await db.from('audit_log').insert({ id: sid, action: VISIT_ACTION, detail });
    if (ins.error) { if (ins.error.code === '23505') return 'old'; throw new Error(ins.error.message); }
    // housekeeping, now and then: visits older than KEEP_DAYS go
    if (Math.random() < 0.005) await db.from('audit_log').delete().eq('action', VISIT_ACTION).lt('at', new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
    return 'new';
}

export const MAX_VISITS = 20_000;
export async function loadVisits(db: Db, since: string, until: string): Promise<VisitRow[]> {
    if (!live()) return [...mem().values()].filter(r => r.at >= since && r.at < until).sort((a, b) => b.at.localeCompare(a.at));
    return readAll<VisitRow>((from, to) => db.from('audit_log').select('id, at, detail').eq('action', VISIT_ACTION)
        .gte('at', since).lt('at', until).order('at', { ascending: false }).order('id').range(from, to), 1000, MAX_VISITS);
}

// ── the numbers the screen shows ───────────────────────────────────────────────────────────────────
type Count = { key: string; visits: number; wa: number };
export type Summary = ReturnType<typeof summarise>;

const lagosHour = (iso: string) => (new Date(iso).getUTCHours() + 1) % 24;
const lagosDay = (iso: string) => new Date(new Date(iso).getTime() + 3_600_000).toISOString().slice(0, 10);
// "Pay ₦108,000" and "Pay ₦72,000" are the same button
const sameButton = (l: string) => l.replace(/₦\s?[\d,.]+/g, '₦…').replace(/\b\d+ nights?\b/g, 'N nights').replace(/^See photos of the .*/, 'See photos').replace(/^Photo \d+$/, 'A small photo');
export const sourceName = (v: Visit) => v.src.ct ? `Ad: ${v.src.ct}` : v.src.s ? `${v.src.s}${v.src.c ? ` (${v.src.c})` : ''}` : v.src.fb ? 'Facebook or Instagram (no ad tag)'
    : v.ref ? v.ref.replace(/^www\./, '') : 'Typed the address or no source';

export function summarise(all: VisitRow[], opts: { page?: string; staff?: boolean } = {}) {
    const ours = all.filter(r => r.detail.staff).length;
    const rows = all.filter(r => (opts.staff || !r.detail.staff) && (!opts.page || r.detail.page === opts.page));
    const n = rows.length;
    const did = (v: Visit, k: Kind) => v.ev.some(e => e.k === k);
    const tally = (keyOf: (v: Visit) => string) => {
        const m = new Map<string, Count>();
        for (const { detail: v } of rows) { const key = keyOf(v) || 'Unknown'; const c = m.get(key) || { key, visits: 0, wa: 0 }; c.visits++; if (v.wa) c.wa++; m.set(key, c); }
        return [...m.values()].sort((a, b) => b.visits - a.visits);
    };
    const secs = rows.map(r => r.detail.secs).sort((a, b) => a - b);
    const reached = (pct: number) => rows.filter(r => r.detail.sc >= pct).length;

    const clicks = new Map<string, { label: string; kind: Kind; section: string; taps: number; visits: number }>();
    const rooms = new Map<string, { room: string; people: number; wa: number; photos: number; taps: number }>();
    // the dates visitors chose on the calendar: each stay, and how many people wanted each night
    const stays = new Map<string, { in: string; out: string; nights: number; people: number; wa: number }>();
    const nightsWanted = new Map<string, number>();
    for (const { detail: v } of rows) {
        const seen = new Set<string>(), roomsSeen = new Set<string>(), nightsSeen = new Set<string>();
        for (const label of new Set(v.ev.filter(e => e.k === 'dates').map(e => e.l || ''))) {
            const m = /^(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$/.exec(label);
            if (!m) continue;
            const a = Date.parse(`${m[1]}T00:00:00Z`), b = Date.parse(`${m[2]}T00:00:00Z`), nights = Math.round((b - a) / 86_400_000);
            if (!(nights > 0 && nights <= 366)) continue;
            const st = stays.get(label) || { in: m[1], out: m[2], nights, people: 0, wa: 0 };
            st.people++; if (v.wa) st.wa++; stays.set(label, st);
            for (let i = 0; i < nights; i++) nightsSeen.add(new Date(a + i * 86_400_000).toISOString().slice(0, 10));
        }
        for (const d of nightsSeen) nightsWanted.set(d, (nightsWanted.get(d) || 0) + 1);
        for (const e of v.ev) {
            if (e.k === 'see' || e.k === 'scroll' || e.k === 'dates' || e.k === 'results' || e.k === 'field') continue;
            const label = sameButton(e.l || e.k), key = `${e.k}|${label}|${e.s || ''}`;
            const c = clicks.get(key) || { label, kind: e.k, section: e.s || '', taps: 0, visits: 0 };
            c.taps += e.c || 1; if (!seen.has(key)) { c.visits++; seen.add(key); }
            clicks.set(key, c);
            if (e.r) {
                const r = rooms.get(e.r) || { room: e.r, people: 0, wa: 0, photos: 0, taps: 0 };
                if (!roomsSeen.has(e.r)) { r.people++; roomsSeen.add(e.r); }
                r.taps += e.c || 1; if (e.k === 'wa') r.wa += e.c || 1; if (/photo/i.test(label)) r.photos += e.c || 1;
                rooms.set(e.r, r);
            }
        }
    }
    const hours = Array.from({ length: 24 }, () => 0);
    const days = new Map<string, { day: string; visits: number; wa: number }>();
    for (const r of rows) {
        hours[lagosHour(r.at)]++;
        const day = lagosDay(r.at), d = days.get(day) || { day, visits: 0, wa: 0 };
        d.visits++; if (r.detail.wa) d.wa++; days.set(day, d);
    }
    const sawRooms = rows.filter(r => (r.detail.dw.rooms || 0) >= 2).length, picked = rows.filter(r => did(r.detail, 'dates')).length, wa = rows.filter(r => r.detail.wa > 0).length;

    return {
        visits: n, staffHidden: opts.staff ? 0 : ours, capped: all.length >= MAX_VISITS,
        people: new Set(rows.map(r => r.detail.vid)).size, returning: rows.filter(r => r.detail.back).length,
        wa, waTaps: rows.reduce((s, r) => s + r.detail.wa, 0), calls: rows.filter(r => r.detail.call > 0).length,
        pickedDates: picked, typedDetails: rows.filter(r => did(r.detail, 'field')).length,
        pressedPay: rows.filter(r => r.detail.ev.some(e => e.k === 'btn' && /^pay\b/i.test(e.l || ''))).length,
        medianSecs: n ? secs[Math.floor(n / 2)] : 0, bounced: rows.filter(r => r.detail.secs < 5 && r.detail.sc < 30 && r.detail.ev.every(e => e.k === 'see' || e.k === 'scroll')).length,
        funnel: [['Opened the page', n], ['Scrolled past the top', reached(25)], ['Looked at the rooms', sawRooms], ['Picked dates', picked], ['Tapped WhatsApp', wa]] as [string, number][],
        scroll: [25, 50, 75, 100].map(p => [p, reached(p)] as [number, number]),
        sections: SECTIONS.map(([key, label]) => {
            const there = rows.filter(r => (r.detail.dw[key] || 0) >= 2);
            return { key, label, seen: there.length, secs: there.length ? Math.round(there.reduce((s, r) => s + r.detail.dw[key], 0) / there.length) : 0 };
        }),
        sources: tally(sourceName), pages: tally(v => PAGES[v.page] || v.page), devices: tally(v => `${v.os} · ${v.app}`), cities: tally(v => v.city ? `${v.city}${v.country && v.country !== 'NG' ? `, ${v.country}` : ''}` : ''),
        hours, days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
        clicks: [...clicks.values()].sort((a, b) => b.visits - a.visits || b.taps - a.taps).slice(0, 40),
        rooms: [...rooms.values()].sort((a, b) => b.wa - a.wa || b.people - a.people || b.taps - a.taps).slice(0, 30),
        stays: [...stays.values()].sort((a, b) => b.people - a.people || a.in.localeCompare(b.in)).slice(0, 30),
        nights: [...nightsWanted.entries()].map(([date, people]) => ({ date, people })).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 45),
        latest: rows.slice(0, 150).map(r => ({
            id: r.id, at: r.at, page: PAGES[r.detail.page] || r.detail.page, source: sourceName(r.detail), city: r.detail.city || '', device: `${r.detail.os} · ${r.detail.app}`,
            secs: r.detail.secs, scroll: r.detail.sc, wa: r.detail.wa, call: r.detail.call, back: r.detail.back, staff: r.detail.staff, nth: r.detail.nth, person: r.detail.vid.slice(0, 6),
            events: r.detail.ev,
        })),
    };
}
