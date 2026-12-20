'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Phone, MessageCircle, MapPin, Copy, Check, Search, Pencil, Clock } from 'lucide-react';

// Property info (owner, 20 Dec 2026): everything about each building on one page. Search a room code to
// find its building and caretaker. See /api/crm/property-info.

type Room = { id: string; code: string; type: string | null; price: number; website: boolean; status: 'free' | 'guest' | 'blocked' | 'paying'; guest: { name: string; until: string; overdue: boolean; leavingToday: boolean } | null; note: string | null };
type Building = {
    id: string; name: string; area: string; address: string; live: boolean;
    caretaker: { name: string; phone: string; from: 'property' | 'area' | 'office' } | null;
    checkIn: string; checkOut: string; minimumStay: number; discounts: { text: string; applied: boolean }[];
    houseRules: string; instructions: string; rooms: Room[];
};

const card = 'bg-white rounded-2xl border border-stone-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.05)] mb-5';
const digits = (s: string) => s.replace(/\D/g, '');
const intl = (s: string) => { const d = digits(s); return d.startsWith('234') ? d : d.startsWith('0') ? `234${d.slice(1)}` : d; };
const readable = (s: string) => { const d = digits(s); const l = d.startsWith('234') ? `0${d.slice(3)}` : d; return l.length === 11 ? `${l.slice(0, 4)} ${l.slice(4, 7)} ${l.slice(7)}` : s; };
// the buildings staff work with: on the website, or more than one room (the rest are old one-room listings)
const main = (b: Building) => b.live || b.rooms.length > 1;
const norm = (s: string) => s.toLowerCase().replace(/[\s_-]/g, '');

const STATUS: Record<Room['status'], { label: string; cls: string }> = {
    free: { label: 'Free tonight', cls: 'bg-green-50 text-green-800 border-green-200' },
    guest: { label: 'Guest in', cls: 'bg-stone-100 text-stone-700 border-stone-200' },
    blocked: { label: 'Blocked', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
    paying: { label: 'Being paid for', cls: 'bg-blue-50 text-blue-800 border-blue-200' },
};

export default function PropertyInfoClient() {
    const [data, setData] = useState<{ buildings: Building[]; canEdit: boolean } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [q, setQ] = useState('');
    const [showOff, setShowOff] = useState(false);

    const load = useCallback(async () => {
        const res = await fetch('/api/crm/property-info', { cache: 'no-store' });
        const j = await res.json().catch(() => null);
        if (!res.ok || !j) { setError(j?.error || 'Could not load the properties'); return; }
        setError(null);
        setData(j);
    }, []);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { load(); }, [load]);

    const search = norm(q);
    const shown = useMemo(() => {
        if (!data) return [];
        if (!search) return data.buildings.filter(b => main(b) || showOff);
        return data.buildings.filter(b => b.rooms.some(r => norm(r.code).includes(search))
            || norm(b.name).includes(search) || norm(b.area).includes(search) || norm(b.caretaker?.name || '').includes(search));
    }, [data, search, showOff]);
    const offCount = data?.buildings.filter(b => !main(b)).length || 0;

    if (error) return <div className="p-6 text-red-700">{error}</div>;
    if (!data) return <div className="p-6 text-stone-500">Loading…</div>;

    return (
        <div className="p-4 sm:p-6 max-w-3xl">
            <h1 className="text-[22px] sm:text-[26px] font-extrabold tracking-tight text-stone-900 mb-1">Property info</h1>
            <p className="text-[14px] text-stone-500 mb-4">Each building&apos;s address, caretaker, rooms and rules. Type a room code to find it.</p>

            <label className="relative block mb-5">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-stone-400" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="Room, building or caretaker, e.g. ST 2B"
                    className="w-full h-11 rounded-xl border border-stone-300 bg-white pl-9 pr-3 text-[15px] outline-none focus:border-green-500" />
            </label>

            {shown.length === 0 && <p className="text-[14px] text-stone-500">Nothing matches &quot;{q}&quot;.</p>}
            {shown.map(b => <BuildingCard key={b.id} b={b} search={search} canEdit={data.canEdit} onSaved={load} />)}

            {!search && offCount > 0 && (
                <button type="button" onClick={() => setShowOff(v => !v)} className="text-[13px] font-semibold text-stone-500 underline">
                    {showOff ? 'Hide' : 'Show'} {offCount} old one-room listings (not on the website)
                </button>
            )}
        </div>
    );
}

