'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import { addDays, format } from 'date-fns';
import BookingCalendar from '@/components/BookingCalendar';
import { CALENDAR_DAYS, phoneDigits } from '@/lib/booking/limits';
import { paystackFee, withFee } from '@/lib/booking/paystack-fee';

// Booking on the sales page itself (owner, 18 Dec 2026): DATES FIRST. The guest picks the dates,
// the page shows every website room that is free for all of those nights (each kind of room is
// checked across all of its rooms, in every building), and they pay for the one they want.
// A room that is not free says so, with the nearest dates it is free.
// Nothing new happens when money moves: the list comes from /api/search (the /rooms search), the
// chosen room is checked again by /api/quote and the payment is started by /api/bookings, the same
// calls the room pages use. WhatsApp stays as the second way in.

export type LpRoom = {
    slug: string;
    title: string;          // "Studio in Area 2 Garki"
    price: number;
    image: string;
    kind: string;           // "Private studio. Your own kitchenette and bathroom."
    includes: string[];
    units: string[][];      // for each room of this kind, the nights it is taken (no room names)
};

type Result = { available: boolean; freeRooms: number; total: number | null; reason?: string };
type Search = { results?: Record<string, Result>; online?: boolean; error?: string };
type Quote = { available: boolean; propertyId?: string; roomTypeId?: string; total?: number; live?: boolean; online?: boolean; message?: string };

const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;
const waLink = (n: string, text: string) => `https://wa.me/${n.replace(/[^0-9]/g, '').replace(/^0/, '234')}?text=${encodeURIComponent(text)}`;
const iso = (d: Date) => format(d, 'yyyy-MM-dd');
const day = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const D = 'lp-d font-bold uppercase';
const INPUT = 'mt-1 w-full rounded-lg border border-[#d6d6d6] bg-white px-3 py-3 text-[1rem] outline-none focus:border-[#008737]';

function Step({ n, accent, children }: { n: number; accent: string; children: React.ReactNode }) {
    return (
        <p className="flex items-center gap-2.5 text-[1.08rem] font-bold text-[#111]">
            <span className={`${D} flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[0.95rem] text-white`} style={{ background: accent }}>{n}</span>{children}
        </p>
    );
}

