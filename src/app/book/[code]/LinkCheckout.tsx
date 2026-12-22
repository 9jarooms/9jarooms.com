'use client';

import { useEffect, useState } from 'react';
import { Lock, ShieldCheck, CalendarDays, MapPin } from 'lucide-react';
import { emailSuggestion, phoneDigits } from '@/lib/booking/limits';
import { paystackFee, withFee } from '@/lib/booking/paystack-fee';

// The guest's side of a staff booking link: room and dates are fixed, they fill three boxes and pay.
interface Props {
    code: string; roomId: string; propertyId: string;
    checkIn: string; checkOut: string; checkInText: string; checkOutText: string;
    nights: number; total: number;
    room: string; typeName: string; building: string; area: string; image: string | null;
}

const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;

export default function LinkCheckout(p: Props) {
    const [name, setName] = useState('');
    const [phone, setPhone] = useState('');
    const [email, setEmail] = useState('');
    const [offers, setOffers] = useState(false);
    const [total, setTotal] = useState(p.total);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // back from Paystack with the Back button: the phone shows this page as it was left, button still busy
    useEffect(() => {
        const back = (e: PageTransitionEvent) => { if (e.persisted) setBusy(false); };
        window.addEventListener('pageshow', back);
        return () => window.removeEventListener('pageshow', back);
    }, []);

    const phoneOk = !!phoneDigits(phone);
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
    const emailFix = email ? emailSuggestion(email) : null;
    const canPay = name.trim().length >= 2 && phoneOk && emailOk && !busy;

    const pay = async () => {
        if (!canPay) return;
        setBusy(true);
        setError('');
        try {
            const res = await fetch('/api/bookings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    roomId: p.roomId, propertyId: p.propertyId, mode: 'single',
                    guestName: name.trim(), guestPhone: phone.trim(), guestEmail: email.trim(),
                    checkIn: p.checkIn, checkOut: p.checkOut,
                    marketingConsent: offers, expectedTotal: total, linkCode: p.code,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.status === 409 && data.priceChanged && typeof data.total === 'number') {
                setTotal(data.total);
                throw new Error(data.error);
            }
            if (!res.ok) throw new Error(data.error || 'Could not open the payment page. Try again.');
            if (!data.paystackUrl) throw new Error('Could not open the payment page. Try again.');
            window.location.href = data.paystackUrl;
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Something went wrong. Try again.');
            setBusy(false);
        }
    };

    const input = 'mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-[15px] outline-none focus:border-green-500';

    return (
        <div className="space-y-4">
            <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
                {p.image && <img src={p.image} alt={p.building} className="h-44 w-full object-cover" />}
                <div className="p-4">
                    <p className="text-[12px] font-bold uppercase tracking-wide text-green-700">Your booking</p>
                    <h1 className="mt-1 text-[19px] font-bold leading-snug text-gray-900">{p.typeName} · Room {p.room}</h1>
                    <p className="mt-1 flex items-center gap-1.5 text-[13.5px] text-gray-600"><MapPin size={14} className="shrink-0" />{p.area && !p.area.toLowerCase().includes(p.building.toLowerCase()) ? `${p.building}, ${p.area}` : p.area || p.building}</p>
                    <div className="mt-3 grid grid-cols-2 gap-2 text-[13.5px]">
                        <div className="rounded-xl bg-gray-50 px-3 py-2">
                            <p className="flex items-center gap-1 text-[11.5px] font-semibold uppercase text-gray-400"><CalendarDays size={12} /> Check-in</p>
                            <p className="font-semibold text-gray-900">{p.checkInText}</p>
                        </div>
                        <div className="rounded-xl bg-gray-50 px-3 py-2">
                            <p className="flex items-center gap-1 text-[11.5px] font-semibold uppercase text-gray-400"><CalendarDays size={12} /> Check-out</p>
                            <p className="font-semibold text-gray-900">{p.checkOutText}</p>
                        </div>
                    </div>
                    <div className="mt-3 space-y-0.5 rounded-xl bg-gray-50 px-3 py-2 text-[13.5px] text-gray-700">
                        <p className="flex justify-between"><span>{p.nights} night{p.nights === 1 ? '' : 's'}</span><span>{naira(total)}</span></p>
                        <p className="flex justify-between"><span>Payment fee (Paystack)</span><span>{naira(paystackFee(total))}</span></p>
                        <p className="flex justify-between border-t border-gray-200 pt-1 font-bold text-gray-900"><span>You pay</span><span>{naira(withFee(total))}</span></p>
                    </div>
                </div>
            </div>

            <div className="space-y-3 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
                <p className="text-[15px] font-semibold text-gray-900">Your details</p>
                <label className="block">
                    <span className="text-[13px] font-medium text-gray-700">Full name</span>
                    <input value={name} onChange={e => setName(e.target.value)} autoComplete="name" className={input} />
                </label>
                <label className="block">
                    <span className="text-[13px] font-medium text-gray-700">WhatsApp number</span>
                    <input value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" className={input} />
                    {phone && !phoneOk && <span className="mt-1 block text-[12.5px] text-red-600">Enter the full number, at least 10 digits.</span>}
                </label>
                <label className="block">
                    <span className="text-[13px] font-medium text-gray-700">Email <span className="font-normal text-gray-400">(your booking confirmation comes here)</span></span>
                    <input value={email} onChange={e => setEmail(e.target.value)} type="email" inputMode="email" autoComplete="email" className={input} />
                    {email && !emailOk && <span className="mt-1 block text-[12.5px] text-red-600">Enter a full email address, like name@gmail.com.</span>}
                    {emailFix && <button type="button" onClick={() => setEmail(emailFix)} className="mt-1 text-left text-[12.5px] text-amber-700 underline">Did you mean {emailFix}?</button>}
                </label>
                <label className="flex items-start gap-2.5 text-[13px] text-gray-700">
                    <input type="checkbox" checked={offers} onChange={e => setOffers(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-green-600" />
                    <span>Send me offers and new rooms on WhatsApp or email. You can stop any time.</span>
                </label>
                <p className="flex items-start gap-2 text-[12.5px] leading-snug text-gray-600">
                    <ShieldCheck size={16} className="mt-px shrink-0 text-green-600" />
                    <span>Not happy with the room when you arrive? Tell us within 1 hour and we move you or refund you in full. By paying you agree to our <a href="/terms" target="_blank" className="underline">booking terms</a>.</span>
                </p>
                {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p>}
                <button type="button" onClick={pay} disabled={!canPay}
                    className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-green-700 text-[15.5px] font-semibold text-white hover:bg-green-800 disabled:bg-gray-200 disabled:text-gray-500">
                    <Lock size={16} /> {busy ? 'Opening payment…' : `Pay ${naira(withFee(total))} securely`}
                </button>
                <p className="text-center text-[11.5px] text-gray-400">Paid through Paystack. The room is held for you for 10 minutes while you pay.</p>
            </div>
        </div>
    );
}
