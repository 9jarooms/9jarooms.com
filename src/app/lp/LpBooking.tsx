'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import { addDays, format } from 'date-fns';
import BookingCalendar from '@/components/BookingCalendar';
import { CALENDAR_DAYS, phoneDigits, emailSuggestion, applyDiscount, nearDeal, type DiscountRuleLite, type NearDeal } from '@/lib/booking/limits';
import { paystackFee, withFee } from '@/lib/booking/paystack-fee';
import { trackLead } from '@/lib/meta-pixel';
import { visitEvent } from '@/lib/visit-track';
import WaButton, { onOpenWa, type WaAsk } from '../stay/WaButton';

// Booking on the sales page itself (owner, 18 Dec 2026): DATES FIRST. The guest picks the dates,
// the page shows every website room that is free for all of those nights (each kind of room is
// checked across all of its rooms, in every building), and they pay for the one they want.
// A room that is not free says so, with the nearest dates it is free.
//
// SPEED (owner, 18 Dec: "it takes way too long"): the page already holds every room's taken nights,
// so the answer shows the moment the second date is tapped, and the pay form opens the moment a
// room is tapped. /api/search (the /rooms search) confirms in the background and corrects the
// list and the price if anything differs; the Pay button waits for that confirmation, and
// /api/bookings checks everything once more before any money moves. WhatsApp is the second way in.

export type LpRoom = {
    slug: string;
    title: string;          // "Studio in Area 2 Garki"
    price: number;
    image: string;          // the card's picture (small)
    photos: string[];       // every picture of this kind of room, for the viewer
    kind: string;           // "Private studio. Your own kitchenette and bathroom."
    includes: string[];
    units: string[][];      // for each room of this kind, the nights it is taken (no room names)
    ask?: boolean;          // not a website room: never sold online, the guest asks for it on WhatsApp
    deals?: DiscountRuleLite[];   // the long-stay prices its buildings charge (30 nights for the monthly price)
};

// mode (the /stay split test, 20 Dec 2026): 'book' = pay here (the default, /lp and /stay/book);
// 'whatsapp' = the same dates and rooms, but the guest sends the room and dates to the team on
// WhatsApp instead of paying (/stay). `page` names the page in the message and in Meta's Lead event.

type Result = { available: boolean; freeRooms: number; total: number | null; reason?: string; propertyId?: string; roomTypeId?: string };
type Search = { results?: Record<string, Result>; online?: boolean; error?: string };

const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;
// what a stay costs: the nightly price, less the long-stay price where one applies (as the booking API charges)
const stayPrice = (r: LpRoom, n: number) => applyDiscount(n * r.price, n, r.deals || []);
const longStay = (r: LpRoom) => { const rule = (r.deals || [])[0]; return rule ? { nights: rule.min_nights, total: stayPrice(r, rule.min_nights) } : null; };

// "push someone when they see they are close" (owner, 22 Dec 2026): from 10 nights before a long-stay
// price starts, say what the longer stay costs, with one tap to take it.
function LongStayPush({ deal, nights, accent, onTake }: { deal: NearDeal; nights: number; accent: string; onTake?: () => void }) {
    const save = deal.now - deal.total;
    const more = `${deal.more} more night${deal.more === 1 ? '' : 's'}`;
    return (
        <div className="rounded-lg border border-[#ecd27a] bg-[#fff7d6] px-3.5 py-3 text-left text-[0.93rem] leading-snug text-[#3a3000]" data-push="long-stay">
            <p>
                <b>{save > 0 ? `Stay ${deal.nights} nights and pay less.` : save === 0 ? `Stay ${deal.nights} nights for the same price.` : `${more} gets you our ${deal.nights}-night price.`}</b>{' '}
                {deal.nights} nights is {naira(deal.total)} ({naira(deal.perNight)} a night).{' '}
                {save > 0 ? `Your ${nights} nights cost ${naira(deal.now)}, so you save ${naira(save)} and stay ${more}.`
                    : save === 0 ? `That is what your ${nights} nights cost, so the ${more} cost you nothing.`
                        : `Your ${nights} nights cost ${naira(deal.now)}.`}
            </p>
            {onTake && <button type="button" onClick={onTake} className="mt-1.5 text-[0.95rem] font-bold underline" style={{ color: accent }}>Change to {deal.nights} nights</button>}
        </div>
    );
}
const waLink = (n: string, text: string) => `https://wa.me/${n.replace(/[^0-9]/g, '').replace(/^0/, '234')}?text=${encodeURIComponent(text)}`;
const iso = (d: Date) => format(d, 'yyyy-MM-dd');
const day = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const D = 'lp-d font-bold uppercase';
const INPUT = 'mt-1 w-full rounded-lg border border-[#d6d6d6] bg-white px-3 py-3 text-[1rem] outline-none focus:border-[#008737]';

function Step({ n, accent, d = D, children }: { n: number; accent: string; d?: string; children: React.ReactNode }) {
    return (
        <p className="flex items-center gap-2.5 text-[1.08rem] font-bold text-[#111]">
            <span className={`${d} flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[0.95rem] text-white`} style={{ background: accent }}>{n}</span>{children}
        </p>
    );
}

