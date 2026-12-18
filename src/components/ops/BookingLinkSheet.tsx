'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link2, Copy, Check, Share2, RefreshCw } from 'lucide-react';
import { paystackFee, withFee } from '@/lib/booking/paystack-fee';
import { Sheet, BigButton, Field, StayPicker, inputCls, naira, shiftIso, fmtDay, isoToday, openWhatsApp, useLiveUpdates } from './shared';

// Website rooms (owner, 17 Dec 2026): sold only on the website. Staff pick a room and the guest's dates,
// the app checks it is free, and they send the guest a link to pay on. The booking is credited to them
// when the guest pays, exactly like a booking they take in the app.

export interface LinkPreset { unitId?: string; date?: string; nights?: number; guestName?: string; phone?: string }

interface RoomState { free: boolean; why?: 'booked' | 'paying' | 'blocked' | 'inside'; text?: string; until?: string }
interface Room { id: string; label: string; propertyId: string; propertyName: string; area: string; roomTypeId: string; typeName: string; price: number; problem: string | null; state?: RoomState }
interface MyLink { code: string; link: string; room: string; checkIn: string; checkOut: string; total: number; at: string; state: 'sent' | 'paying' | 'paid' | 'not_paid' | 'over'; guest: string | null }
interface Listing { rooms: Room[]; online: boolean; isAdmin: boolean; mine: MyLink[] }
interface Made { link: string; room: string; typeName: string; area: string; checkIn: string; checkOut: string; nights: number; total: number; alsoSentBy: string | null; days: number }

const LINK_STATE: Record<MyLink['state'], { label: string; cls: string }> = {
    sent: { label: 'Not used yet', cls: 'bg-gray-100 text-gray-600' },
    paying: { label: 'Guest is paying now', cls: 'bg-purple-50 text-purple-700' },
    paid: { label: 'Paid · in your earnings', cls: 'bg-green-50 text-green-700' },
    not_paid: { label: 'Started, did not pay', cls: 'bg-amber-50 text-amber-700' },
    over: { label: 'Dates have passed', cls: 'bg-gray-100 text-gray-500' },
};
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });
const roomNote = (r: Room) => r.problem ? 'not ready' : !r.state || r.state.free ? 'free'
    : r.state.why === 'paying' ? `paying${r.state.until ? ` till ${time(r.state.until)}` : ''}` : r.state.why === 'blocked' ? 'blocked' : r.state.why === 'inside' ? 'guest inside' : 'booked';