export default function LpBooking({ rooms, whatsapp, accent, accentDark, today }: { rooms: LpRoom[]; whatsapp: string; accent: string; accentDark: string; today: string }) {
    const [checkIn, setCheckIn] = useState<Date | null>(null);
    const [checkOut, setCheckOut] = useState<Date | null>(null);
    const [search, setSearch] = useState<Search | null>(null);
    const [searchFor, setSearchFor] = useState('');
    const [slug, setSlug] = useState('');
    const [quote, setQuote] = useState<Quote | null>(null);
    const [quoteFor, setQuoteFor] = useState('');
    const [name, setName] = useState('');
    const [phone, setPhone] = useState('');
    const [email, setEmail] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [newTotal, setNewTotal] = useState<{ key: string; total: number } | null>(null);
    const [nudge, setNudge] = useState(false);
    const datesRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    const nights = checkIn && checkOut ? Math.round((checkOut.getTime() - checkIn.getTime()) / 86400000) : 0;
    const ci = checkIn ? iso(checkIn) : '', co = checkOut ? iso(checkOut) : '';
    const stayKey = nights > 0 ? `${ci}|${co}` : '';
    const pickKey = stayKey && slug ? `${slug}|${stayKey}` : '';

    // what the page already knows about each room's nights: greys out the calendar and finds the
    // nearest free dates. The server still decides what is free (the search, then the quote).
    const unitSets = useMemo(() => new Map(rooms.map(r => [r.slug, r.units.map(u => new Set(u))])), [rooms]);
    const freeHere = (r: LpRoom, start: Date, n: number) => (unitSets.get(r.slug) || []).some(u => { for (let i = 0; i < n; i++) if (u.has(iso(addDays(start, i)))) return false; return true; });
    const first = day(today), last = addDays(first, CALENDAR_DAYS);
    const nearest = (r: LpRoom, start: Date, n: number): Date | null => {
        for (let k = 1; k <= 60; k++) {
            const later = addDays(start, k), earlier = addDays(start, -k);
            if (addDays(later, n) <= last && freeHere(r, later, n)) return later;
            if (earlier >= first && freeHere(r, earlier, n)) return earlier;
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

    // 1. dates picked: which rooms have one room free for every night, and the price of the stay
    useEffect(() => {
        if (!stayKey) return;
        const [a, b] = stayKey.split('|');
        let gone = false;
        const done = (s: Search) => { if (!gone) { setSearch(s); setSearchFor(stayKey); } };
        fetch(`/api/search?in=${a}&out=${b}`)
            .then(r => r.json().catch(() => null))
            .then((s: Search | null) => done(s && (s.results || s.error) ? s : { error: 'Could not check these dates. Please try again.' }))
            .catch(() => done({ error: 'Could not check these dates. Please try again.' }));
        return () => { gone = true; };
    }, [stayKey]);

    // 2. room picked: checked again, live, and priced exactly as the payment will be
    useEffect(() => {
        if (!pickKey) return;
        const [g, a, b] = pickKey.split('|');
        let gone = false;
        const done = (q: Quote) => { if (!gone) { setQuote(q); setQuoteFor(pickKey); } };
        fetch(`/api/quote?group=${encodeURIComponent(g)}&in=${a}&out=${b}`)
            .then(r => r.json().catch(() => null))
            .then((q: Quote | null) => done(q && typeof q.available === 'boolean' ? q : { available: false, message: 'Could not check this room. Please try again.' }))
            .catch(() => done({ available: false, message: 'Could not check this room. Please try again.' }));
        return () => { gone = true; };
    }, [pickKey]);

    const searching = !!stayKey && searchFor !== stayKey;
    const found = !!stayKey && !searching ? search : null;
    const results = found?.results || null;
    const isFree = (r: LpRoom) => !!results?.[r.slug]?.available;
    const freeCount = results ? rooms.filter(isFree).length : 0;
    // free rooms first, in the page's order (studios first)
    const shown = results ? [...rooms.filter(isFree), ...rooms.filter(r => !isFree(r))] : rooms;

    const room = rooms.find(r => r.slug === slug) || null;
    const checking = !!pickKey && quoteFor !== pickKey;
    const ready = !!pickKey && !checking && !!quote;
    const free = ready && quote!.available && !!quote!.propertyId && !!quote!.roomTypeId;
    const total = newTotal?.key === pickKey ? newTotal.total : free && typeof quote!.total === 'number' ? quote!.total : room ? results?.[room.slug]?.total ?? nights * room.price : 0;
    const payOnline = free && !!quote!.online && !!quote!.live;
    const phoneOk = !!phoneDigits(phone);
    const canPay = payOnline && name.trim().length >= 2 && phoneOk && !busy;
    const stayText = checkIn && checkOut ? `${format(checkIn, 'EEE d MMM')} to ${format(checkOut, 'EEE d MMM')}` : '';
    const nightsText = `${nights} night${nights === 1 ? '' : 's'}`;
    const waAsk = waLink(whatsapp, `Hi 9jaRooms, I have a question about your rooms${stayText ? ` for ${stayText}` : ''}.`);
    const waFor = (r: LpRoom) => waLink(whatsapp, `Hi 9jaRooms, I want to book the ${r.title} (${naira(r.price)} a night)${stayText ? `, ${stayText}, ${nightsText}` : ''}.`);

    const setDates = (a: Date, b: Date) => { setCheckIn(a); setCheckOut(b); setSlug(''); setError(''); setNewTotal(null); };
    // phones: the rooms are below the calendar, so bring them into view once the dates are in
    useEffect(() => {
        if (stayKey && typeof window !== 'undefined' && window.innerWidth < 1024) listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, [stayKey]);
    const askDates = () => {
        datesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setNudge(true); setTimeout(() => setNudge(false), 1600);
    };

    const pay = async () => {
        if (!free || !room) return;
        if (name.trim().length < 2) return setError('Please enter your full name.');
        if (!phoneOk) return setError('Enter your WhatsApp number, so we can send you the address.');
        setBusy(true); setError('');
        try {
            const res = await fetch('/api/bookings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    propertyId: quote!.propertyId, roomTypeId: quote!.roomTypeId, mode: 'single',
                    guestName: name.trim(), guestPhone: phone, guestEmail: email.trim() || null,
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

    const BTN = `${D} flex w-full items-center justify-center rounded-lg px-4 text-white transition disabled:opacity-45`;

    return (
        <div className="mt-9 grid gap-8 lg:grid-cols-[400px_1fr] lg:items-start lg:gap-10">
            {/* 1. the dates */}
            <div ref={datesRef} className="rounded-2xl border bg-white p-5 shadow-[0_10px_30px_rgba(0,0,0,0.06)] transition lg:sticky lg:top-6"
                style={{ borderColor: nudge ? accent : '#ddd', boxShadow: nudge ? `0 0 0 3px ${accent}33` : undefined }}>
                <Step n={1} accent={accent}>When are you staying?</Step>
                <p className="mt-1.5 text-[0.92rem] text-[#666]">Tap the day you arrive, then the day you leave.</p>
                <div className="mt-4">
                    <BookingCalendar maxDaysAhead={CALENDAR_DAYS} selectedCheckIn={checkIn} selectedCheckOut={checkOut}
                        availability={fullNights} onDateSelect={setDates} />
                </div>
                <p className="mt-4 border-t border-[#eee] pt-4 text-center text-[0.95rem] text-[#555]">
                    Have a question first? <a href={waAsk} target="_blank" rel="noopener noreferrer" className="font-bold underline" style={{ color: accent }}>Chat with us on WhatsApp</a>
                </p>
            </div>

            {/* 2. the rooms free for those dates, 3. pay */}
            <div ref={listRef} className="scroll-mt-4">
                <Step n={2} accent={accent}>{stayKey ? `Rooms for ${stayText}` : 'Choose your room'}</Step>
                <p className="mt-1.5 text-[0.95rem] text-[#555]">
                    {!stayKey ? 'Pick your dates first. We check every room and show you the ones that are free.'
                        : searching ? 'Checking every room for your dates…'
                            : found?.error ? ''
                                : freeCount > 0 ? `${freeCount} of our ${rooms.length} room types ${freeCount === 1 ? 'is' : 'are'} free for your ${nightsText}.`
                                    : 'No room is free for those exact dates. Here are the closest dates for each room.'}
                </p>

                {found?.error && (
                    <div className="mt-4 rounded-lg bg-red-50 px-3.5 py-3 text-[0.98rem] text-red-700">
                        <p>{found.error}</p>
                        <a href={waAsk} target="_blank" rel="noopener noreferrer" className="mt-1 block font-bold underline">Ask us on WhatsApp</a>
                    </div>
                )}

                <div className={`mt-4 space-y-3 ${searching ? 'opacity-50' : ''}`}>
                    {shown.map(r => {
                        const res = results?.[r.slug];
                        const ok = !!res?.available;
                        const on = r.slug === slug && ok;
                        const gone = !!results && !ok;
                        const next = gone && checkIn ? nearest(r, checkIn, nights) : null;
                        return (
                            <div key={r.slug} data-room={r.slug} data-free={results ? String(ok) : ''} className="overflow-hidden rounded-xl border-2 bg-white transition"
                                style={{ borderColor: on ? accent : '#e2dfd7', boxShadow: on ? `0 4px 0 ${accentDark}` : 'none' }}>
                                <div className="flex">
                                    <div className={`relative w-[104px] shrink-0 self-stretch bg-[#eee] sm:w-[190px] ${gone ? 'opacity-50 grayscale' : ''}`}>
                                        <Image src={r.image} alt={r.title} fill sizes="(max-width: 640px) 104px, 190px" className="object-cover" />
                                    </div>
                                    <div className="min-w-0 flex-1 px-3.5 py-3 sm:px-5 sm:py-4">
                                        <p className={`${D} text-[1.12rem] leading-tight sm:text-[1.3rem] ${gone ? 'text-[#777]' : 'text-[#111]'}`}>{r.title}</p>
                                        <p className="mt-1 text-[0.88rem] leading-snug text-[#555] sm:text-[0.95rem]">{r.kind}</p>
                                        {ok && res?.total != null ? (
                                            <p className="mt-2 text-[1.05rem] text-[#111]"><b>{naira(res.total)}</b> <span className="text-[#666]">for {nightsText}</span>
                                                {res.freeRooms === 1 && <span className="ml-2 inline-block whitespace-nowrap rounded bg-[#FFE45C] px-1.5 py-0.5 align-middle text-[0.78rem] font-bold text-[#111]">Only 1 left</span>}</p>
                                        ) : (
                                            <p className="mt-2 text-[1.05rem] text-[#111]"><b>{naira(r.price)}</b> <span className="text-[#666]">a night</span></p>
                                        )}
                                        {!results && (
                                            <button type="button" onClick={askDates} className="mt-2.5 text-[0.95rem] font-bold underline" style={{ color: accent }}>Check my dates</button>
                                        )}
                                        {ok && !on && (
                                            <button type="button" onClick={() => { setSlug(r.slug); setError(''); setNewTotal(null); }} className={`${BTN} mt-3 py-3 text-[1rem] tracking-wide sm:max-w-[260px]`}
                                                style={{ background: accent, boxShadow: `0 4px 0 ${accentDark}` }}>Book this room</button>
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
                                        <Step n={3} accent={accent}>{checking ? 'Checking this room…' : free && payOnline ? 'Book and pay' : 'Book your dates'}</Step>
                                        {ready && !free && (
                                            <div className="mt-3 rounded-lg bg-red-50 px-3.5 py-3 text-[0.95rem] text-red-700">
                                                <p>{quote!.message || 'This room was just taken for those nights.'}</p>
                                                <a href={waFor(r)} target="_blank" rel="noopener noreferrer" className="mt-1 block font-bold underline">Ask us on WhatsApp</a>
                                            </div>
                                        )}
                                        {free && (
                                            <>
                                                {r.includes.length > 0 && (
                                                    <ul className="mt-3 grid gap-x-5 gap-y-1.5 text-[0.93rem] text-[#444] sm:grid-cols-2">
                                                        {r.includes.map(t => <li key={t} className="flex gap-2"><span className="font-bold" style={{ color: accent }}>✓</span><span>{t}</span></li>)}
                                                    </ul>
                                                )}
                                                <div className="mt-4 space-y-1 rounded-lg bg-[#f6f4ef] px-3.5 py-3 text-[0.98rem] text-[#333]">
                                                    <p className="flex justify-between gap-3"><span>{stayText}</span><span className="shrink-0">{nightsText}</span></p>
                                                    <p className="flex justify-between"><span>Room</span><span>{naira(total)}</span></p>
                                                    {payOnline && <p className="flex justify-between"><span>Payment fee (Paystack)</span><span>{naira(paystackFee(total))}</span></p>}
                                                    <p className="flex justify-between border-t border-[#e2dfd7] pt-1.5 font-bold text-[#111]"><span>{payOnline ? 'You pay' : 'Total'}</span><span>{naira(payOnline ? withFee(total) : total)}</span></p>
                                                </div>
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
                                                        <label className="block text-[0.9rem] font-medium text-[#333]">Email <span className="font-normal text-[#888]">(optional, for your confirmation)</span>
                                                            <input value={email} onChange={e => setEmail(e.target.value)} type="email" inputMode="email" autoComplete="email" className={INPUT} />
                                                        </label>
                                                        {error && <p className="text-[0.92rem] text-red-600">{error}</p>}
                                                        <button type="button" onClick={pay} disabled={!canPay} className={`${BTN} py-4 text-[1.15rem] tracking-wide`}
                                                            style={{ background: accent, boxShadow: `0 5px 0 ${accentDark}` }}>
                                                            {busy ? 'Opening payment…' : `Pay ${naira(withFee(total))} securely`}
                                                        </button>
                                                        <p className="text-center text-[0.82rem] leading-snug text-[#777]">Paid through Paystack. Your room is held for 30 minutes while you pay. You get the address and your caretaker&apos;s number straight after. By paying you agree to our <a href="/terms" target="_blank" className="underline">booking terms</a>.</p>
                                                    </div>
                                                ) : (
                                                    <div className="mt-4">
                                                        <a href={waFor(r)} target="_blank" rel="noopener noreferrer" className={`${BTN} py-4 text-[1.1rem] tracking-wide`}
                                                            style={{ background: accent, boxShadow: `0 5px 0 ${accentDark}` }}>Book these dates on WhatsApp</a>
                                                        <p className="mt-3 text-center text-[0.82rem] leading-snug text-[#777]">Your room and dates are already typed in. We send your payment link there.</p>
                                                    </div>
                                                )}
                                            </>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>

                {results && freeCount === 0 && (
                    <p className="mt-4 text-[0.98rem] text-[#555]">Need those exact dates? <a href={waAsk} target="_blank" rel="noopener noreferrer" className="font-bold underline" style={{ color: accent }}>Ask us on WhatsApp</a>. We may be able to split your stay between two rooms.</p>
                )}
            </div>
        </div>
    );
}
