'use client';

import { useMemo, useState } from 'react';
import { Link2, Copy, MessageCircle, Check } from 'lucide-react';

// Booking link for a website-only room (pilot, 14 Dec 2026): the sales team picks the room type and the
// guest's dates, checks a room is free, and sends the guest a link that opens the booking form with the
// dates filled in. The guest pays there; the booking shows up in the app by itself.

export type LinkType = { propertyId: string; roomTypeId: string; label: string; price: number };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const lagosDay = (plus = 0) => {
    const d = new Date(Date.now() + 60 * 60 * 1000);          // Lagos is UTC+1
    d.setUTCDate(d.getUTCDate() + plus);
    return iso(d);
};
const nice = (s: string) => new Date(`${s}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
// 0803…, 803… and 234803… all become 234803… (wa.me needs the country code)
const waNumber = (n: string) => { const d = n.replace(/[^0-9]/g, ''); return d.startsWith('234') ? d : d.startsWith('0') ? `234${d.slice(1)}` : `234${d}`; };

type Quote = { available: boolean; total?: number; nights?: number; message?: string; online?: boolean };

export default function WebsiteLinkMaker({ types, online }: { types: LinkType[]; online: boolean }) {
    const [typeKey, setTypeKey] = useState('');
    const [checkIn, setCheckIn] = useState(lagosDay(0));
    const [checkOut, setCheckOut] = useState(lagosDay(1));
    const [phone, setPhone] = useState('');
    const [quote, setQuote] = useState<Quote | null>(null);
    const [checkedFor, setCheckedFor] = useState('');
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState(false);

    const type = types.find(t => `${t.propertyId}|${t.roomTypeId}` === typeKey) || null;
    const key = `${typeKey}|${checkIn}|${checkOut}`;
    const fresh = quote && checkedFor === key;
    const link = useMemo(() => {
        if (!type) return '';
        const origin = typeof window !== 'undefined' ? window.location.origin : 'https://www.9jarooms.com';
        return `${origin}/property/${type.propertyId}?type=${type.roomTypeId}&in=${checkIn}&out=${checkOut}`;
    }, [type, checkIn, checkOut]);

    const check = async () => {
        if (!type) return;
        if (!(checkOut > checkIn)) { setQuote({ available: false, message: 'Check-out must be after check-in.' }); setCheckedFor(key); return; }
        setBusy(true); setCopied(false);
        try {
            const res = await fetch(`/api/quote?type=${type.roomTypeId}&in=${checkIn}&out=${checkOut}`, { cache: 'no-store' });
            const q = await res.json().catch(() => null);
            setQuote(q && typeof q.available === 'boolean' ? q : { available: false, message: q?.error || 'Could not check. Try again.' });
        } catch {
            setQuote({ available: false, message: 'No connection. Try again.' });
        }
        setCheckedFor(key); setBusy(false);
    };

    const text = type && fresh && quote?.available
        ? `Hi! Here is your booking link for ${type.label.split(' · ')[0]}, ${nice(checkIn)} to ${nice(checkOut)} (₦${(quote.total || 0).toLocaleString()}):\n${link}\n\nPay securely on the page and we send you the address on WhatsApp straight away.`
        : '';

    const copy = async () => {
        try { await navigator.clipboard.writeText(text); setCopied(true); } catch { window.prompt('Copy this message', text); }
    };

    const field = 'w-full border border-stone-300 rounded-lg px-3 py-2.5 text-[15px] bg-white';
    return (
        <div className="space-y-3">
            {!online && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
                    Online booking is switched OFF, so guests cannot pay on a link yet. Only send links once it is on.
                </p>
            )}
            <label className="block">
                <span className="text-[13px] font-semibold text-stone-700">Room</span>
                <select className={field} value={typeKey} onChange={e => setTypeKey(e.target.value)}>
                    <option value="">Pick the room type…</option>
                    {types.map(t => <option key={`${t.propertyId}|${t.roomTypeId}`} value={`${t.propertyId}|${t.roomTypeId}`}>{t.label}</option>)}
                </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
                <label className="block">
                    <span className="text-[13px] font-semibold text-stone-700">Check-in</span>
                    <input type="date" className={field} value={checkIn} min={lagosDay(0)} onChange={e => setCheckIn(e.target.value)} />
                </label>
                <label className="block">
                    <span className="text-[13px] font-semibold text-stone-700">Check-out</span>
                    <input type="date" className={field} value={checkOut} min={checkIn} onChange={e => setCheckOut(e.target.value)} />
                </label>
            </div>
            <button type="button" disabled={!type || busy} onClick={check}
                className="w-full h-11 rounded-lg bg-stone-900 text-white text-[15px] font-semibold disabled:opacity-40">
                {busy ? 'Checking…' : 'Check and make the link'}
            </button>

            {fresh && quote && !quote.available && (
                <p className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{quote.message || 'No website room is free for these dates.'}</p>
            )}
            {fresh && quote?.available && (
                <div className="rounded-xl border border-green-200 bg-green-50/60 p-3 space-y-3">
                    <p className="text-[14px] text-green-900">
                        Free. <strong>₦{(quote.total || 0).toLocaleString()}</strong> for {quote.nights} night{quote.nights === 1 ? '' : 's'}.
                    </p>
                    <p className="flex items-start gap-2 break-all rounded-lg bg-white px-3 py-2 text-[12.5px] text-stone-600 border border-stone-200">
                        <Link2 className="mt-0.5 h-4 w-4 shrink-0" />{link}
                    </p>
                    <label className="block">
                        <span className="text-[13px] font-semibold text-stone-700">Guest&apos;s WhatsApp number (optional)</span>
                        <input inputMode="tel" className={field} placeholder="0803 123 4567" value={phone} onChange={e => setPhone(e.target.value)} />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                        <button type="button" onClick={copy} className="h-11 rounded-lg border border-stone-300 bg-white text-[14px] font-semibold flex items-center justify-center gap-1.5">
                            {copied ? <><Check className="h-4 w-4" />Copied</> : <><Copy className="h-4 w-4" />Copy message</>}
                        </button>
                        <a href={`https://wa.me/${phone.replace(/\D/g, '').length >= 10 ? waNumber(phone) : ''}?text=${encodeURIComponent(text)}`}
                            target="_blank" rel="noopener noreferrer"
                            className="h-11 rounded-lg bg-[#25D366] text-white text-[14px] font-semibold flex items-center justify-center gap-1.5">
                            <MessageCircle className="h-4 w-4" />Send on WhatsApp
                        </a>
                    </div>
                </div>
            )}
        </div>
    );
}