export default function BookingLinkSheet({ preset, onClose, onChanged }: { preset?: LinkPreset; onClose: () => void; onChanged?: () => void }) {
    const [roomId, setRoomId] = useState(preset?.unitId || '');
    const [choosing, setChoosing] = useState(!preset?.unitId);      // the room list folds away once a room is picked
    const [checkIn, setCheckIn] = useState(preset?.date || isoToday());
    const [nights, setNights] = useState(Math.max(preset?.nights || 1, 1));
    const [list, setList] = useState<Listing | null>(null);
    const [listFor, setListFor] = useState('');
    const [made, setMade] = useState<Made | null>(null);
    const [others, setOthers] = useState<{ id: string; label: string }[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [guest, setGuest] = useState(preset?.guestName || '');
    const [phone, setPhone] = useState(preset?.phone || '');

    const checkOut = shiftIso(checkIn, nights);
    const key = `${checkIn}|${checkOut}`;

    const load = useCallback(async () => {
        try {
            const res = await fetch(`/api/ops/booking-links?in=${checkIn}&out=${checkOut}`, { cache: 'no-store' });
            const j = await res.json().catch(() => null);
            if (!res.ok || !j) { setError(j?.error || 'Could not load the rooms. Try again.'); return; }
            setList(j); setListFor(`${checkIn}|${checkOut}`); setError(null);
        } catch { setError('No connection. Try again.'); }
    }, [checkIn, checkOut]);
    useEffect(() => { const t = setTimeout(load, 150); return () => clearTimeout(t); }, [load]);
    // someone else books or starts paying while this is open: the rooms update by themselves
    useLiveUpdates(load);

    const room = list?.rooms.find(r => r.id === roomId) || null;
    const checked = listFor === key;
    const groups = useMemo(() => {
        const by = new Map<string, { key: string; title: string; price: number; rooms: Room[] }>();
        for (const r of list?.rooms || []) {
            const k = `${r.propertyId}:${r.roomTypeId}`;
            const g = by.get(k) || { key: k, title: r.propertyName, price: r.price, rooms: [] };
            g.rooms.push(r); by.set(k, g);
        }
        return [...by.values()];
    }, [list]);
    const usable = !!room && checked && !room.problem && !!room.state?.free;

    const make = async () => {
        if (!room) return;
        setBusy(true); setError(null); setOthers([]);
        try {
            const res = await fetch('/api/ops/booking-links', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roomId: room.id, checkIn, checkOut }) });
            const j = await res.json().catch(() => ({}));
            if (!res.ok) { await load(); setOthers(j.others || []); setError(j.error || 'Could not make the link'); return; }
            setMade(j); setCopied(false); onChanged?.();
        } catch { setError('No connection. Try again.'); } finally { setBusy(false); }
    };

    if (made) {
        const message = `Hello${guest.trim() ? ` ${guest.trim().split(' ')[0]}` : ''}! Here is your 9jaRooms booking link.\n\n` +
            `${made.typeName}${made.area && !made.typeName.includes(made.area) ? `, ${made.area}` : ''}\n${fmtDay(made.checkIn)} to ${fmtDay(made.checkOut)} (${made.nights} night${made.nights === 1 ? '' : 's'})\nRoom: ${naira(made.total)}\nYou pay online: ${naira(withFee(made.total))} (this includes the ${naira(paystackFee(made.total))} Paystack fee)\n\n` +
            `Book and pay here:\n${made.link}\n\nThe room is yours once you pay. Your address and check-in details come straight after.`;
        const copy = async () => {
            try { await navigator.clipboard.writeText(message); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { window.prompt('Copy this message', message); }
        };
        return (
            <Sheet title="Link ready to send" subtitle={`${made.room} · ${fmtDay(made.checkIn)} → ${fmtDay(made.checkOut)} · ${naira(made.total)} + ${naira(paystackFee(made.total))} fee`} onClose={onClose}>
                <div className="rounded-2xl bg-green-50 border border-green-200 px-4 py-3 text-[13.5px] text-green-900 space-y-1">
                    <p className="font-bold flex items-center gap-1.5"><Check size={15} /> {made.room} is free. Send the link now.</p>
                    <p>The room is not held yet. It is held once the guest starts paying, and the first guest to pay gets it.</p>
                    <p>When they pay, the booking goes into your earnings by itself.</p>
                </div>
                {made.alsoSentBy && <p className="text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">{made.alsoSentBy} has also sent a guest a link for this room on these dates. Ask your guest to pay quickly.</p>}
                <p className="flex items-center gap-2 break-all rounded-xl bg-white border border-gray-200 px-3 py-3 text-[14px] font-semibold text-gray-800"><Link2 size={16} className="shrink-0 text-green-600" />{made.link.replace(/^https?:\/\/(www\.)?/, '')}</p>
                <Field label="Guest name (optional)"><input className={inputCls} value={guest} onChange={e => setGuest(e.target.value)} autoComplete="off" /></Field>
                <Field label="Guest WhatsApp number (optional)" hint="Leave it empty to pick the chat in WhatsApp.">
                    <input type="tel" inputMode="tel" className={inputCls} value={phone} onChange={e => setPhone(e.target.value)} placeholder="0803 123 4567" autoComplete="off" />
                </Field>
                <BigButton onClick={() => openWhatsApp(message, phone)} icon={<Share2 size={18} />} className="!bg-[#25D366]">Send on WhatsApp</BigButton>
                <BigButton tone="secondary" onClick={copy} icon={copied ? <Check size={18} /> : <Copy size={18} />}>{copied ? 'Copied' : 'Copy the message'}</BigButton>
                <button type="button" onClick={() => { setMade(null); load(); }} className="w-full text-center text-[13px] font-semibold text-gray-500 underline">Make another link</button>
            </Sheet>
        );
    }

    return (
        <Sheet title="Make a booking link" subtitle="Website rooms: the guest pays on the website, you earn the commission" onClose={onClose}>
            {list && !list.online && (
                <p className="text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                    Online payment is switched off for now. {list.isAdmin ? 'You can make a link to test a booking yourself, but guests cannot pay yet.' : 'You can make links as soon as an admin switches it on.'}
                </p>
            )}
            {!list && !error && <p className="text-center text-gray-400 py-8">Checking the rooms…</p>}
            {list && list.rooms.length === 0 && <p className="text-sm text-gray-500 text-center py-6">No website rooms have been chosen yet.</p>}

            {groups.length > 0 && room && !choosing && (
                <div className="space-y-1.5">
                    <p className="text-[13px] font-semibold text-gray-600">1. The room</p>
                    <div className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${!checked ? 'border-gray-200 bg-white' : usable ? 'border-green-300 bg-green-50' : 'border-red-200 bg-red-50'}`}>
                        <span className="min-w-0">
                            <span className="block text-[17px] font-bold text-gray-900">{room.label} <span className={`text-[13px] font-semibold ${usable ? 'text-green-700' : 'text-red-600'}`}>{checked ? roomNote(room) : ''}</span></span>
                            <span className="block text-[13px] text-gray-600">{room.propertyName} · {naira(room.price)}/night</span>
                        </span>
                        <button type="button" onClick={() => setChoosing(true)} className="h-10 shrink-0 rounded-full border border-gray-300 bg-white px-4 text-[13px] font-semibold text-gray-800">Change</button>
                    </div>
                </div>
            )}
            {groups.length > 0 && (!room || choosing) && (
                <div className="space-y-1.5">
                    <p className="text-[13px] font-semibold text-gray-600">1. Pick the room <span className="font-normal text-gray-400">(free for {fmtDay(checkIn)} → {fmtDay(checkOut)})</span></p>
                    <div className="space-y-3">
                        {groups.map(g => (
                            <div key={g.key}>
                                <p className="text-[12px] font-semibold text-gray-500 mb-1.5">{g.title} <span className="font-normal text-gray-400">· {naira(g.price)}/night</span></p>
                                <div className="grid grid-cols-3 gap-2">
                                    {g.rooms.map(r => {
                                        const free = !r.problem && !!r.state?.free, on = r.id === roomId;
                                        return (
                                            <button key={r.id} type="button" onClick={() => { setRoomId(r.id); setChoosing(false); setOthers([]); setError(null); }} aria-pressed={on}
                                                className={`rounded-xl border px-2 py-2 text-center transition-colors ${on ? (free ? 'bg-green-600 border-green-600 text-white' : 'bg-gray-700 border-gray-700 text-white')
                                                    : free ? 'bg-white border-gray-200 text-gray-900' : 'bg-gray-50 border-gray-100 text-gray-400'} ${checked ? '' : 'opacity-60'}`}>
                                                <span className="block text-[14px] font-bold leading-tight">{r.label}</span>
                                                <span className={`block text-[11px] mt-0.5 ${on ? 'text-white/85' : free ? 'text-green-600 font-semibold' : ''}`}>{roomNote(r)}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {groups.length > 0 && (
                <div className="space-y-1.5">
                    <p className="text-[13px] font-semibold text-gray-600">2. Pick the guest&apos;s dates</p>
                    <StayPicker checkIn={checkIn} nights={nights} onCheckIn={setCheckIn} onNights={setNights} minDate={isoToday()} />
                </div>
            )}

            {error && (
                <div className="text-[13px] text-red-700 bg-red-50 rounded-xl px-3 py-2 space-y-2">
                    <p>{error}</p>
                    {!list && <button type="button" onClick={load} className="font-semibold underline flex items-center gap-1"><RefreshCw size={13} /> Try again</button>}
                </div>
            )}
            {!error && room && checked && (room.problem || !room.state?.free) && (
                <p className="text-[13px] text-red-700 bg-red-50 rounded-xl px-3 py-2">{room.problem || `${room.label} is ${room.state?.text || 'taken'}.`}{!room.problem && ' Pick another room or other dates.'}</p>
            )}
            {others.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[13px] text-gray-600">
                    Same kind, free on these dates:
                    {others.slice(0, 6).map(o => <button key={o.id} type="button" onClick={() => { setRoomId(o.id); setChoosing(false); setOthers([]); setError(null); }} className="h-9 px-3 rounded-full border border-green-300 bg-green-50 font-semibold text-green-800">{o.label}</button>)}
                </div>
            )}

            {groups.length > 0 && (
                <BigButton onClick={make} busy={busy} disabled={!usable || (!list?.online && !list?.isAdmin)} icon={<Link2 size={18} />}>
                    {room ? `Confirm ${room.label} and make the link` : 'Pick a room first'}
                </BigButton>
            )}

            {(list?.mine || []).length > 0 && (
                <div>
                    <p className="text-[11px] font-bold uppercase tracking-wide text-gray-400 mb-1.5">My links this week</p>
                    <ul className="divide-y divide-gray-100 rounded-2xl border border-gray-200 overflow-hidden bg-white">
                        {list!.mine.map(l => (
                            <li key={l.code} className="px-4 py-2.5 text-[13px] flex items-center justify-between gap-2">
                                <span className="min-w-0">
                                    <b>{l.room}</b> <span className="text-gray-500">· {fmtDay(l.checkIn)} → {fmtDay(l.checkOut)} · {naira(l.total)}</span>
                                    {l.guest && <span className="block text-[12px] text-gray-500">{l.guest}</span>}
                                </span>
                                <span className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-semibold ${LINK_STATE[l.state].cls}`}>{LINK_STATE[l.state].label}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </Sheet>
    );
}