function BuildingCard({ b, search, canEdit, onSaved }: { b: Building; search: string; canEdit: boolean; onSaved: () => void }) {
    const [copied, setCopied] = useState(false);
    const [editing, setEditing] = useState(false);
    const free = b.rooms.filter(r => r.status === 'free').length;
    const web = b.rooms.filter(r => r.website).length;
    const rules = b.houseRules || 'Standard rules (the same five every guest gets in their email).';

    const copy = async () => {
        try { await navigator.clipboard.writeText(b.address); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { window.prompt('Copy the address', b.address); }
    };

    return (
        <div className={card}>
            <div className="px-5 pt-4 pb-3 border-b border-stone-200">
                <div className="flex flex-wrap items-baseline gap-x-2">
                    <h2 className="text-[17px] font-bold text-stone-900">{b.name}</h2>
                    <span className="text-[13px] text-stone-500">{b.area}</span>
                    {b.live ? <span className="text-[11.5px] font-semibold text-green-700 bg-green-50 rounded px-1.5">live</span>
                        : <span className="text-[11.5px] font-semibold text-stone-500 bg-stone-100 rounded px-1.5">not on the website</span>}
                </div>
                <p className="mt-1 text-[12.5px] text-stone-500">{b.rooms.length} rooms · {free} free tonight{web ? ` · ${web} website rooms` : ''}</p>
            </div>

            <div className="px-5 py-4 space-y-4">
                {/* address */}
                <div className="flex items-start gap-2.5">
                    <MapPin className="h-4 w-4 mt-0.5 shrink-0 text-stone-400" />
                    {b.address ? (
                        <div className="min-w-0">
                            <p className="text-[14.5px] text-stone-800">{b.address}</p>
                            <div className="mt-1.5 flex gap-2">
                                <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${b.address}, Abuja`)}`} target="_blank" rel="noopener noreferrer"
                                    className="h-8 px-3 rounded-lg border border-stone-300 text-[13px] font-semibold flex items-center">Open in Maps</a>
                                <button type="button" onClick={copy} className="h-8 px-3 rounded-lg border border-stone-300 text-[13px] font-semibold flex items-center gap-1">
                                    {copied ? <><Check className="h-3.5 w-3.5" />Copied</> : <><Copy className="h-3.5 w-3.5" />Copy</>}
                                </button>
                            </div>
                        </div>
                    ) : <p className="text-[14px] text-red-700">No address saved. Add it in Properties → Edit.</p>}
                </div>

                {/* caretaker */}
                <div className="rounded-xl bg-stone-50 border border-stone-200 px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                        <p className="text-[11.5px] font-bold uppercase tracking-wide text-stone-400">Caretaker</p>
                        {canEdit && !editing && <button type="button" onClick={() => setEditing(true)} className="text-[12.5px] font-semibold text-stone-500 flex items-center gap-1"><Pencil className="h-3 w-3" />Change</button>}
                    </div>
                    {editing ? <CaretakerForm b={b} onDone={(saved) => { setEditing(false); if (saved) onSaved(); }} /> : b.caretaker ? (
                        <>
                            <p className="mt-0.5 text-[16px] font-bold text-stone-900">{b.caretaker.name} <span className="font-medium text-stone-600">· {readable(b.caretaker.phone)}</span></p>
                            {b.caretaker.from === 'area' && <p className="text-[12px] text-stone-500">The {b.area} caretaker (none set for this building alone).</p>}
                            {b.caretaker.from === 'office' && <p className="text-[12px] text-amber-700">No caretaker set: guests are given the office number.</p>}
                            <div className="mt-2 flex gap-2">
                                <a href={`tel:+${intl(b.caretaker.phone)}`} className="h-9 px-3.5 rounded-lg bg-white border border-stone-300 text-[13.5px] font-semibold flex items-center gap-1.5"><Phone className="h-3.5 w-3.5" />Call</a>
                                <a href={`https://wa.me/${intl(b.caretaker.phone)}`} target="_blank" rel="noopener noreferrer" className="h-9 px-3.5 rounded-lg bg-[#25D366] text-white text-[13.5px] font-semibold flex items-center gap-1.5"><MessageCircle className="h-3.5 w-3.5" />WhatsApp</a>
                            </div>
                        </>
                    ) : <p className="mt-0.5 text-[14px] text-amber-700">No caretaker set.</p>}
                </div>

                {/* times and terms */}
                <div className="grid grid-cols-2 gap-2 text-[13.5px]">
                    <p className="rounded-lg bg-stone-50 px-3 py-2"><span className="flex items-center gap-1 text-[11.5px] text-stone-400"><Clock className="h-3 w-3" />Check-in</span><b className="text-stone-800">{b.checkIn}</b></p>
                    <p className="rounded-lg bg-stone-50 px-3 py-2"><span className="flex items-center gap-1 text-[11.5px] text-stone-400"><Clock className="h-3 w-3" />Check-out</span><b className="text-stone-800">{b.checkOut}</b></p>
                </div>
                <div className="text-[13.5px] text-stone-700 space-y-1">
                    <p><span className="text-stone-500">Minimum stay:</span> {b.minimumStay > 1 ? `${b.minimumStay} nights` : '1 night'}</p>
                    <p><span className="text-stone-500">Long-stay discounts:</span> {b.discounts.length ? '' : 'none'}</p>
                    {b.discounts.map((d, i) => (
                        <p key={i} className="pl-3">• {d.text}{!d.applied && <span className="ml-1.5 text-[12px] font-semibold text-amber-700">(not applied by the booking system)</span>}</p>
                    ))}
                    <p><span className="text-stone-500">House rules:</span> <span className="whitespace-pre-line">{rules}</span></p>
                    {b.instructions && <p><span className="text-stone-500">Check-in instructions:</span> <span className="whitespace-pre-line">{b.instructions}</span></p>}
                </div>

                {/* rooms */}
                <div>
                    <p className="text-[11.5px] font-bold uppercase tracking-wide text-stone-400 mb-1.5">Rooms</p>
                    <div className="divide-y divide-stone-100 rounded-xl border border-stone-200">
                        {b.rooms.map(r => {
                            const hit = !!search && norm(r.code).includes(search);
                            const s = STATUS[r.status];
                            return (
                                <div key={r.id} className={`flex items-center gap-2 px-3 py-2 text-[13.5px] ${hit ? 'bg-yellow-50' : ''}`}>
                                    <span className="w-16 shrink-0 font-bold text-stone-900">{r.code}</span>
                                    <span className="min-w-0 flex-1 text-stone-600">
                                        <span className="block truncate">{r.type || 'No group'}{r.price ? ` · ₦${r.price.toLocaleString('en-NG')}` : ''}</span>
                                        {r.guest && <span className={`block truncate text-[12.5px] ${r.guest.overdue && !r.guest.leavingToday ? 'text-red-700' : 'text-stone-500'}`}>{r.guest.name} · {r.guest.leavingToday ? 'leaving today' : r.guest.overdue ? `was due out ${r.guest.until}` : `until ${r.guest.until}`}</span>}
                                    </span>
                                    {r.website && <span className="shrink-0 text-[11px] font-semibold text-green-700 bg-green-50 rounded px-1.5">website</span>}
                                    <span title={r.note || undefined} className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[11.5px] font-semibold ${s.cls}`}>{s.label}</span>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>
        </div>
    );
}

function CaretakerForm({ b, onDone }: { b: Building; onDone: (saved: boolean) => void }) {
    const [name, setName] = useState(b.caretaker?.from === 'office' ? '' : b.caretaker?.name || '');
    const [phone, setPhone] = useState(b.caretaker?.from === 'office' ? '' : b.caretaker?.phone || '');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const save = async () => {
        setBusy(true); setErr('');
        const res = await fetch('/api/crm/property-info', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ propertyId: b.id, name, phone }) });
        const j = await res.json().catch(() => ({}));
        setBusy(false);
        if (!res.ok) { setErr(j.error || 'Could not save'); return; }
        onDone(true);
    };
    const input = 'mt-1 w-full h-10 rounded-lg border border-stone-300 bg-white px-3 text-[14.5px] outline-none focus:border-green-500';
    return (
        <div className="mt-2 space-y-2">
            <label className="block text-[12.5px] text-stone-600">Name<input value={name} onChange={e => setName(e.target.value)} className={input} /></label>
            <label className="block text-[12.5px] text-stone-600">Phone (also used for WhatsApp)<input value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" placeholder="0803 123 4567" className={input} /></label>
            <p className="text-[12px] text-stone-500">Guests booked at {b.name} get this name and number in their confirmation email.</p>
            {err && <p className="text-[13px] text-red-700">{err}</p>}
            <div className="flex gap-2">
                <button type="button" onClick={save} disabled={busy || name.trim().length < 2 || digits(phone).length < 10} className="h-9 px-4 rounded-lg bg-green-600 text-white text-[13.5px] font-semibold disabled:bg-stone-300">{busy ? 'Saving…' : 'Save'}</button>
                <button type="button" onClick={() => onDone(false)} className="h-9 px-4 rounded-lg border border-stone-300 text-[13.5px] font-semibold">Cancel</button>
            </div>
        </div>
    );
}
