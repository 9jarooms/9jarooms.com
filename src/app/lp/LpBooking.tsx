'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import { format } from 'date-fns';
import BookingCalendar from '@/components/BookingCalendar';
import { CALENDAR_DAYS, phoneDigits } from '@/lib/booking/limits';
import { paystackFee, withFee } from '@/lib/booking/paystack-fee';

// Booking on the sales page itself (owner, 18 Dec 2026): pick a website room, pick dates, pay.
// Nothing new happens on the server: the price comes from /api/quote and the payment is started by
// /api/bookings, the same two calls the room pages use, so the price, the hold, Paystack and the
// confirmation email are the ones already tested. WhatsApp stays as the second way in.

export type LpRoom = {
    slug: string;
    title: string;          // "Studio in Area 2 Garki"
    price: number;
    image: string;
    kind: string;           // "Private kitchenette and bathroom"
    includes: string[];
    taken: string[];        // nights with no room of this kind free
};

type Quote = { available: boolean; propertyId?: string; roomTypeId?: string; total?: number; nights?: number; live?: boolean; online?: boolean; message?: string };

const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;
const waLink = (n: string, text: string) => `https://wa.me/${n.replace(/[^0-9]/g, '').replace(/^0/, '234')}?text=${encodeURIComponent(text)}`;
const D = 'lp-d font-bold uppercase';
const INPUT = 'mt-1 w-full rounded-lg border border-[#d6d6d6] bg-white px-3 py-3 text-[1rem] outline-none focus:border-[#008737]';

function Step({ n, accent, children }: { n: number; accent: string; children: React.ReactNode }) {
    return (
        <p className="flex items-center gap-2.5 text-[1.08rem] font-bold text-[#111]">
            <span className={`${D} flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[0.95rem] text-white`} style={{ background: accent }}>{n}</span>{children}
        </p>
    );
}

