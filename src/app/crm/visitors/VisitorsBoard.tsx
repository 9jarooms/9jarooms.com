'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, MessageCircle, Phone, RefreshCw } from 'lucide-react';
import { PAGES, SECTIONS, type Summary, type VisitEvent } from '@/lib/visits';

// Visitors (owner, 20 Dec 2026): who opens the landing pages and what they do there. The numbers come
// from /api/crm/visitors, which answers the owner's sign-in only. Refreshes itself every 30 seconds.

type Data = Summary & { range: string; at: string };
const RANGES: [string, string][] = [['today', 'Today'], ['yesterday', 'Yesterday'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days']];
const SEC = Object.fromEntries(SECTIONS) as Record<string, string>;
const PLACE: Record<string, string> = { ...SEC, header: 'Top bar', footer: 'Bottom of the page', sticky: 'Button fixed to the bottom', photos: 'Photo viewer', dates: 'Dates pop-up' };
const card = 'bg-white rounded-2xl border border-stone-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.05)]';
const GREEN = '#1f8a43';
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const clock = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`);
const stamp = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const when = (iso: string, withDay: boolean) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', hour: 'numeric', minute: '2-digit', hour12: true, ...(withDay ? { weekday: 'short', day: 'numeric', month: 'short' } : {}) });
const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
// "2026-12-26 to 2026-12-29" → "Sat 26 Dec to Tue 29 Dec, 3 nights"
const stayWords = (l: string) => {
    const m = /^(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$/.exec(l);
    if (!m) return l;
    const n = Math.round((Date.parse(m[2]) - Date.parse(m[1])) / 86_400_000);
    return `${day(m[1])} to ${day(m[2])}, ${n} night${n === 1 ? '' : 's'}`;
};
const times = (e: VisitEvent) => (e.c && e.c > 1 ? ` ×${e.c}` : '');

// one line of a visitor's story, in plain words
function line(e: VisitEvent): { text: string; strong?: boolean } {
    const room = e.r ? ` (${e.r})` : '', at = e.s && PLACE[e.s] && e.k !== 'see' ? ` · ${PLACE[e.s]}` : '';
    switch (e.k) {
        case 'see': return { text: `Reached: ${SEC[e.l || ''] || e.l}` };
        case 'scroll': return { text: `Scrolled ${e.l}% of the way down` };
        case 'wa': return { text: `Tapped WhatsApp: “${e.l}”${room}${times(e)}${at}`, strong: true };
        case 'call': return { text: `Tapped to call us${times(e)}${at}`, strong: true };
        case 'dates': return { text: `Picked dates: ${stayWords(e.l || '')}`, strong: true };
        case 'results': return { text: `Was shown: ${e.l}` };
        case 'field': return { text: `Started typing in: ${e.l}`, strong: true };
        case 'faq': return { text: `Opened the question: “${e.l}”${times(e)}` };
        case 'video': return { text: `Tapped the video${times(e)}` };
        case 'jump': return { text: `Tapped “${e.l}”${times(e)}${at}` };
        default: return { text: `Tapped “${e.l}”${room}${times(e)}${at}` };
    }
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
    return (
        <div className={`${card} px-4 py-3.5`}>
            <p className="text-[12px] font-semibold text-stone-500">{label}</p>
            <p className="mt-1 text-[26px] font-extrabold leading-none tracking-tight text-stone-900 tabular-nums">{value}</p>
            {note && <p className="mt-1.5 text-[12px] text-stone-500">{note}</p>}
        </div>
    );
}

// a name, a bar and a figure per row; every bar is measured against the same whole
function Bars({ rows, of, empty }: { rows: { name: string; n: number; note?: string }[]; of: number; empty: string }) {
    if (!rows.length) return <p className="text-[13.5px] text-stone-500">{empty}</p>;
    return (
        <div className="space-y-2.5">
            {rows.map(r => (
                <div key={r.name} title={`${r.name}: ${r.n} (${pct(r.n, of)}%)`}>
                    <div className="flex items-baseline justify-between gap-3 text-[13.5px]">
                        <span className="min-w-0 truncate font-medium text-stone-800">{r.name}</span>
                        <span className="shrink-0 tabular-nums text-stone-600"><b className="font-bold text-stone-900">{r.n}</b> · {pct(r.n, of)}%{r.note ? ` · ${r.note}` : ''}</span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-stone-100"><div className="h-full rounded-full" style={{ width: `${Math.max(pct(r.n, of), r.n ? 1.5 : 0)}%`, background: GREEN }} /></div>
                </div>
            ))}
        </div>
    );
}

function Table({ head, rows, empty }: { head: string[]; rows: (string | number)[][]; empty: string }) {
    if (!rows.length) return <p className="text-[13.5px] text-stone-500">{empty}</p>;
    return (
        <div className="overflow-x-auto">
            <table className="w-full text-left text-[13.5px]">
                <thead><tr className="border-b border-stone-200 text-[11.5px] font-semibold uppercase tracking-wide text-stone-500">
                    {head.map((h, i) => <th key={h} className={`py-2 ${i ? 'pl-3 text-right' : 'pr-3'}`}>{h}</th>)}
                </tr></thead>
                <tbody>
                    {rows.map((r, k) => (
                        <tr key={k} className="border-b border-stone-100 last:border-0">
                            {r.map((c, i) => <td key={i} className={`py-2 ${i ? 'pl-3 text-right tabular-nums text-stone-700' : 'pr-3 font-medium text-stone-800'}`}>{c}</td>)}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function Box({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
    return (
        <section className={`${card} p-4 sm:p-5`}>
            <h2 className="text-[15.5px] font-bold text-stone-900">{title}</h2>
            {note && <p className="mt-0.5 text-[12.5px] text-stone-500">{note}</p>}
            <div className="mt-3.5">{children}</div>
        </section>
    );
}

export default function VisitorsBoard({ endpoint = '/api/crm/visitors' }: { endpoint?: string }) {
    const [range, setRange] = useState('today');
    const [page, setPage] = useState('');
    const [staff, setStaff] = useState(false);
    const [data, setData] = useState<Data | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState('');

    const load = useCallback(async () => {
        setBusy(true);
        try {
            const res = await fetch(`${endpoint}?range=${range}${page ? `&page=${page}` : ''}${staff ? '&staff=1' : ''}`, { cache: 'no-store' });
            const j = await res.json().catch(() => null);
            if (!res.ok || !j) setError(j?.error || 'Could not load the visits');
            else { setError(''); setData(j); }
        } catch { setError('Could not load the visits. Check your connection.'); }
        setBusy(false);
    }, [endpoint, range, page, staff]);
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        load();
        const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 30_000);
        return () => clearInterval(t);
    }, [load]);

    const pill = (on: boolean) => `rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition ${on ? 'bg-[#03471f] text-white' : 'bg-white text-stone-700 border border-stone-200 hover:bg-stone-50'}`;
    const d = data, n = d?.visits || 0, many = range === '7d' || range === '30d';
    const peak = d ? Math.max(1, ...d.hours) : 1;

    return (
        <div className="p-4 sm:p-6 max-w-6xl">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-[22px] sm:text-[26px] font-extrabold tracking-tight text-stone-900">Visitors</h1>
                    <p className="mt-0.5 text-[13.5px] text-stone-500">Everyone who opens the home page, /stay, /stay/book or /lp, and what they do there. Only you can see this.</p>
                </div>
                <button onClick={load} className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-stone-500 hover:text-stone-800">
                    <RefreshCw size={13} className={busy ? 'animate-spin' : ''} /> {d ? `Updated ${when(d.at, false)}` : 'Loading'}
                </button>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
                {RANGES.map(([k, l]) => <button key={k} onClick={() => setRange(k)} className={pill(range === k)}>{l}</button>)}
                <select value={page} onChange={e => setPage(e.target.value)} aria-label="Which page" className="ml-auto rounded-full border border-stone-200 bg-white px-3 py-1.5 text-[13px] font-semibold text-stone-700">
                    <option value="">All pages</option>
                    {Object.entries(PAGES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <label className="inline-flex items-center gap-1.5 text-[13px] text-stone-600">
                    <input type="checkbox" checked={staff} onChange={e => setStaff(e.target.checked)} className="h-4 w-4 accent-[#03471f]" /> Count our own team
                </label>
            </div>

            {error && <p className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-[14px] text-red-700">{error}</p>}
            {!d && !error && <p className="mt-6 text-stone-500">Loading…</p>}

            {d && (<>
                {d.staffHidden > 0 && <p className="mt-3 text-[12.5px] text-stone-500">{d.staffHidden} visit{d.staffHidden === 1 ? '' : 's'} from our own team’s phones and laptops {d.staffHidden === 1 ? 'is' : 'are'} left out. Tick “Count our own team” to see {d.staffHidden === 1 ? 'it' : 'them'}.</p>}
                {d.capped && <p className="mt-3 text-[12.5px] text-amber-700">Showing the most recent 20,000 visits for this period.</p>}

                <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                    <Tile label="Visits" value={String(n)} note={`${d.people} ${d.people === 1 ? 'person' : 'people'} · ${d.returning} came back`} />
                    <Tile label="Tapped WhatsApp" value={String(d.wa)} note={`${pct(d.wa, n)}% of visits · ${d.waTaps} taps`} />
                    <Tile label="Picked dates" value={String(d.pickedDates)} note={`${pct(d.pickedDates, n)}% of visits`} />
                    <Tile label="Tapped to call" value={String(d.calls)} note={`${pct(d.calls, n)}% of visits`} />
                    <Tile label="Time on the page" value={clock(d.medianSecs)} note="The middle visitor" />
                    <Tile label="Left at once" value={String(d.bounced)} note={`${pct(d.bounced, n)}% left in under 5 seconds`} />
                </div>
                {(d.typedDetails > 0 || d.pressedPay > 0) && (
                    <p className="mt-2 text-[13px] text-stone-600">On the pay-online pages: <b>{d.typedDetails}</b> started typing their details and <b>{d.pressedPay}</b> pressed Pay.</p>
                )}

                {n === 0 ? (
                    <div className={`${card} mt-4 px-5 py-8 text-center`}>
                        <p className="text-[15px] font-semibold text-stone-800">No visits yet for this period.</p>
                        <p className="mt-1 text-[13.5px] text-stone-500">Visits appear here within a few seconds of someone opening the page.</p>
                    </div>
                ) : (
                    <div className="mt-4 grid gap-4 lg:grid-cols-2">
                        <Box title="How far people get" note="Out of everyone who opened the page.">
                            <Bars of={n} empty="" rows={d.funnel.map(([name, c]) => ({ name, n: c }))} />
                        </Box>
                        <Box title="Which parts of the page they see" note="A part counts once it has been in the middle of their screen for 2 seconds. The time is the average spent there.">
                            <Bars of={n} empty="" rows={d.sections.map(s => ({ name: s.label, n: s.seen, note: s.seen ? clock(s.secs) : undefined }))} />
                            <p className="mt-3 border-t border-stone-100 pt-3 text-[12.5px] text-stone-500">
                                Scrolled down: {d.scroll.map(([p, c]) => `${p}% of the page: ${c} (${pct(c, n)}%)`).join(' · ')}
                            </p>
                        </Box>
                        <Box title="Where they came from" note="The ad name is the tag on each ad’s link.">
                            <Table head={['Source', 'Visits', 'WhatsApp', 'Rate']} empty="" rows={d.sources.map(s => [s.key, s.visits, s.wa, `${pct(s.wa, s.visits)}%`])} />
                        </Box>
                        <Box title="What they tapped" note="Every button and link, most used first.">
                            <Table head={['Button or link', 'Where', 'People', 'Taps']} empty="Nobody has tapped anything yet."
                                rows={d.clicks.map(c => [`${c.kind === 'wa' ? 'WhatsApp: ' : c.kind === 'call' ? 'Call: ' : c.kind === 'faq' ? 'Question: ' : ''}${c.label}`, PLACE[c.section] || '', c.visits, c.taps])} />
                        </Box>
                        <Box title="Rooms they tapped on" note="How many people tapped each room, and whether it was to see photos or to book on WhatsApp.">
                            <Table head={['Room', 'People', 'WhatsApp', 'Photos', 'All taps']} empty="No room has been tapped yet." rows={d.rooms.map(r => [r.room, r.people, r.wa, r.photos, r.taps])} />
                        </Box>
                        <Box title="Dates they picked" note="Each stay a visitor chose on the calendar, most picked first.">
                            <Table head={['Stay', 'Nights', 'People', 'WhatsApp']} empty="Nobody has picked dates yet." rows={d.stays.map(s => [`${day(s.in)} to ${day(s.out)}`, s.nights, s.people, s.wa])} />
                        </Box>
                        <Box title="Nights most wanted" note="How many visitors asked for each night. The % is out of everyone who picked dates.">
                            <Bars of={d.pickedDates} empty="Nobody has picked dates yet." rows={d.nights.map(x => ({ name: day(x.date), n: x.people }))} />
                        </Box>
                        <Box title="Time of day" note="Visits by the hour they started, Lagos time.">
                            <div className="flex h-28 items-end gap-[3px]" role="img" aria-label="Visits by hour of the day">
                                {d.hours.map((c, h) => (
                                    <div key={h} className="group relative flex h-full flex-1 items-end" title={`${h}:00 to ${h}:59 — ${c} visit${c === 1 ? '' : 's'}`}>
                                        <div className="w-full rounded-t-[3px] transition-opacity group-hover:opacity-70" style={{ height: `${c ? Math.max((c / peak) * 100, 4) : 0}%`, background: GREEN }} />
                                    </div>
                                ))}
                            </div>
                            <div className="mt-1 flex justify-between border-t border-stone-200 pt-1 text-[11px] text-stone-500"><span>12am</span><span>6am</span><span>12pm</span><span>6pm</span><span>11pm</span></div>
                            {many && d.days.length > 1 && (
                                <div className="mt-4"><Table head={['Day', 'Visits', 'WhatsApp', 'Rate']} empty="" rows={[...d.days].reverse().map(x => [new Date(`${x.day}T12:00:00Z`).toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short' }), x.visits, x.wa, `${pct(x.wa, x.visits)}%`])} /></div>
                            )}
                        </Box>
                        <Box title="City" note="Worked out from their network. It is the nearest big city, not an exact place.">
                            <Table head={['City', 'Visits', 'WhatsApp', 'Rate']} empty="" rows={d.cities.slice(0, 12).map(s => [s.key, s.visits, s.wa, `${pct(s.wa, s.visits)}%`])} />
                        </Box>
                        <Box title="Phone and app" note="“Instagram app” and “Facebook app” mean they opened the page inside that app.">
                            <Table head={['Device', 'Visits', 'WhatsApp', 'Rate']} empty="" rows={[...d.devices.slice(0, 10).map(s => [s.key, s.visits, s.wa, `${pct(s.wa, s.visits)}%`]), ...(page ? [] : d.pages.map(s => [`Page: ${s.key}`, s.visits, s.wa, `${pct(s.wa, s.visits)}%`]))]} />
                        </Box>
                    </div>
                )}

                {n > 0 && (
                    <section className={`${card} mt-4`}>
                        <div className="border-b border-stone-200 px-4 py-3.5 sm:px-5">
                            <h2 className="text-[15.5px] font-bold text-stone-900">Each visitor, newest first</h2>
                            <p className="mt-0.5 text-[12.5px] text-stone-500">Tap a visitor to see everything they did, second by second. {d.latest.length < n ? `Showing the latest ${d.latest.length}.` : ''}</p>
                        </div>
                        {d.latest.map(v => {
                            const on = open === v.id;
                            return (
                                <div key={v.id} className="border-b border-stone-100 last:border-0">
                                    <button onClick={() => setOpen(on ? '' : v.id)} aria-expanded={on} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-stone-50 sm:px-5">
                                        <span className="w-[78px] shrink-0 text-[12.5px] font-semibold tabular-nums text-stone-600">{when(v.at, many || range === 'yesterday')}</span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[14px] font-semibold text-stone-900">{v.source}</span>
                                            <span className="block truncate text-[12.5px] text-stone-500">{[v.page, v.city, v.device, v.back ? 'came back' : 'first time', v.staff ? 'our team' : ''].filter(Boolean).join(' · ')}</span>
                                        </span>
                                        <span className="hidden shrink-0 text-right text-[12.5px] tabular-nums text-stone-600 sm:block">{clock(v.secs)} · {v.scroll}% down</span>
                                        {v.wa > 0 && <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-green-200 bg-green-50 px-2 py-0.5 text-[11.5px] font-bold text-green-800"><MessageCircle size={12} /> WhatsApp</span>}
                                        {v.call > 0 && <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-stone-200 bg-stone-100 px-2 py-0.5 text-[11.5px] font-bold text-stone-700"><Phone size={12} /> Call</span>}
                                        <ChevronDown size={16} className={`shrink-0 text-stone-400 transition-transform ${on ? 'rotate-180' : ''}`} />
                                    </button>
                                    {on && (
                                        <div className="bg-stone-50/70 px-4 pb-4 pt-1 sm:px-5">
                                            <p className="text-[12.5px] text-stone-500">On the page for {clock(v.secs)} · went {v.scroll}% of the way down · visitor {v.person}, page view number {v.nth} from this browser</p>
                                            <ol className="mt-2 space-y-1">
                                                <li className="flex gap-3 text-[13.5px] text-stone-700"><span className="w-10 shrink-0 tabular-nums text-stone-400">0:00</span>Opened {v.page}</li>
                                                {v.events.map((e, i) => { const l = line(e); return (
                                                    <li key={i} className={`flex gap-3 text-[13.5px] ${l.strong ? 'font-semibold text-stone-900' : 'text-stone-700'}`}><span className="w-10 shrink-0 font-normal tabular-nums text-stone-400">{stamp(e.t)}</span>{l.text}</li>
                                                ); })}
                                            </ol>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </section>
                )}
            </>)}
        </div>
    );
}
