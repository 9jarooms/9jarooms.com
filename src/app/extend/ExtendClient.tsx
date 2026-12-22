'use client';

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Loader2, Minus, Plus, Phone, MessageCircle, CalendarPlus } from 'lucide-react';

type Contact = { name: string; phone: string } | null;
type StaySummary = { firstName: string; place: string; room: string; checkIn: string; checkOut: string; reference: string; contact: Contact };
type OtherRoom = { roomTypeId: string; name: string; total: number; nights: number; link: string };
type Quote =
    | { sameRoom: true; nights: number; checkIn: string; checkOut: string; total: number; fee: number; toPay: number; freeNights: number }
    | { sameRoom: false; nights: number; checkIn: string; checkOut: string; freeNights: number; others: OtherRoom[]; searchLink: string };

const naira = (n: number) => '₦' + Math.round(n).toLocaleString('en-NG');
const day = (d: string) => new Date(d.slice(0, 10) + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const addDays = (iso: string, n: number) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const intl = (p: string) => { const d = p.replace(/\D/g, ''); return d.startsWith('0') ? '234' + d.slice(1) : d; };

async function call(body: Record<string, unknown>) {
    try {
        const res = await fetch('/api/extend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok, data };
    } catch {
        // the signal dropped: say so, and give the button back
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return { ok: false, data: { error: 'No connection. Please check your network and try again.' } as any };
    }
}

export default function ExtendClient() {
    const params = useSearchParams();
    // the reference from the email link: kept, then taken out of the address bar (not shared with analytics)
    const [reference, setReference] = useState(() => params.get('ref') || '');
    useEffect(() => {
        if (window.location.search) window.history.replaceState(window.history.state, '', window.location.pathname);
    }, []);
    const [phone, setPhone] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [stay, setStay] = useState<StaySummary | null>(null);
    const [online, setOnline] = useState(true);
    const [message, setMessage] = useState('');
    const [maxNights, setMaxNights] = useState(14);
    const [nights, setNights] = useState(1);
    const [quote, setQuote] = useState<Quote | null>(null);
    const [quoting, setQuoting] = useState(false);
    const [paying, setPaying] = useState(false);
    const seq = useRef(0);
    // back from Paystack with the Back button: the phone shows this page as it was left, button still busy
    useEffect(() => {
        const back = (e: PageTransitionEvent) => { if (e.persisted) setPaying(false); };
        window.addEventListener('pageshow', back);
        return () => window.removeEventListener('pageshow', back);
    }, []);

    const find = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(''); setBusy(true);
        const { ok, data } = await call({ action: 'find', reference, phone });
        setBusy(false);
        if (!ok) { setError(data.error || 'Something went wrong. Please try again.'); return; }
        setStay(data.stay); setOnline(!!data.online); setMessage(data.message || '');
        setMaxNights(data.maxNights || 14);
        setNights(1);
    };

    // the price (or the other rooms) for the nights picked, asked again each time the number changes
    useEffect(() => {
        if (!stay || !online) return;
        const mine = ++seq.current;
        const t = setTimeout(async () => {
            setQuoting(true);
            const { ok, data } = await call({ action: 'quote', reference, phone, nights });
            if (mine !== seq.current) return;
            setQuoting(false);
            if (!ok) { setError(data.error || 'Could not check those nights.'); setQuote(null); return; }
            setError(''); setQuote(data.quote);
        }, 250);
        return () => clearTimeout(t);
    }, [stay, online, nights, reference, phone]);

    const pay = async () => {
        if (!quote || !quote.sameRoom) return;
        setError(''); setPaying(true);
        const { ok, data } = await call({ action: 'pay', reference, phone, nights, expectedTotal: quote.total });
        if (ok && data.paystackUrl) { window.location.href = data.paystackUrl; return; }
        setPaying(false);
        setError(data.error || 'The payment could not be started. Please try again.');
        if (data.quote) setQuote(data.quote);
    };

    const contactButtons = (c: Contact) => c ? (
        <div className="mt-4 flex gap-2">
            <a href={`tel:+${intl(c.phone)}`} className="inline-flex items-center gap-1.5 rounded-xl bg-gray-900 px-4 py-2.5 text-sm font-semibold text-white"><Phone className="h-4 w-4" />Call</a>
            <a href={`https://wa.me/${intl(c.phone)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-xl border border-green-200 bg-white px-4 py-2.5 text-sm font-semibold text-green-700"><MessageCircle className="h-4 w-4" />WhatsApp</a>
        </div>
    ) : null;

    if (!stay) {
        return (
            <div className="rounded-3xl border border-gray-100 bg-white p-6 shadow-sm">
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-green-50"><CalendarPlus className="h-5 w-5 text-green-700" /></div>
                <h1 className="text-2xl font-bold text-gray-900">Extend your stay</h1>
                <p className="mt-1.5 text-sm text-gray-600">Enter the reference from your confirmation email and the phone number you booked with.</p>
                <form onSubmit={find} className="mt-5 space-y-3">
                    <label className="block">
                        <span className="text-sm font-medium text-gray-700">Booking reference</span>
                        <input value={reference} onChange={e => setReference(e.target.value)} required autoComplete="off" spellCheck={false}
                            placeholder="9JR-…" className="mt-1 w-full rounded-xl border border-gray-200 px-3.5 py-3 font-mono text-sm uppercase outline-none focus:border-green-600" />
                    </label>
                    <label className="block">
                        <span className="text-sm font-medium text-gray-700">Phone number</span>
                        <input value={phone} onChange={e => setPhone(e.target.value)} required inputMode="tel" autoComplete="tel"
                            placeholder="0803 000 0000" className="mt-1 w-full rounded-xl border border-gray-200 px-3.5 py-3 text-sm outline-none focus:border-green-600" />
                    </label>
                    {error && <p className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{error}</p>}
                    <button disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-green-700 py-3 text-sm font-semibold text-white disabled:opacity-60">
                        {busy && <Loader2 className="h-4 w-4 animate-spin" />}Find my stay
                    </button>
                </form>
            </div>
        );
    }

    const newOut = addDays(stay.checkOut, nights);
    return (
        <div className="space-y-4">
            <div className="rounded-3xl border border-gray-100 bg-white p-6 shadow-sm">
                <p className="text-sm text-gray-500">{stay.firstName ? `Hi ${stay.firstName}, here is your stay` : 'Your stay'}</p>
                <h1 className="mt-1 text-xl font-bold text-gray-900">{stay.room ? `Room ${stay.room} · ` : ''}{stay.place}</h1>
                <p className="mt-2 text-sm text-gray-600">Check-out: <span className="font-semibold text-gray-900">{day(stay.checkOut)}</span></p>
                {!online && (
                    <>
                        <p className="mt-4 rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900">{message}</p>
                        {contactButtons(stay.contact)}
                    </>
                )}
            </div>

            {online && (
                <div className="rounded-3xl border border-gray-100 bg-white p-6 shadow-sm">
                    <p className="text-sm font-semibold text-gray-900">How many more nights?</p>
                    <div className="mt-3 flex items-center justify-between rounded-2xl border border-gray-200 px-3 py-2">
                        <button type="button" aria-label="One night less" onClick={() => setNights(n => Math.max(1, n - 1))} disabled={nights <= 1}
                            className="flex h-10 w-10 items-center justify-center rounded-xl bg-gray-100 text-gray-700 disabled:opacity-40"><Minus className="h-4 w-4" /></button>
                        <div className="text-center">
                            <p className="text-lg font-bold text-gray-900">{nights} night{nights === 1 ? '' : 's'}</p>
                            <p className="text-xs text-gray-500">New check-out {day(newOut)}</p>
                        </div>
                        <button type="button" aria-label="One more night" onClick={() => setNights(n => Math.min(maxNights, n + 1))} disabled={nights >= maxNights}
                            className="flex h-10 w-10 items-center justify-center rounded-xl bg-gray-100 text-gray-700 disabled:opacity-40"><Plus className="h-4 w-4" /></button>
                    </div>
                    {nights >= maxNights && <p className="mt-2 text-xs text-gray-500">For more than {maxNights} extra nights, call or WhatsApp us.</p>}

                    <div className="mt-5 min-h-[96px]">
                        {quoting && !quote && <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-green-700" /></div>}
                        {quote && quote.sameRoom && (
                            <div className={quoting ? 'opacity-60' : ''}>
                                <p className="rounded-xl bg-green-50 px-3.5 py-2.5 text-sm text-green-800">Good news: {stay.room ? `Room ${stay.room}` : 'your room'} is free for these nights.</p>
                                <div className="mt-4 space-y-1.5 text-sm">
                                    <div className="flex justify-between gap-3 text-gray-600"><span>{quote.nights} night{quote.nights === 1 ? '' : 's'}, {day(quote.checkIn)} to {day(quote.checkOut)}</span><span>{naira(quote.total)}</span></div>
                                    <div className="flex justify-between gap-3 text-gray-600"><span>Paystack fee</span><span>{naira(quote.fee)}</span></div>
                                    <div className="flex justify-between gap-3 border-t border-gray-100 pt-2 font-semibold text-gray-900"><span>To pay</span><span>{naira(quote.toPay)}</span></div>
                                </div>
                                <button onClick={pay} disabled={paying || quoting} className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-green-700 py-3 text-sm font-semibold text-white disabled:opacity-60">
                                    {paying && <Loader2 className="h-4 w-4 animate-spin" />}Pay {naira(quote.toPay)}
                                </button>
                                <p className="mt-2 text-center text-xs text-gray-500">The room is held for you for 10 minutes while you pay.</p>
                            </div>
                        )}
                        {quote && !quote.sameRoom && (
                            <div className={quoting ? 'opacity-60' : ''}>
                                <p className="rounded-xl bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
                                    Sorry, {stay.room ? `Room ${stay.room}` : 'your room'} is not free for all of these nights.
                                    {quote.freeNights > 0 && <> You can stay on in it for up to {quote.freeNights} more night{quote.freeNights === 1 ? '' : 's'}.</>}
                                </p>
                                {quote.freeNights > 0 && (
                                    <button onClick={() => setNights(quote.freeNights)} className="mt-3 w-full rounded-xl border border-green-200 py-2.5 text-sm font-semibold text-green-700">
                                        Stay {quote.freeNights} more night{quote.freeNights === 1 ? '' : 's'} in my room
                                    </button>
                                )}
                                {quote.others.length > 0 ? (
                                    <>
                                        <p className="mt-5 text-sm font-semibold text-gray-900">Free in the same building, {day(quote.checkIn)} to {day(quote.checkOut)}</p>
                                        <div className="mt-2 space-y-2">
                                            {quote.others.map(o => (
                                                <a key={o.roomTypeId} href={o.link} className="flex items-center justify-between rounded-2xl border border-gray-200 px-4 py-3 hover:border-green-600">
                                                    <span>
                                                        <span className="block text-sm font-semibold text-gray-900">{o.name}</span>
                                                        <span className="block text-xs text-gray-500">{o.nights} night{o.nights === 1 ? '' : 's'} · {naira(o.total)}</span>
                                                    </span>
                                                    <span className="rounded-lg bg-green-700 px-3 py-1.5 text-xs font-semibold text-white">Book</span>
                                                </a>
                                            ))}
                                        </div>
                                        <p className="mt-2 text-xs text-gray-500">This is a new booking in another room of your building. Our team will help you move.</p>
                                    </>
                                ) : (
                                    <>
                                        <p className="mt-5 text-sm text-gray-700">None of the rooms in your building are free for those dates.{' '}
                                            {quote.searchLink ? 'You can look at our other buildings.' : 'For a room in another building from today, message us on WhatsApp and we will check what is free.'}</p>
                                        {quote.searchLink
                                            ? <a href={quote.searchLink} className="mt-3 flex w-full items-center justify-center rounded-xl bg-green-700 py-3 text-sm font-semibold text-white">See rooms in other buildings</a>
                                            : <a href={`https://wa.me/2349111101012?text=${encodeURIComponent(`Hi 9jaRooms, I am staying with you (booking ${stay.reference}) and I need ${quote.nights} more night${quote.nights === 1 ? '' : 's'} from today. My room is taken. What is free?`)}`} target="_blank" rel="noopener noreferrer"
                                                className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-green-700 py-3 text-sm font-semibold text-white"><MessageCircle className="h-4 w-4" />Message us on WhatsApp</a>}
                                    </>
                                )}
                            </div>
                        )}
                    </div>
                    {error && <p className="mt-3 rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{error}</p>}
                </div>
            )}

            <button onClick={() => { setStay(null); setQuote(null); setError(''); }} className="w-full text-center text-sm text-gray-500 underline">Look up another booking</button>
        </div>
    );
}