// Every picture of one kind of room, full screen: arrows, swipe, Escape.
function Photos({ title, photos, start, onClose, d = D }: { title: string; photos: string[]; start: number; onClose: () => void; d?: string }) {
    const [i, setI] = useState(start);
    const touch = useRef<number | null>(null);
    const n = photos.length;
    const go = (d: number) => setI(x => (x + d + n) % n);
    useEffect(() => {
        const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); else if (e.key === 'ArrowRight') setI(x => (x + 1) % n); else if (e.key === 'ArrowLeft') setI(x => (x - 1 + n) % n); };
        window.addEventListener('keydown', key);
        const was = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', key); document.body.style.overflow = was; };
    }, [n, onClose]);
    const ARROW = 'absolute top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-[1.6rem] leading-none text-white backdrop-blur hover:bg-white/30';
    return (
        <div role="dialog" aria-modal="true" aria-label={`Photos of the ${title}`} data-sec="photos" className="fixed inset-0 z-[70] flex flex-col bg-black/95" onClick={onClose}>
            <div className="flex items-center justify-between gap-3 px-4 py-3 text-white" onClick={e => e.stopPropagation()}>
                <p className={`${d} min-w-0 truncate text-[1.05rem]`}>{title}</p>
                <div className="flex shrink-0 items-center gap-4">
                    <span className="text-[0.95rem] text-white/70">{i + 1} / {n}</span>
                    <button type="button" onClick={onClose} aria-label="Close photos" className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-[1.3rem] leading-none hover:bg-white/30">✕</button>
                </div>
            </div>
            <div className="relative min-h-0 flex-1" onClick={e => e.stopPropagation()}
                onTouchStart={e => { touch.current = e.touches[0].clientX; }}
                onTouchEnd={e => { if (touch.current == null) return; const dx = e.changedTouches[0].clientX - touch.current; touch.current = null; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1); }}>
                {/* the small copy (already loaded for the strip below) shows at once; the large one lands on top of it */}
                <div key={photos[i]} className="absolute inset-0 bg-contain bg-center bg-no-repeat" style={{ backgroundImage: `url("${thumb(photos[i])}")` }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={thumb(photos[i], 1400)} alt={`${title}, photo ${i + 1}`} className="h-full w-full object-contain" />
                </div>
                {/* the next one is fetched ahead, so a swipe does not wait */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {n > 1 && <img src={thumb(photos[(i + 1) % n], 1400)} alt="" aria-hidden className="hidden" />}
                {n > 1 && <button type="button" onClick={() => go(-1)} aria-label="Previous photo" className={`${ARROW} left-3`}>‹</button>}
                {n > 1 && <button type="button" onClick={() => go(1)} aria-label="Next photo" className={`${ARROW} right-3`}>›</button>}
            </div>
            {n > 1 && (
                <div className="flex gap-2 overflow-x-auto px-4 py-3" onClick={e => e.stopPropagation()}>
                    {photos.map((src, k) => (
                        <button key={src} type="button" onClick={() => setI(k)} aria-label={`Photo ${k + 1}`}
                            className={`relative h-14 w-20 shrink-0 overflow-hidden rounded-md ${k === i ? 'ring-2 ring-white' : 'opacity-55'}`}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={thumb(src)} alt="" className="h-full w-full object-cover" />
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

// a small copy of a listing photo (the storage resizes it): cards and thumbnails never pull the full file
export function thumb(src: string, width = 420) {
    return src.includes('/storage/v1/object/public/') ? `${src.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/')}?width=${width}&quality=70` : src;
}

// The WhatsApp pages (owner, 21 Dec 2026): tapping "Book on WhatsApp" on a room asks for the dates right
// there, then one more tap opens WhatsApp with the room and the dates already typed in.
function DatesSheet({ room, accent, d, btn, checkIn, checkOut, nights, summary, href, hrefNoDates, onDates, onSend, onChat, onClose, onLonger, canLonger }: {
    room: LpRoom; accent: string; d: string; btn: string; checkIn: Date | null; checkOut: Date | null; nights: number; summary: string;
    href: string; hrefNoDates: string; onDates: (a: Date, b: Date) => void; onSend: () => void; onChat: () => void; onClose: () => void; onLonger: (n: number) => void; canLonger: (n: number) => boolean;
}) {
    const deal = nearDeal(room.price, nights, room.deals);
    useEffect(() => {
        const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', key);
        const was = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', key); document.body.style.overflow = was; };
    }, [onClose]);
    return (
        <div role="dialog" aria-modal="true" aria-label={`Dates for the ${room.title}`} data-sec="dates" data-room-name={room.title}
            className="fixed inset-0 z-[65] flex items-end justify-center bg-black/55 sm:items-center sm:p-4" onClick={onClose}>
            <div className="flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:max-w-[440px] sm:rounded-3xl" onClick={e => e.stopPropagation()}>
                <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4">
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-[0.75rem] font-bold uppercase tracking-widest" style={{ color: accent }}>Book on WhatsApp</p>
                            <h3 className={`${d} mt-1 text-[1.4rem] leading-tight text-[#111]`}>What dates are you staying?</h3>
                            <p className="mt-1 text-[0.92rem] leading-snug text-[#555]">{room.title}, {naira(room.price)} a night</p>
                        </div>
                        <button type="button" onClick={onClose} aria-label="Close dates" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f1f1f1] text-[1.3rem] leading-none text-[#333] hover:bg-[#e6e6e6]">×</button>
                    </div>
                    <p className="mt-3 text-[0.95rem] text-[#444]">Tap the day you arrive, then the day you leave.</p>
                    <div className="mt-3 pb-4">
                        <BookingCalendar bare maxDaysAhead={CALENDAR_DAYS} selectedCheckIn={checkIn} selectedCheckOut={checkOut} availability={[]} onDateSelect={onDates} />
                    </div>
                </div>
                <div className="border-t border-[#eee] bg-white px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
                    <p className="mb-2.5 text-center text-[0.98rem] text-[#111]" aria-live="polite">
                        {nights > 0 ? <><b>{summary}</b> · <b>{naira(stayPrice(room, nights))}</b></> : <span className="text-[#666]">{checkIn ? 'Now tap the day you leave.' : 'Pick your two dates, then send.'}</span>}
                    </p>
                    {deal && canLonger(deal.nights) && <div className="mb-2.5"><LongStayPush deal={deal} nights={nights} accent={accent} onTake={() => onLonger(deal.nights)} /></div>}
                    {nights > 0 ? (
                        <a href={href} target="_blank" rel="noopener noreferrer" onClick={onSend} className={`${btn} py-4 text-[1.1rem] tracking-wide`} style={{ background: accent }}>Send on WhatsApp</a>
                    ) : (
                        <button type="button" disabled className={`${btn} py-4 text-[1.1rem] tracking-wide`} style={{ background: accent }}>Send on WhatsApp</button>
                    )}
                    <p className="mt-2 text-center text-[0.84rem] leading-snug text-[#777]">Your room and dates are typed in for you. Just press send.</p>
                    <a href={hrefNoDates} target="_blank" rel="noopener noreferrer" onClick={onChat} className="mt-2 block text-center text-[0.88rem] text-[#555] underline">Not sure of your dates yet? Chat with us</a>
                </div>
            </div>
        </div>
    );
}

// The pay-online page's WhatsApp pop-up (owner, 22 Dec 2026): before WhatsApp opens, say that replies are
// slow because of the number of messages, answer the usual worries and show the promise. Booking here is the
// first button; WhatsApp is always one tap away under it. A guest who needs a room today cannot book online,
// so for them WhatsApp is the first button.
const WORRIES: [string, string][] = [
    ['Will the room look like the photos?', 'Yes. You book a room type, and every room of that type has the same furniture and finish. Only the layout or the size may differ a little.'],
    ['Is there a caution fee?', 'No caution fee and no hidden charges. You see the full price before you pay, with the payment fee.'],
    ['How do I pay, and what do I get?', 'You pay by card or bank transfer through Paystack. You get the address and your caretaker’s number straight after.'],
    ['Does a chat hold the room for me?', 'No. A room is held only when it is paid for, so someone else can book it while you wait for our reply.'],
];
function WaSheet({ kind, accent, d, btn, stay, href, bookLabel, onBook, onSend, onClose }: {
    kind: WaAsk['kind']; accent: string; d: string; btn: string; stay: string; href: string; bookLabel: string; onBook: () => void; onSend: () => void; onClose: () => void;
}) {
    useEffect(() => {
        const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', key);
        const was = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', key); document.body.style.overflow = was; };
    }, [onClose]);
    const now = kind === 'today';
    const book = <button key="book" type="button" onClick={onBook} className={`${btn} py-3.5 text-[1.05rem] ${now ? 'border-2' : ''}`} style={now ? { background: '#fff', color: accent, borderColor: accent } : { background: accent }}>{bookLabel}</button>;
    const chat = <a key="chat" href={href} target="_blank" rel="noopener noreferrer" onClick={onSend} className={`${btn} py-3.5 text-[1.05rem] ${now ? '' : 'border-2'}`} style={now ? { background: accent } : { background: '#fff', color: accent, borderColor: accent }}>Continue to WhatsApp</a>;
    return (
        <div role="dialog" aria-modal="true" aria-label="Before you message us" data-sec="whatsapp"
            className="fixed inset-0 z-[65] flex items-end justify-center bg-black/55 sm:items-center sm:p-4" onClick={onClose}>
            <div className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:max-w-[460px] sm:rounded-3xl" onClick={e => e.stopPropagation()}>
                <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-5">
                    <div className="flex items-start justify-between gap-3">
                        <h3 className={`${d} text-[1.4rem] leading-tight text-[#111]`}>{now ? 'Need a room today? Message us.' : 'Our WhatsApp replies can be slow.'}</h3>
                        <button type="button" onClick={onClose} aria-label="Close" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f1f1f1] text-[1.3rem] leading-none text-[#333] hover:bg-[#e6e6e6]">×</button>
                    </div>
                    <p className="mt-2 text-[0.98rem] leading-relaxed text-[#444]">
                        {now ? 'Online booking starts from tomorrow, so we check today’s rooms for you on WhatsApp. We get a lot of messages every day, so our reply can be slow.'
                            : 'We get a lot of messages every day, so it can take us a while to reply. You do not have to wait for us. You can book and pay here in about two minutes.'}
                    </p>
                    {stay && !now && <p className="mt-3 rounded-lg bg-gray-50 px-3.5 py-2.5 text-[0.95rem] font-bold text-[#111]">{stay}</p>}
                    <div className="mt-4 rounded-2xl border-2 border-[#9BE870] bg-[#f4fcef] px-4 py-3.5">
                        <p className="text-[1rem] font-bold text-[#0c1a0e]">Our move-or-refund promise</p>
                        <p className="mt-1 text-[0.95rem] leading-relaxed text-[#333]">Check the room when you arrive. If you are not happy, tell us within 1 hour. We move you to another room of the same kind if one is free. If you would rather leave, we refund you.</p>
                    </div>
                    <p className="mt-5 text-[0.8rem] font-bold uppercase tracking-widest text-[#777]">What people ask us most</p>
                    <dl className="mt-2 divide-y divide-[#eee]">
                        {WORRIES.map(([q, a]) => (
                            <div key={q} className="py-3">
                                <dt className="text-[0.98rem] font-bold text-[#111]">{q}</dt>
                                <dd className="mt-0.5 text-[0.93rem] leading-relaxed text-[#555]">{a}</dd>
                            </div>
                        ))}
                    </dl>
                </div>
                <div className="space-y-2.5 border-t border-[#eee] bg-white px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
                    {now ? [chat, book] : [book, chat]}
                </div>
            </div>
        </div>
    );
}

export default function LpBooking({ rooms, whatsapp, accent, accentDark, today, online, mode = 'book', page = 'lp', refCode, look = 'lp', gate = false }: { rooms: LpRoom[]; whatsapp: string; accent: string; accentDark: string; today: string; online: boolean; mode?: 'book' | 'whatsapp'; page?: string; refCode?: string; look?: 'lp' | 'site'; gate?: boolean }) {
    // look 'site' (/stay, owner 20 Dec 2026): the main website's style (its font, no capitals, flat buttons,
    // light grey borders) instead of the sales-page template's
    const site = look === 'site';
    const d = site ? 'font-bold tracking-tight' : D;
    const lift = (px: number) => (site ? 'none' : `0 ${px}px 0 ${accentDark}`);
    const line = site ? '#e5e7eb' : '#e2dfd7';
    const [checkIn, setCheckIn] = useState<Date | null>(null);
    const [checkOut, setCheckOut] = useState<Date | null>(null);
    const [search, setSearch] = useState<Search | null>(null);
    const [searchFor, setSearchFor] = useState('');
    const [slug, setSlug] = useState('');
    const [name, setName] = useState('');
    const [phone, setPhone] = useState('');
    const [email, setEmail] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [newTotal, setNewTotal] = useState<{ key: string; total: number } | null>(null);
    const [nudge, setNudge] = useState(false);
    const [viewing, setViewing] = useState<{ slug: string; at: number } | null>(null);
    const [asking, setAsking] = useState('');                  // the room whose dates pop-up is open
    const [waAskFor, setWaAskFor] = useState<WaAsk | null>(null);   // the WhatsApp pop-up (gate pages only)
    const datesRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    const nights = checkIn && checkOut ? Math.round((checkOut.getTime() - checkIn.getTime()) / 86400000) : 0;
    const ci = checkIn ? iso(checkIn) : '', co = checkOut ? iso(checkOut) : '';
    const stayKey = nights > 0 ? `${ci}|${co}` : '';
    const pickKey = stayKey && slug ? `${slug}|${stayKey}` : '';

    // what the page already knows about each room's nights
    const unitSets = useMemo(() => new Map(rooms.map(r => [r.slug, r.units.map(u => new Set(u))])), [rooms]);
    const freeUnits = (r: LpRoom, start: Date, n: number) => {
        const nightsOf = Array.from({ length: n }, (_, i) => iso(addDays(start, i)));
        return (unitSets.get(r.slug) || []).filter(u => nightsOf.every(d => !u.has(d))).length;
    };
    const first = day(today), last = addDays(first, CALENDAR_DAYS);
    // online stays start tomorrow, so a pay page never offers dates that begin today
    const earliest = mode === 'whatsapp' ? first : addDays(first, 1);
    const nearest = (r: LpRoom, start: Date, n: number): Date | null => {
        for (let k = 1; k <= 60; k++) {
            const later = addDays(start, k), earlier = addDays(start, -k);
            if (addDays(later, n) <= last && freeUnits(r, later, n) > 0) return later;
            if (earlier >= earliest && freeUnits(r, earlier, n) > 0) return earlier;
        }
        return null;
    };
    // a night nobody can book: every room of every kind is taken
    const fullNights = useMemo(() => {
        const sets = [...unitSets.values()].flat();
        const all = new Set(sets.flatMap(s => [...s]));
        return [...all].filter(d => sets.length > 0 && sets.every(s => s.has(d)))
            .map(d => ({ id: `lp:${d}`, room_id: 'lp', date: d, status: 'booked' as const, booking_id: null }));
    }, [unitSets]);
    // every room of every kind, for the calendar: dark grey = all booked, light grey = some booked,
    // and a stay can only run as long as ONE room stays free
    const allUnits = useMemo(() => rooms.flatMap(r => r.units), [rooms]);

    // wake the server as the page opens, so the first real check is not the slow one
    useEffect(() => { fetch('/api/search?warm=1').catch(() => { }); }, []);
    // back from Paystack with the Back button: the phone shows this page again as it was left, with the
    // Pay button still saying "Opening payment…". Wake it up.
    useEffect(() => {
        const back = (e: PageTransitionEvent) => { if (e.persisted) setBusy(false); };
        window.addEventListener('pageshow', back);
        return () => window.removeEventListener('pageshow', back);
    }, []);
    // every room is asked for on WhatsApp (the /stay WhatsApp page): nothing to check with the server
    const allAsk = rooms.every(r => r.ask);
    // the WhatsApp pages: no calendar step first. A tap on a room asks for the dates in a pop-up.
    const simple = mode === 'whatsapp' && allAsk;

    // dates picked: the server's answer (one room free for every night, and the exact price)
    useEffect(() => {
        if (!stayKey || allAsk) return;
        const [a, b] = stayKey.split('|');
        let gone = false;
        const done = (s: Search) => { if (!gone) { setSearch(s); setSearchFor(stayKey); } };
        fetch(`/api/search?in=${a}&out=${b}`)
            .then(r => r.json().catch(() => null))
            .then((s: Search | null) => done(s && (s.results || s.error) ? s : { error: 'Could not check these dates. Please try again.' }))
            .catch(() => done({ error: 'Could not check these dates. Please try again.' }));
        return () => { gone = true; };
    }, [stayKey, allAsk]);

    const confirming = !!stayKey && searchFor !== stayKey;      // the server has not answered yet
    const found = !!stayKey && !confirming ? search : null;
    const confirmed = found?.results || null;
    // shown at once from what the page knows; replaced by the server's answer when it lands
    const shownResults = useMemo<Record<string, Result> | null>(() => {
        if (!stayKey || !checkIn) return null;
        if (confirmed) return confirmed;
        if (found?.error) return null;
        return Object.fromEntries(rooms.filter(r => !r.ask).map(r => { const n = freeUnits(r, checkIn, nights); return [r.slug, { available: n > 0, freeRooms: n, total: n > 0 ? stayPrice(r, nights) : null }]; }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stayKey, confirmed, found?.error, rooms]);
    const isFree = (r: LpRoom) => !r.ask && !!shownResults?.[r.slug]?.available;
    const online_ = rooms.filter(r => !r.ask);
    const freeCount = shownResults ? online_.filter(isFree).length : 0;
    // free rooms first, then the rooms we check on WhatsApp, then the ones that are taken (page order inside each)
    const shown = shownResults ? [...rooms.filter(isFree), ...rooms.filter(r => r.ask), ...online_.filter(r => !isFree(r))] : rooms;

    const room = rooms.find(r => r.slug === slug) || null;
    const picked = room ? shownResults?.[room.slug] : null;
    const sure = room ? confirmed?.[room.slug] : null;          // the server's word on the picked room
    const total = newTotal?.key === pickKey ? newTotal.total : picked?.total ?? (room ? stayPrice(room, nights) : 0);
    const payOnline = mode === 'book' && (found?.online ?? online);
    const phoneOk = !!phoneDigits(phone);
    const emailOk = EMAIL.test(email.trim());
    const emailFix = email ? emailSuggestion(email) : null;
    const canPay = payOnline && !!sure?.available && !!sure.propertyId && !!sure.roomTypeId && name.trim().length >= 2 && phoneOk && emailOk && !busy;
    const stayText = checkIn && checkOut ? `${format(checkIn, 'EEE d MMM')} to ${format(checkOut, 'EEE d MMM')}` : '';
    const nightsText = `${nights} night${nights === 1 ? '' : 's'}`;
    const ref = refCode ? ` (Ref: ${refCode})` : '';
    const waAsk = waLink(whatsapp, `Hi 9jaRooms, I have a question about your rooms${stayText ? ` for ${stayText}` : ''}.${ref}`);
    // the team gets the room, the dates and how long, already typed in (owner, 20 Dec 2026)
    const waFor = (r: LpRoom) => waLink(whatsapp, stayText
        ? `Hi 9jaRooms, I am looking for the ${r.title} (${naira(r.price)} a night) from ${stayText}, ${nightsText}${stayPrice(r, nights) < nights * r.price ? `, at the long-stay price of ${naira(stayPrice(r, nights))}` : ''}. Is it free?${ref}`
        : `Hi 9jaRooms, I am looking for the ${r.title} (${naira(r.price)} a night). Which dates are free?${ref}`);
    // for the owner's Visitors screen: the dates a visitor chose, and what came back for them
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { if (stayKey) visitEvent('dates', `${ci} to ${co}`, { s: 'rooms' }); }, [stayKey]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { if (stayKey && confirmed) visitEvent('results', `${freeCount} of ${online_.length} room types free`, { s: 'rooms' }); }, [stayKey, !!confirmed]);
    const lead = (r: LpRoom) => trackLead({ content_name: r.title, page, nights: nights || undefined, value: nights ? stayPrice(r, nights) : undefined });

    const setDates = (a: Date, b: Date) => { setCheckIn(a); setCheckOut(b); setSlug(''); setError(''); setNewTotal(null); };
    // phones: the rooms are below the calendar, so bring them into view once the dates are in
    useEffect(() => {
        if (stayKey && !simple && typeof window !== 'undefined' && window.innerWidth < 1024) listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, [stayKey, simple]);
    const askDates = () => {
        datesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setNudge(true); setTimeout(() => setNudge(false), 1600);
    };

    const pay = async () => {
        if (!room || !sure?.available || !sure.propertyId || !sure.roomTypeId) return;
        if (name.trim().length < 2) return setError('Please enter your full name.');
        if (!phoneOk) return setError('Enter your WhatsApp number, so we can send you the address.');
        if (!emailOk) return setError('Enter your email. We send your booking confirmation there.');
        setBusy(true); setError('');
        try {
            const res = await fetch('/api/bookings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    propertyId: sure.propertyId, roomTypeId: sure.roomTypeId, mode: 'single',
                    guestName: name.trim(), guestPhone: phone, guestEmail: email.trim(),
                    checkIn: ci, checkOut: co, marketingConsent: false, expectedTotal: total, linkCode: null,
                }),
            });
            const data = await res.json().catch(() => ({}));
            // the price changed while they were typing: show the new one and let them tap Pay again
            if (res.status === 409 && data.priceChanged && typeof data.total === 'number') { setNewTotal({ key: pickKey, total: data.total }); throw new Error(data.error); }
            if (!res.ok) throw new Error(data.error || 'Could not start the payment. Please try again.');
            if (!data.paystackUrl) throw new Error('Could not start the payment. Please try again.');
            window.location.href = data.paystackUrl;
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
            setBusy(false);
        }
    };

    const BTN = `${d} flex w-full items-center justify-center ${site ? 'rounded-xl' : 'rounded-lg'} px-4 text-white transition disabled:opacity-45`;
    const seen = viewing ? rooms.find(r => r.slug === viewing.slug) : null;
    const asked = asking ? rooms.find(r => r.slug === asking) : null;
    const closeAsk = () => setAsking('');
    // the WhatsApp pop-up: any WhatsApp button on the page opens it, also the ones outside this component
    useEffect(() => (gate ? onOpenWa(setWaAskFor) : undefined), [gate]);
    const closeWa = useCallback(() => setWaAskFor(null), []);
    const waRoom = waAskFor?.kind === 'room' ? rooms.find(r => r.slug === waAskFor.slug) || null : null;
    const waToday = waLink(whatsapp, `Hi 9jaRooms, I need a room for today. Which rooms are free?${ref}`);
    const waSend = () => { if (waRoom) lead(waRoom); else trackLead({ content_name: waAskFor?.kind === 'today' ? 'Room for today' : 'Question', page }); setTimeout(closeWa, 400); };
    // back to booking here: the room they asked about if it is free, the list if the dates are in, else the calendar
    const waBook = () => {
        const take = waRoom && isFree(waRoom) ? waRoom.slug : '';
        if (take && take !== slug) { setSlug(take); setError(''); setNewTotal(null); }
        closeWa();
        setTimeout(() => {
            const card = take && listRef.current?.querySelector(`[data-room="${CSS.escape(take)}"]`);
            if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
            else if (freeCount > 0) listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            else askDates();
        }, 60);
    };
    // the long-stay push: keep the check-in, move the check-out (only as far as the calendar reads)
    const canStay = (n: number) => !!checkIn && addDays(checkIn, n) <= addDays(new Date(), CALENDAR_DAYS);
    const longer = (n: number) => { if (checkIn && canStay(n)) { setDates(checkIn, addDays(checkIn, n)); visitEvent('btn', `Change to ${n} nights`, { s: 'rooms' }); } };

    return (
        <div className={simple ? 'mt-7 max-w-[760px]' : 'mt-9 grid gap-8 lg:grid-cols-[400px_1fr] lg:items-start lg:gap-10'}>
            {asked && (
                <DatesSheet room={asked} accent={accent} d={d} btn={BTN} checkIn={checkIn} checkOut={checkOut} nights={nights} summary={`${stayText} · ${nightsText}`}
                    href={waFor(asked)} hrefNoDates={waLink(whatsapp, `Hi 9jaRooms, I am looking for the ${asked.title} (${naira(asked.price)} a night). Which dates are free?${ref}`)}
                    onDates={setDates} onLonger={longer} canLonger={canStay} onSend={() => { lead(asked); setTimeout(closeAsk, 400); }} onChat={() => { trackLead({ content_name: asked.title, page }); setTimeout(closeAsk, 400); }} onClose={closeAsk} />
            )}
            {waAskFor && (
                <WaSheet kind={waAskFor.kind} accent={accent} d={d} btn={BTN} href={waAskFor.kind === 'today' ? waToday : waRoom ? waFor(waRoom) : waAsk}
                    stay={waRoom ? `${waRoom.title}, ${isFree(waRoom) ? `free ${stayText} (${naira(shownResults?.[waRoom.slug]?.total ?? stayPrice(waRoom, nights))})` : `${naira(waRoom.price)} a night`}` : ''}
                    bookLabel={waAskFor.kind === 'today' ? 'Book from tomorrow here' : waRoom && isFree(waRoom) ? 'Book this room here now' : freeCount > 0 ? 'Choose a free room here' : shownResults ? 'Pick other dates here' : 'Check my dates and book here'}
                    onBook={waBook} onSend={waSend} onClose={closeWa} />
            )}
            {seen && viewing && <Photos title={seen.title} photos={seen.photos} start={viewing.at} onClose={() => setViewing(null)} d={d} />}

            {/* 1. the dates (not on the WhatsApp pages: there the dates are asked for when a room is tapped) */}
            {!simple && <div ref={datesRef} className="rounded-2xl border bg-white p-5 shadow-[0_10px_30px_rgba(0,0,0,0.06)] transition lg:sticky lg:top-6"
                style={{ borderColor: nudge ? accent : '#ddd', boxShadow: nudge ? `0 0 0 3px ${accent}33` : undefined }}>
                <Step n={1} accent={accent} d={d}>When are you staying?</Step>
                <p className="mt-1.5 text-[0.92rem] text-[#666]">Tap the day you arrive, then the day you leave.</p>
                <div className="mt-4">
                    <BookingCalendar fromTomorrow maxDaysAhead={CALENDAR_DAYS} selectedCheckIn={checkIn} selectedCheckOut={checkOut}
                        availability={fullNights} rooms={allUnits} onDateSelect={setDates} />
                </div>
                {/* no same-day bookings online (owner, 22 Dec 2026): today goes to WhatsApp */}
                <p className="mt-3 rounded-lg bg-[#f6f6f4] px-3 py-2.5 text-center text-[0.9rem] leading-snug text-[#444]">
                    Online booking starts from tomorrow. Need a room today? {gate ? <WaButton href={waToday} ask={{ kind: 'today' }} icon={0} className="font-bold underline" style={{ color: accent }}>Message us on WhatsApp</WaButton> : <a href={waToday} target="_blank" rel="noopener noreferrer" onClick={() => trackLead({ content_name: 'Room for today', page })} className="font-bold underline" style={{ color: accent }}>Message us on WhatsApp</a>}
                </p>
                {gate ? (
                    <div className="mt-4 border-t border-[#eee] pt-4 text-center">
                        <p className="text-[0.95rem] text-[#555]">Have a question first?</p>
                        <WaButton href={waAsk} className="btn-press mt-2 flex w-full items-center justify-center gap-2 rounded-xl border-2 bg-white px-4 py-3 text-[1rem] font-bold" style={{ color: accent, borderColor: accent }}>Chat with us on WhatsApp</WaButton>
                    </div>
                ) : <p className="mt-4 border-t border-[#eee] pt-4 text-center text-[0.95rem] text-[#555]">
                    Have a question first? <a href={waAsk} target="_blank" rel="noopener noreferrer" onClick={() => trackLead({ content_name: 'Question', page })} className="font-bold underline" style={{ color: accent }}>Chat with us on WhatsApp</a>
                </p>}
            </div>}

            {/* 2. the rooms free for those dates, 3. pay */}
            <div ref={listRef} className="scroll-mt-20" data-state={!stayKey ? 'idle' : confirming ? 'instant' : 'confirmed'}>
                {!simple && <Step n={2} accent={accent} d={d}>{stayKey ? `Rooms for ${stayText}` : 'Choose your room'}</Step>}
                <p className="mt-1.5 text-[0.95rem] text-[#555]">
                    {simple ? (stayKey ? `Your dates: ${stayText}, ${nightsText}. Tap a room to send them, or to change them.` : '')
                        : online_.length === 0 ? (stayKey ? `Tap a room. Your dates (${nightsText}) go with it, and we tell you on WhatsApp what is available.` : 'Pick your dates above, then tap a room. Your room and dates go to us on WhatsApp, already typed in.')
                        : !stayKey ? 'Pick your dates first. We check every room and show you the ones that are free.'
                        : found?.error ? ''
                            : freeCount > 0 ? `${freeCount} of our ${online_.length} room types ${freeCount === 1 ? 'is' : 'are'} free for your ${nightsText}.${online_.length < rooms.length ? ' We check the others for you on WhatsApp.' : ''}`
                                : online_.length ? 'No room is free online for those exact dates. Here are the closest dates for each room.' : ''}
                </p>

                {found?.error && (
                    <div className="mt-4 rounded-lg bg-red-50 px-3.5 py-3 text-[0.98rem] text-red-700">
                        <p>{found.error}</p>
                        <a href={waAsk} target="_blank" rel="noopener noreferrer" onClick={() => trackLead({ content_name: 'Question', page })} className="mt-1 block font-bold underline">Ask us on WhatsApp</a>
                    </div>
                )}

                <div className="mt-4 space-y-3">
                    {shown.map(r => {
                        const res = shownResults?.[r.slug];
                        const ok = !!res?.available;
                        const on = r.slug === slug && ok;
                        const gone = !!shownResults && !ok && !r.ask;
                        const next = gone && checkIn ? nearest(r, checkIn, nights) : null;
                        const at = Math.max(0, r.photos.indexOf(r.image));
                        return (
                            <div key={r.slug} data-room={r.slug} data-room-name={r.title} data-free={shownResults ? String(ok) : ''} className={`scroll-mt-20 overflow-hidden ${site ? 'rounded-2xl' : 'rounded-xl'} border-2 bg-white transition`}
                                style={{ borderColor: on ? accent : line, boxShadow: on ? (site ? `0 0 0 3px ${accent}22` : lift(4)) : 'none' }}>
                                <div className="flex">
                                    <button type="button" onClick={() => setViewing({ slug: r.slug, at })} aria-label={`See photos of the ${r.title}`}
                                        className={`relative w-[104px] shrink-0 self-stretch bg-[#eee] sm:w-[190px] ${gone ? 'opacity-60 grayscale' : ''}`}>
                                        <Image src={thumb(r.image)} alt={r.title} fill sizes="(max-width: 640px) 104px, 190px" className="object-cover" />
                                        <span className="absolute bottom-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[0.72rem] font-bold text-white sm:text-[0.78rem]">{r.photos.length > 1 ? `${r.photos.length} photos` : 'Photo'}</span>
                                    </button>
                                    <div className="min-w-0 flex-1 px-3.5 py-3 sm:px-5 sm:py-4">
                                        <p className={`${d} text-[1.12rem] leading-tight sm:text-[1.3rem] ${gone ? 'text-[#777]' : 'text-[#111]'}`}>{r.title}</p>
                                        <p className="mt-1 text-[0.88rem] leading-snug text-[#555] sm:text-[0.95rem]">{r.kind}</p>
                                        {gate && r.units.length > 1 && <p className="mt-0.5 text-[0.88rem] leading-snug text-[#555] sm:text-[0.95rem]">{r.units.length} rooms of this type. Same furniture, same price.</p>}
                                        {ok && res?.total != null ? (
                                            <p className="mt-2 text-[1.05rem] text-[#111]"><b>{naira(res.total)}</b> <span className="text-[#666]">for {nightsText}</span>
                                                {res.freeRooms === 1 && <span className="ml-2 inline-block whitespace-nowrap rounded bg-[#FFE45C] px-1.5 py-0.5 align-middle text-[0.78rem] font-bold text-[#111]">Only 1 left</span>}</p>
                                        ) : r.ask && nights > 0 ? (
                                            <p className="mt-2 text-[1.05rem] text-[#111]"><b>{naira(stayPrice(r, nights))}</b> <span className="text-[#666]">for {nightsText}</span> <span className="text-[0.85rem] text-[#888]">({naira(stayPrice(r, nights) / nights)} a night)</span></p>
                                        ) : (
                                            <p className="mt-2 text-[1.05rem] text-[#111]"><b>{naira(r.price)}</b> <span className="text-[#666]">a night</span></p>
                                        )}
                                        {(() => { const m = longStay(r); return m && nights < m.nights ? <p className="mt-0.5 text-[0.85rem] text-[#666]">Staying longer? {m.nights} nights for <b className="text-[#333]">{naira(m.total)}</b>.</p> : null; })()}
                                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                                            <button type="button" onClick={() => setViewing({ slug: r.slug, at })} className="text-[0.95rem] font-bold underline text-[#333]">See photos</button>
                                            {!shownResults && !r.ask && <button type="button" onClick={askDates} className="text-[0.95rem] font-bold underline" style={{ color: accent }}>Check my dates</button>}
                                            {gate && !ok && <WaButton href={waFor(r)} ask={{ kind: 'room', slug: r.slug }} icon={15} className="inline-flex items-center gap-1 text-[0.95rem] font-bold text-[#333] underline">Ask on WhatsApp</WaButton>}
                                        </div>
                                        {ok && !on && mode === 'book' && (
                                            <button type="button" onClick={() => { setSlug(r.slug); setError(''); setNewTotal(null); }} className={`${BTN} mt-3 py-3 text-[1rem] tracking-wide sm:max-w-[260px]`}
                                                style={{ background: accent, boxShadow: lift(4) }}>Book this room</button>
                                        )}
                                        {gate && ok && !on && <WaButton href={waFor(r)} ask={{ kind: 'room', slug: r.slug }} className="btn-press mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border-2 bg-white px-3 py-2.5 text-[0.95rem] font-bold sm:max-w-[260px]" style={{ color: accent, borderColor: accent }}>Ask on WhatsApp</WaButton>}
                                        {/* WhatsApp page: one tap sends the room and the dates to the team */}
                                        {((ok && mode === 'whatsapp') || r.ask) && (
                                            <>
                                                {r.ask && mode === 'book' && !!shownResults && <p className="mt-2 text-[0.92rem] text-[#555]">We check these dates for you on WhatsApp.</p>}
                                                {simple ? (
                                                    <button type="button" onClick={() => setAsking(r.slug)} className={`${BTN} mt-3 py-3 text-[1rem] tracking-wide sm:max-w-[300px]`}
                                                        style={{ background: accent, boxShadow: lift(4) }}>Book on WhatsApp</button>
                                                ) : (
                                                    <a href={waFor(r)} target="_blank" rel="noopener noreferrer" onClick={() => lead(r)} className={`${BTN} mt-3 py-3 text-[1rem] tracking-wide sm:max-w-[300px]`}
                                                        style={{ background: accent, boxShadow: lift(4) }}>{r.ask && mode === 'book' ? 'Ask for these dates' : 'Book on WhatsApp'}</a>
                                                )}
                                            </>
                                        )}
                                        {gone && (
                                            <div className="mt-2">
                                                <p className="text-[0.92rem] font-bold text-red-700">{res?.reason === 'min_stay' ? 'Needs a longer stay than this.' : 'Not free for these dates.'}</p>
                                                {next && (
                                                    <button type="button" onClick={() => setDates(next, addDays(next, nights))} className="mt-1 text-left text-[0.95rem] font-bold underline" style={{ color: accent }}>
                                                        Free {format(next, 'EEE d MMM')} to {format(addDays(next, nights), 'EEE d MMM')}. See these dates
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {on && (
                                    <div className="border-t border-[#eee] px-4 py-5 sm:px-5">
                                        <Step n={3} accent={accent} d={d}>{payOnline ? 'Book and pay' : 'Book your dates'}</Step>
                                        {r.includes.length > 0 && (
                                            <ul className="mt-3 grid gap-x-5 gap-y-1.5 text-[0.93rem] text-[#444] sm:grid-cols-2">
                                                {r.includes.map(t => <li key={t} className="flex gap-2"><span className="font-bold" style={{ color: accent }}>✓</span><span>{t}</span></li>)}
                                            </ul>
                                        )}
                                        {(() => {
                                            // only when the longer stay can really be had: inside the calendar, and one room free for all of it
                                            const deal = nearDeal(r.price, nights, r.deals);
                                            return deal && checkIn && canStay(deal.nights) && freeUnits(r, checkIn, deal.nights) > 0
                                                ? <div className="mt-4"><LongStayPush deal={deal} nights={nights} accent={accent} onTake={() => longer(deal.nights)} /></div> : null;
                                        })()}
                                        <div className={`mt-4 space-y-1 rounded-lg ${site ? 'bg-gray-50' : 'bg-[#f6f4ef]'} px-3.5 py-3 text-[0.98rem] text-[#333]`}>
                                            <p className="flex justify-between gap-3"><span>{stayText}</span><span className="shrink-0">{nightsText}</span></p>
                                            <p className="flex justify-between"><span>Room</span><span>{naira(total)}</span></p>
                                            {total < nights * r.price && <p className="flex justify-between text-[0.9rem] font-medium text-green-700"><span>Long-stay price</span><span>You save {naira(nights * r.price - total)}</span></p>}
                                            {payOnline && <p className="flex justify-between"><span>Payment fee (Paystack)</span><span>{naira(paystackFee(total))}</span></p>}
                                            <p className={`flex justify-between border-t ${site ? 'border-gray-200' : 'border-[#e2dfd7]'} pt-1.5 font-bold text-[#111]`}><span>{payOnline ? 'You pay' : 'Total'}</span><span>{naira(payOnline ? withFee(total) : total)}</span></p>
                                        </div>
                                        {gate && (
                                            <p className="mt-3 rounded-lg border border-green-200 bg-green-50 px-3.5 py-3 text-[0.93rem] leading-snug text-[#333]" data-note="room-type">
                                                <b>You are paying for this room type, not one exact room.</b> We give you a free room of this type. The furniture, the finish and the price are the same in all of them. The layout or the size may differ a little.
                                            </p>
                                        )}
                                        {payOnline ? (
                                            <div className="mt-4 space-y-3">
                                                <div className="grid gap-3 sm:grid-cols-2">
                                                    <label className="block text-[0.9rem] font-medium text-[#333]">Full name
                                                        <input value={name} onChange={e => setName(e.target.value)} autoComplete="name" className={INPUT} />
                                                    </label>
                                                    <label className="block text-[0.9rem] font-medium text-[#333]">WhatsApp number
                                                        <input value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" className={INPUT} />
                                                        {phone && !phoneOk && <span className="mt-1 block text-[0.85rem] font-normal text-red-600">Enter the full number, at least 10 digits.</span>}
                                                    </label>
                                                </div>
                                                <label className="block text-[0.9rem] font-medium text-[#333]">Email <span className="font-normal text-[#888]">(we send your booking confirmation here)</span>
                                                    <input value={email} onChange={e => setEmail(e.target.value)} type="email" inputMode="email" autoComplete="email" required className={INPUT} />
                                                    {email && !emailOk && <span className="mt-1 block text-[0.85rem] font-normal text-red-600">Enter a full email address, like name@gmail.com.</span>}
                                                    {emailFix && <button type="button" onClick={() => setEmail(emailFix)} className="mt-1 block text-left text-[0.85rem] font-normal text-amber-700 underline">Did you mean {emailFix}?</button>}
                                                </label>
                                                {error && <p className="text-[0.92rem] text-red-600">{error}</p>}
                                                <button type="button" onClick={pay} disabled={!canPay} className={`${BTN} py-4 text-[1.15rem] tracking-wide`}
                                                    style={{ background: accent, boxShadow: lift(5) }}>
                                                    {busy ? 'Opening payment…' : `Pay ${naira(withFee(total))} securely`}
                                                </button>
                                                <p className="text-center text-[0.82rem] leading-snug text-[#777]">Paid through Paystack. Your room is held for 10 minutes while you pay. You get the address and your caretaker&apos;s number straight after. By paying you agree to our <a href="/terms" target="_blank" className="underline">booking terms</a>.</p>
                                                {gate && <WaButton href={waFor(r)} ask={{ kind: 'room', slug: r.slug }} className="btn-press flex w-full items-center justify-center gap-2 rounded-xl border-2 bg-white px-4 py-3 text-[0.98rem] font-bold" style={{ color: accent, borderColor: accent }}>Ask us on WhatsApp first</WaButton>}
                                            </div>
                                        ) : (
                                            <div className="mt-4">
                                                <a href={waFor(r)} target="_blank" rel="noopener noreferrer" onClick={() => lead(r)} className={`${BTN} py-4 text-[1.1rem] tracking-wide`}
                                                    style={{ background: accent, boxShadow: lift(5) }}>Book these dates on WhatsApp</a>
                                                <p className="mt-3 text-center text-[0.82rem] leading-snug text-[#777]">Your room and dates are already typed in. We send your payment link there.</p>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>

                {simple && (
                    <p className="mt-5 text-[0.95rem] text-[#555]">Have a question first? <a href={waAsk} target="_blank" rel="noopener noreferrer" onClick={() => trackLead({ content_name: 'Question', page })} className="font-bold underline" style={{ color: accent }}>Chat with us on WhatsApp</a></p>
                )}
                {shownResults && freeCount === 0 && !allAsk && (
                    <p className="mt-4 text-[0.98rem] text-[#555]">Need those exact dates? {gate ? <WaButton href={waAsk} icon={0} className="font-bold underline" style={{ color: accent }}>Ask us on WhatsApp</WaButton> : <a href={waAsk} target="_blank" rel="noopener noreferrer" onClick={() => trackLead({ content_name: 'Question', page })} className="font-bold underline" style={{ color: accent }}>Ask us on WhatsApp</a>}. We may be able to split your stay between two rooms.</p>
                )}
            </div>
        </div>
    );
}