export default function LpBooking({ rooms, whatsapp, accent, accentDark }: { rooms: LpRoom[]; whatsapp: string; accent: string; accentDark: string }) {
    const [slug, setSlug] = useState(rooms[0]?.slug || '');
    const room = rooms.find(r => r.slug === slug) || rooms[0];
    const [checkIn, setCheckIn] = useState<Date | null>(null);
    const [checkOut, setCheckOut] = useState<Date | null>(null);
    const [quote, setQuote] = useState<Quote | null>(null);
    const [quoteFor, setQuoteFor] = useState('');
    const [name, setName] = useState('');
    const [phone, setPhone] = useState('');
    const [email, setEmail] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [newTotal, setNewTotal] = useState<{ key: string; total: number } | null>(null);

    const nights = checkIn && checkOut ? Math.round((checkOut.getTime() - checkIn.getTime()) / 86400000) : 0;
    const ci = checkIn ? format(checkIn, 'yyyy-MM-dd') : '', co = checkOut ? format(checkOut, 'yyyy-MM-dd') : '';
    const stayKey = room && nights > 0 ? `${room.slug}|${ci}|${co}` : '';

    // the server finds one room free for EVERY night and prices the stay exactly as the payment will
    useEffect(() => {
        if (!stayKey) return;
        const [g, a, b] = stayKey.split('|');
        let gone = false;
        const fail = () => { if (!gone) { setQuote({ available: false, message: 'Could not check these dates. Please try again.' }); setQuoteFor(stayKey); } };
        fetch(`/api/quote?group=${encodeURIComponent(g)}&in=${a}&out=${b}`)
            .then(r => r.json().catch(() => null))
            .then((q: Quote | null) => { if (gone) return; if (q && typeof q.available === 'boolean') { setQuote(q); setQuoteFor(stayKey); } else fail(); })
            .catch(fail);
        return () => { gone = true; };
    }, [stayKey]);

    if (!room) return null;
    const checking = !!stayKey && quoteFor !== stayKey;
    const ready = !!stayKey && !checking && !!quote;
    const free = ready && quote!.available && !!quote!.propertyId && !!quote!.roomTypeId;
    const total = newTotal?.key === stayKey ? newTotal.total : free && typeof quote!.total === 'number' ? quote!.total : nights * room.price;
    const payOnline = free && !!quote!.online && !!quote!.live;
    const phoneOk = !!phoneDigits(phone);
    const canPay = payOnline && name.trim().length >= 2 && phoneOk && !busy;
    const stayText = checkIn && checkOut ? `${format(checkIn, 'EEE d MMM')} to ${format(checkOut, 'EEE d MMM')}` : '';
    const waBook = waLink(whatsapp, `Hi 9jaRooms, I want to book the ${room.title} (${naira(room.price)} a night)${stayText ? `, ${stayText}, ${nights} night${nights === 1 ? '' : 's'}` : ''}.`);
    const waAsk = waLink(whatsapp, `Hi 9jaRooms, I have a question about the ${room.title}.`);

    const pick = (s: string) => { setSlug(s); setCheckIn(null); setCheckOut(null); setQuote(null); setQuoteFor(''); setError(''); setNewTotal(null); };

    const pay = async () => {
        if (!free || !checkIn || !checkOut) return;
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
            if (res.status === 409 && data.priceChanged && typeof data.total === 'number') { setNewTotal({ key: stayKey, total: data.total }); throw new Error(data.error); }
            if (!res.ok) throw new Error(data.error || 'Could not start the payment. Please try again.');
            if (!data.paystackUrl) throw new Error('Could not start the payment. Please try again.');
            window.location.href = data.paystackUrl;
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
            setBusy(false);
        }
    };

    return (
        <div className="mt-9 grid gap-8 lg:grid-cols-[1fr_420px] lg:items-start lg:gap-10">
            {/* 1. the room */}
            <div>
                <Step n={1} accent={accent}>Choose your room</Step>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {rooms.map(r => {
                        const on = r.slug === room.slug;
                        return (
                            <button key={r.slug} type="button" onClick={() => pick(r.slug)} aria-pressed={on}
                                className="overflow-hidden rounded-xl border-2 bg-white text-left transition"
                                style={{ borderColor: on ? accent : '#e2dfd7', boxShadow: on ? `0 4px 0 ${accentDark}` : 'none' }}>
                                <div className="relative aspect-[16/10] w-full bg-[#eee]">
                                    <Image src={r.image} alt={r.title} fill sizes="(max-width: 640px) 100vw, 340px" className="object-cover" />
                                    {on && <span className={`${D} absolute left-2 top-2 rounded px-2 py-1 text-[0.75rem] tracking-wide text-white`} style={{ background: accent }}>Selected</span>}
                                </div>
                                <div className="px-4 py-3.5">
                                    <p className={`${D} text-[1.25rem] leading-tight text-[#111]`}>{r.title}</p>
                                    <p className="mt-1 text-[1.05rem] text-[#111]"><b>{naira(r.price)}</b> <span className="text-[#666]">a night</span></p>
                                    <p className="mt-1.5 text-[0.92rem] leading-snug text-[#555]">{r.kind}</p>
                                </div>
                            </button>
                        );
                    })}
                </div>
                {room.includes.length > 0 && (
                    <ul className="mt-5 grid gap-x-6 gap-y-2 text-[1rem] text-[#333] sm:grid-cols-2">
                        {room.includes.map(t => <li key={t} className="flex gap-2.5"><span className="font-bold" style={{ color: accent }}>✓</span><span>{t}</span></li>)}
                    </ul>
                )}
            </div>

            {/* 2. dates, 3. pay */}
            <div className="rounded-2xl border border-[#ddd] bg-white p-5 shadow-[0_10px_30px_rgba(0,0,0,0.06)] lg:sticky lg:top-6">
                <Step n={2} accent={accent}>Choose your dates</Step>
                <div className="mt-4">
                    <BookingCalendar key={room.slug} maxDaysAhead={CALENDAR_DAYS} selectedCheckIn={checkIn} selectedCheckOut={checkOut}
                        availability={room.taken.map(d => ({ id: `g:${d}`, room_id: room.slug, date: d, status: 'booked' as const, booking_id: null }))}
                        onDateSelect={(a, b) => { setCheckIn(a); setCheckOut(b); setError(''); setNewTotal(null); }} />
                </div>

                {nights === 0 && <p className="mt-4 rounded-lg bg-[#f6f4ef] px-3.5 py-3 text-[0.95rem] text-[#555]">Tap the day you arrive, then the day you leave.</p>}
                {nights > 0 && checking && <p className="mt-4 rounded-lg bg-[#f6f4ef] px-3.5 py-3 text-[0.95rem] text-[#555]">Checking these dates…</p>}

                {ready && !free && (
                    <div className="mt-4 rounded-lg bg-red-50 px-3.5 py-3 text-[0.95rem] text-red-700">
                        <p>{quote!.message || 'No room of this kind is free for all of those nights.'}</p>
                        <a href={waBook} target="_blank" rel="noopener noreferrer" className="mt-1 block font-bold underline">Ask us on WhatsApp</a>
                    </div>
                )}

                {free && (
                    <div className="mt-5 border-t border-[#eee] pt-5">
                        <Step n={3} accent={accent}>{payOnline ? 'Book and pay' : 'Book your dates'}</Step>
                        <div className="mt-3 space-y-1 rounded-lg bg-[#f6f4ef] px-3.5 py-3 text-[0.98rem] text-[#333]">
                            <p className="flex justify-between"><span>{room.title}</span></p>
                            <p className="flex justify-between"><span>{stayText}</span><span>{nights} night{nights === 1 ? '' : 's'}</span></p>
                            <p className="flex justify-between"><span>Room</span><span>{naira(total)}</span></p>
                            {payOnline && <p className="flex justify-between"><span>Payment fee (Paystack)</span><span>{naira(paystackFee(total))}</span></p>}
                            <p className="flex justify-between border-t border-[#e2dfd7] pt-1.5 font-bold text-[#111]"><span>{payOnline ? 'You pay' : 'Total'}</span><span>{naira(payOnline ? withFee(total) : total)}</span></p>
                        </div>

                        {payOnline ? (
                            <div className="mt-4 space-y-3">
                                <label className="block text-[0.9rem] font-medium text-[#333]">Full name
                                    <input value={name} onChange={e => setName(e.target.value)} autoComplete="name" className={INPUT} />
                                </label>
                                <label className="block text-[0.9rem] font-medium text-[#333]">WhatsApp number
                                    <input value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" className={INPUT} />
                                    {phone && !phoneOk && <span className="mt-1 block text-[0.85rem] font-normal text-red-600">Enter the full number, at least 10 digits.</span>}
                                </label>
                                <label className="block text-[0.9rem] font-medium text-[#333]">Email <span className="font-normal text-[#888]">(optional, for your confirmation)</span>
                                    <input value={email} onChange={e => setEmail(e.target.value)} type="email" inputMode="email" autoComplete="email" className={INPUT} />
                                </label>
                                {error && <p className="text-[0.92rem] text-red-600">{error}</p>}
                                <button type="button" onClick={pay} disabled={!canPay}
                                    className={`${D} flex w-full items-center justify-center rounded-lg px-4 py-4 text-[1.15rem] tracking-wide text-white transition disabled:opacity-45`}
                                    style={{ background: accent, boxShadow: `0 5px 0 ${accentDark}` }}>
                                    {busy ? 'Opening payment…' : `Pay ${naira(withFee(total))} securely`}
                                </button>
                                <p className="text-center text-[0.82rem] leading-snug text-[#777]">Paid through Paystack. Your room is held for 30 minutes while you pay. You get the address and your caretaker&apos;s number straight after. By paying you agree to our <a href="/terms" target="_blank" className="underline">booking terms</a>.</p>
                            </div>
                        ) : (
                            <div className="mt-4">
                                <a href={waBook} target="_blank" rel="noopener noreferrer"
                                    className={`${D} flex w-full items-center justify-center rounded-lg px-4 py-4 text-[1.1rem] tracking-wide text-white`}
                                    style={{ background: accent, boxShadow: `0 5px 0 ${accentDark}` }}>
                                    Book these dates on WhatsApp
                                </a>
                                <p className="mt-3 text-center text-[0.82rem] leading-snug text-[#777]">Your room and dates are already typed in. We send your payment link there.</p>
                            </div>
                        )}
                    </div>
                )}

                <p className="mt-5 border-t border-[#eee] pt-4 text-center text-[0.95rem] text-[#555]">
                    Have a question first? <a href={waAsk} target="_blank" rel="noopener noreferrer" className="font-bold underline" style={{ color: accent }}>Chat with us on WhatsApp</a>
                </p>
            </div>
        </div>
    );
}
