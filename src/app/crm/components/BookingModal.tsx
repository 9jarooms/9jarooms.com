'use client';

import { useEffect, useRef, useState } from 'react';
import { X, MessageCircle, Trash2 } from 'lucide-react';
import { ReceiptPicker, receiptLink } from '@/components/ops/shared';

export function naira(n: number) {
    return '₦' + Number(n || 0).toLocaleString('en-NG');
}

function addDaysLocal(d: Date, n: number) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }

export function waLink(phone: string | null | undefined, text: string) {
    if (!phone) return null;
    let digits = phone.replace(/[^0-9]/g, '');
    if (digits.startsWith('0')) digits = '234' + digits.slice(1);
    if (!digits.startsWith('234') && digits.length === 10) digits = '234' + digits;
    return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

const STATUS_LABELS: Record<string, string> = {
    pending: 'Pending payment',
    confirmed: 'Confirmed',
    paid: 'Paid',
    checked_in: 'Checked in',
    completed: 'Checked out',
    cancelled: 'Cancelled',
    no_show: 'No show',
};

const SOURCES = ['website', 'whatsapp', 'phone', 'walk_in', 'referral', 'booking_com', 'airbnb', 'other'];
const PAY_METHODS = ['Bank Transfer', 'POS', 'Moniepoint', 'Cash', 'Other', 'Refund'];
const ID_TYPES = ['NIN', 'National ID', "Driver's Licence", 'Passport', 'Voter Card', 'Other'];

interface Props {
    bookingId: string;
    onClose: () => void;
    onChanged: () => void;
}

export default function BookingModal({ bookingId, onClose, onChanged }: Props) {
    const [tab, setTab] = useState<'booking' | 'payments'>('booking');
    const [data, setData] = useState<any>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [form, setForm] = useState<any>({});
    const [payAmount, setPayAmount] = useState('');
    const [payMethod, setPayMethod] = useState('');
    const [payRef, setPayRef] = useState('');
    // one id per payment attempt (same id on a retry, a new one when anything is changed)
    const payAttempt = useRef('');
    const [payReceipt, setPayReceipt] = useState<{ path: string; name: string } | null>(null);
    // Stay editor: move unit, extend / change dates, optional price recalculation
    const [stay, setStay] = useState<{ unitId: string; checkIn: string; nights: number; autoPrice: boolean }>({
        unitId: '', checkIn: '', nights: 1, autoPrice: true,
    });

    const load = async () => {
        const res = await fetch(`/api/crm/bookings/${bookingId}`);
        const json = await res.json();
        if (res.ok) {
            setData(json);
            const b = json.booking;
            setForm({
                guestName: b.guest_name || '',
                guestPhone: b.guest_phone || '',
                guestEmail: b.guest_email || '',
                guestIdType: b.guest_id_type || '',
                guestIdNumber: b.guest_id_number || '',
                adults: b.adults ?? 1,
                children: b.children ?? 0,
                notes: b.notes || '',
                bookingSource: b.booking_source || 'website',
                totalAmount: Number(b.total_amount),
            });
            setStay({
                unitId: b.room_id || '',
                checkIn: b.check_in || '',
                nights: b.nights || 1,
                autoPrice: true,
            });
        } else setError(json.error);
    };

    useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [bookingId]);

    const patch = async (payload: any) => {
        setBusy(true); setError(null);
        const res = await fetch(`/api/crm/bookings/${bookingId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            // refused if someone changed this booking since it was opened here
            body: JSON.stringify({ expectedStatus: data?.booking?.status, ...payload }),
        });
        const json = await res.json();
        setBusy(false);
        if (!res.ok) { setError(json.error); return false; }
        await load();
        onChanged();
        return true;
    };

    // local-date ISO (avoids the UTC day-shift in WAT)
    const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const stayNights = Math.max(Number(stay.nights) || 0, 0);
    const stayCheckOut = stay.checkIn
        ? isoDate(addDaysLocal(new Date(stay.checkIn + 'T00:00:00'), stayNights))
        : '';
    const perNight = data?.booking ? Number(data.booking.price_per_night) : 0;
    const autoTotal = Math.round(perNight * stayNights);

    const saveStay = async () => {
        if (!stay.checkIn || stayNights < 1) { setError('Enter a check-in date and at least 1 night'); return; }
        const payload: any = { roomId: stay.unitId, checkIn: stay.checkIn, checkOut: stayCheckOut };
        if (stay.autoPrice) payload.totalAmount = autoTotal;
        await patch(payload);
    };

    const saveDetails = () => patch({
        guestName: form.guestName,
        guestPhone: form.guestPhone || null,
        guestEmail: form.guestEmail || null,
        guestIdType: form.guestIdType || null,
        guestIdNumber: form.guestIdNumber || null,
        adults: Number(form.adults) || 0,
        children: Number(form.children) || 0,
        notes: form.notes || null,
        bookingSource: form.bookingSource,
        totalAmount: Number(form.totalAmount) || 0,
    });

    const addPayment = async (force = false): Promise<void> => {
        const typed = Number(payAmount);
        if (!typed || typed <= 0) return;
        if (!payMethod) { setError('Pick how it was paid'); return; }

        if (!payAttempt.current) payAttempt.current = crypto.randomUUID();
        setBusy(true); setError(null);
        const res = await fetch(`/api/crm/bookings/${bookingId}/payments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ amount: payMethod === 'Refund' ? -typed : typed, method: payMethod, reference: payRef.trim() || null, receiptPath: payReceipt?.path || null,
                requestId: payAttempt.current, force }),
        });
        setBusy(false);
        if (res.ok) { payAttempt.current = ''; setPayAmount(''); setPayRef(''); setPayReceipt(null); await load(); onChanged(); return; }
        const j = await res.json();
        if (!force && ['duplicate', 'overpay'].includes(j.details?.warning)) { payAttempt.current = ''; if (confirm(j.error)) return addPayment(true); }
        setError(j.error);
    };

    const deletePayment = async (paymentId: string) => {
        setBusy(true);
        await fetch(`/api/crm/bookings/${bookingId}/payments?paymentId=${paymentId}`, { method: 'DELETE' });
        setBusy(false);
        await load(); onChanged();
    };

    if (!data) {
        return (
            <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center" onClick={onClose}>
                <div className="bg-white rounded-xl p-8 text-sm text-stone-500">{error || 'Loading booking…'}</div>
            </div>
        );
    }

    const b = data.booking;
    const paid = data.paid;
    const balance = Number(b.total_amount) - paid;
    const wa = waLink(b.guest_phone,
        `Hello ${b.guest_name}, this is 9jaRooms about your booking (${b.check_in} to ${b.check_out}).` +
        (balance > 0 ? ` Outstanding balance: ${naira(balance)}.` : '')
    );

    const statusBtn = (status: string, label: string, cls: string) => (
        <button
            key={status}
            disabled={busy || b.status === status}
            onClick={() => {
                // one click no longer changes a stay: say what will happen first (audit 9 Dec, B2-02)
                const ask: Record<string, string> = {
                    cancelled: `Cancel this booking for ${b.guest_name}? Its nights from tonight go back on sale.`,
                    no_show: `Mark ${b.guest_name} as a no-show? The room goes back on sale from tonight.`,
                    completed: `Check out ${b.guest_name}? Any nights left go back on sale from tonight.`,
                };
                if (ask[status] && !confirm(ask[status])) return;
                patch({ status });
            }}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-opacity disabled:opacity-40 ${cls}`}
        >
            {label}
        </button>
    );

    return (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center overflow-y-auto py-10" onClick={onClose}>
            <div className="bg-white rounded-xl w-[680px] max-w-[94vw] shadow-2xl" onClick={e => e.stopPropagation()}>
                {/* header */}
                <div className="flex items-start justify-between px-6 pt-5 pb-3 border-b border-stone-200">
                    <div>
                        <h2 className="font-bold text-lg text-stone-900">{b.guest_name}</h2>
                        <p className="text-xs text-stone-500 mt-0.5">
                            {b.property?.name} · Unit {b.room?.unit_code || b.room?.name} · {b.check_in} → {b.check_out} · {b.nights} night{b.nights === 1 ? '' : 's'}
                        </p>
                        <span className="inline-block mt-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold bg-stone-100 text-stone-700">
                            {STATUS_LABELS[b.status] || b.status}
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        {wa && (
                            <a href={wa} target="_blank" rel="noopener noreferrer"
                               className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#25D366] text-white text-xs font-semibold">
                                <MessageCircle size={14} /> WhatsApp
                            </a>
                        )}
                        <button onClick={onClose} className="p-1.5 rounded-md hover:bg-stone-100"><X size={18} /></button>
                    </div>
                </div>

                {/* money strip */}
                <div className="grid grid-cols-3 divide-x divide-stone-200 border-b border-stone-200 text-center">
                    <div className="py-3"><p className="text-[11px] uppercase tracking-wide text-stone-400">Total</p><p className="font-bold">{naira(b.total_amount)}</p></div>
                    <div className="py-3"><p className="text-[11px] uppercase tracking-wide text-stone-400">Paid</p><p className="font-bold text-[#008737]">{naira(paid)}</p></div>
                    <div className="py-3"><p className="text-[11px] uppercase tracking-wide text-stone-400">Balance</p><p className={`font-bold ${balance > 0 ? 'text-[#c75146]' : 'text-stone-500'}`}>{naira(Math.max(balance, 0))}</p></div>
                </div>

                {/* status actions */}
                <div className="flex flex-wrap gap-2 px-6 py-3 border-b border-stone-200">
                    {statusBtn('confirmed', 'Confirm', 'bg-amber-500 text-white')}
                    {statusBtn('checked_in', 'Check in', 'bg-[#008737] text-white')}
                    {statusBtn('completed', 'Check out', 'bg-[#02572a] text-white')}
                    {statusBtn('no_show', 'No show', 'bg-stone-400 text-white')}
                    {statusBtn('cancelled', 'Cancel booking', 'bg-[#c75146] text-white')}
                </div>

                {/* tabs */}
                <div className="flex border-b border-stone-200 text-sm">
                    {(['booking', 'payments'] as const).map(t => (
                        <button key={t} onClick={() => setTab(t)}
                            className={`px-6 py-2.5 font-medium capitalize border-b-2 -mb-px ${tab === t ? 'border-[#008737] text-[#008737]' : 'border-transparent text-stone-500'}`}>
                            {t}
                        </button>
                    ))}
                </div>

                {error && <p className="mx-6 mt-3 text-xs text-[#c75146] bg-red-50 rounded-md px-3 py-2">{error}</p>}

                {tab === 'booking' && (
                    <div className="px-4 sm:px-6 py-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                        {/* Stay & unit — move room, extend / change dates */}
                        <div className="sm:col-span-2 rounded-lg border border-stone-200 bg-stone-50/60 p-3">
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-xs font-semibold text-stone-600 uppercase tracking-wide">Stay &amp; unit</span>
                                <div className="flex gap-1.5">
                                    <button type="button" onClick={() => setStay(s => ({ ...s, nights: (Number(s.nights) || 0) + 1 }))}
                                        className="px-2 py-1 rounded-md bg-white border border-stone-300 text-[11px] font-semibold text-stone-600 hover:bg-stone-100">+1 night</button>
                                    <button type="button" onClick={() => setStay(s => ({ ...s, nights: (Number(s.nights) || 0) + 7 }))}
                                        className="px-2 py-1 rounded-md bg-white border border-stone-300 text-[11px] font-semibold text-stone-600 hover:bg-stone-100">+7 nights</button>
                                </div>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                                <label className="block">
                                    <span className="text-[11px] text-stone-500">Unit</span>
                                    <select className="mt-1 w-full border border-stone-300 rounded-md px-2 py-1.5 bg-white text-sm"
                                        value={stay.unitId} onChange={e => setStay(s => ({ ...s, unitId: e.target.value }))}>
                                        {(data.units || []).map((u: any) => (
                                            <option key={u.id} value={u.id}>{u.unit_code || u.name}</option>
                                        ))}
                                    </select>
                                </label>
                                <label className="block">
                                    <span className="text-[11px] text-stone-500">Check-in</span>
                                    <input type="date" className="mt-1 w-full border border-stone-300 rounded-md px-2 py-1.5 text-sm"
                                        value={stay.checkIn} onChange={e => setStay(s => ({ ...s, checkIn: e.target.value }))} />
                                </label>
                                <label className="block">
                                    <span className="text-[11px] text-stone-500">Nights</span>
                                    <input type="number" min={1} className="mt-1 w-full border border-stone-300 rounded-md px-2 py-1.5 text-sm"
                                        value={stay.nights} onChange={e => setStay(s => ({ ...s, nights: Number(e.target.value) }))} />
                                </label>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5">
                                <span className="text-[11px] text-stone-500">
                                    Check-out <span className="font-semibold text-stone-700">{stayCheckOut || '—'}</span>
                                    {stay.autoPrice && stayNights > 0 && <> · new total <span className="font-semibold text-stone-700">{naira(autoTotal)}</span></>}
                                </span>
                                <label className="flex items-center gap-1.5 text-[11px] text-stone-600">
                                    <input type="checkbox" checked={stay.autoPrice} onChange={e => setStay(s => ({ ...s, autoPrice: e.target.checked }))} />
                                    Auto-recalculate price
                                </label>
                            </div>
                            <div className="flex justify-end mt-2">
                                <button disabled={busy} onClick={saveStay}
                                    className="px-3.5 py-1.5 rounded-md bg-[#02572a] text-white text-xs font-semibold disabled:opacity-50">
                                    Save stay &amp; unit
                                </button>
                            </div>
                        </div>

                        <label className="block">
                            <span className="text-xs text-stone-500">Guest name</span>
                            <input className="mt-1 w-full border border-stone-300 rounded-md px-2.5 py-1.5" value={form.guestName || ''} onChange={e => setForm({ ...form, guestName: e.target.value })} />
                        </label>
                        <label className="block">
                            <span className="text-xs text-stone-500">Phone / WhatsApp</span>
                            <input className="mt-1 w-full border border-stone-300 rounded-md px-2.5 py-1.5" value={form.guestPhone || ''} onChange={e => setForm({ ...form, guestPhone: e.target.value })} />
                        </label>
                        <label className="block">
                            <span className="text-xs text-stone-500">Email</span>
                            <input className="mt-1 w-full border border-stone-300 rounded-md px-2.5 py-1.5" value={form.guestEmail || ''} onChange={e => setForm({ ...form, guestEmail: e.target.value })} />
                        </label>
                        <label className="block">
                            <span className="text-xs text-stone-500">Source</span>
                            <select className="mt-1 w-full border border-stone-300 rounded-md px-2 py-1.5 bg-white" value={form.bookingSource || 'website'} onChange={e => setForm({ ...form, bookingSource: e.target.value })}>
                                {SOURCES.map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
                            </select>
                        </label>
                        <label className="block">
                            <span className="text-xs text-stone-500">ID type</span>
                            <select className="mt-1 w-full border border-stone-300 rounded-md px-2 py-1.5 bg-white" value={form.guestIdType || ''} onChange={e => setForm({ ...form, guestIdType: e.target.value })}>
                                <option value="">—</option>
                                {ID_TYPES.map(s => <option key={s} value={s}>{s}</option>)}
                            </select>
                        </label>
                        <label className="block">
                            <span className="text-xs text-stone-500">ID number</span>
                            <input className="mt-1 w-full border border-stone-300 rounded-md px-2.5 py-1.5" value={form.guestIdNumber || ''} onChange={e => setForm({ ...form, guestIdNumber: e.target.value })} />
                        </label>
                        <label className="block">
                            <span className="text-xs text-stone-500">Adults</span>
                            <input type="number" min={0} className="mt-1 w-full border border-stone-300 rounded-md px-2.5 py-1.5" value={form.adults ?? 1} onChange={e => setForm({ ...form, adults: e.target.value })} />
                        </label>
                        <label className="block">
                            <span className="text-xs text-stone-500">Children</span>
                            <input type="number" min={0} className="mt-1 w-full border border-stone-300 rounded-md px-2.5 py-1.5" value={form.children ?? 0} onChange={e => setForm({ ...form, children: e.target.value })} />
                        </label>
                        <label className="block sm:col-span-2">
                            <span className="text-xs text-stone-500">Total price (₦)</span>
                            <input type="number" min={0} className="mt-1 w-full border border-stone-300 rounded-md px-2.5 py-1.5" value={form.totalAmount ?? 0} onChange={e => setForm({ ...form, totalAmount: e.target.value })} />
                        </label>
                        <label className="block sm:col-span-2">
                            <span className="text-xs text-stone-500">Notes</span>
                            <textarea rows={2} className="mt-1 w-full border border-stone-300 rounded-md px-2.5 py-1.5" value={form.notes || ''} onChange={e => setForm({ ...form, notes: e.target.value })} />
                        </label>
                        <div className="sm:col-span-2 flex justify-end">
                            <button disabled={busy} onClick={saveDetails}
                                className="px-4 py-2 rounded-md bg-[#008737] text-white text-sm font-semibold disabled:opacity-50">
                                Save changes
                            </button>
                        </div>
                    </div>
                )}

                {tab === 'payments' && (
                    <div className="px-6 py-4">
                        {(data.payments || []).length === 0 && b.status !== 'paid' && (
                            <p className="text-sm text-stone-400 mb-3">No payments recorded yet.</p>
                        )}
                        {b.status === 'paid' && (
                            <p className="text-sm text-[#008737] font-medium mb-3">Paid online via Paystack ({naira(b.total_amount)}).</p>
                        )}
                        <ul className="divide-y divide-stone-100 mb-4">
                            {(data.payments || []).map((p: any) => (
                                <li key={p.id} className="flex items-center justify-between py-2 text-sm">
                                    <span>{naira(p.amount)} <span className="text-stone-400">· {p.method || '—'} · {new Date(p.created_at).toLocaleDateString()}{p.reference ? ` · ref ${p.reference}` : ''}</span>
                                        {p.receipt_path && <a href={receiptLink(p.receipt_path)} target="_blank" rel="noopener noreferrer" className="ml-2 text-[#008737] underline">receipt</a>}</span>
                                    <button onClick={() => deletePayment(p.id)} className="text-stone-300 hover:text-[#c75146]"><Trash2 size={14} /></button>
                                </li>
                            ))}
                        </ul>
                        <div className="flex flex-wrap gap-2">
                            <input type="number" min={0} placeholder="Amount (₦)" value={payAmount} onChange={e => { payAttempt.current = ''; setPayAmount(e.target.value); }}
                                className="flex-1 min-w-[120px] border border-stone-300 rounded-md px-2.5 py-2 text-sm" />
                            <select value={payMethod} onChange={e => { payAttempt.current = ''; setPayMethod(e.target.value); }}
                                className="border border-stone-300 rounded-md px-2 py-1.5 text-sm bg-white">
                                <option value="">How was it paid?</option>
                                {PAY_METHODS.map(m => <option key={m}>{m}</option>)}
                            </select>
                            {/transfer|moniepoint|pos|refund/i.test(payMethod) && (
                                <input placeholder={/transfer/i.test(payMethod) ? 'Transfer reference (needed)' : 'Reference (optional)'} value={payRef} onChange={e => { payAttempt.current = ''; setPayRef(e.target.value); }}
                                    className="flex-1 min-w-[140px] border border-stone-300 rounded-md px-2.5 py-2 text-sm" />
                            )}
                            <ReceiptPicker bookingId={bookingId} receipt={payReceipt} onChange={r => { payAttempt.current = ''; setPayReceipt(r); }} />
                            <button disabled={busy || !payAmount} onClick={() => addPayment()}
                                className="px-4 py-1.5 rounded-md bg-[#008737] text-white text-sm font-semibold disabled:opacity-50">
                                Record payment
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
