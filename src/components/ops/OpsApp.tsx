'use client';

import { Children, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Plus, RefreshCw, Search, ChevronRight, Pencil, EyeOff, ImageOff, AlertTriangle, DoorOpen, Link2 } from 'lucide-react';
import {
    BookingCard, KindPill, isoToday, fmtDay, naira, balanceOf, owes, shiftIso, cacheGet, fetchCached,
    unitLabel, groupAllUnits, unitPrice, relDayLower,
    type OpsToday, type OpsBooking, type UnitState, useLiveUpdates, syncClock } from './shared';
import BookingSheet from './BookingSheet';
import NewBookingSheet, { type NewBookingPreset } from './NewBookingSheet';
import BookingLinkSheet, { type LinkPreset } from './BookingLinkSheet';
import UnitSheet from './UnitSheet';
import FindRoomPanel from './FindRoomPanel';
import RoomTypeSheet from './RoomTypeSheet';

type Tab = 'today' | 'find' | 'units' | 'bookings';
const TABS: { key: Tab; label: string }[] = [
    { key: 'today', label: 'Today' },
    { key: 'find', label: 'Find' },
    { key: 'units', label: 'Units' },
    { key: 'bookings', label: 'Bookings' },
];
const STORE_KEY = 'ops-property';

// The day-to-day screen for whoever is on the ground: who's arriving,
// who's leaving, who's in, which units are free — and one tap to act.
// Shared by the caretaker portal (/dashboard) and the CRM (/crm/today).
export default function OpsApp({ initialTab = 'today', bottomBar = false }: { initialTab?: Tab; bottomBar?: boolean }) {
    const [tab, setTab] = useState<Tab>(initialTab);
    const [propertyId, setPropertyId] = useState<string | null>(null); // null = not resolved yet
    const [data, setData] = useState<OpsToday | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [openBooking, setOpenBooking] = useState<string | null>(null);
    const [newBooking, setNewBooking] = useState<NewBookingPreset | null>(null);
    const [linkSheet, setLinkSheet] = useState<LinkPreset | null>(null);      // booking link for a website room
    const [unitSheet, setUnitSheet] = useState<string | null>(null);
    const [typeSheet, setTypeSheet] = useState<string | null>(null);

    // remembered property (read after mount so server + client render the same)
    useEffect(() => {
        const t = setTimeout(() => {
            let stored = '';
            try { stored = localStorage.getItem(STORE_KEY) || ''; } catch { /* ignore */ }
            setPropertyId(stored || 'all');
        }, 0);
        return () => clearTimeout(t);
    }, []);

    const load = useCallback(async (silent = false) => {
        if (propertyId === null) return;
        const url = `/api/ops/today?propertyId=${encodeURIComponent(propertyId)}&today=${isoToday()}`;
        // last known data first (instant), fresh data right after
        const cached = cacheGet<OpsToday>(url);
        if (cached) { setData(cached); setLoading(false); } else if (!silent) setLoading(true);
        setError(null);
        try {
            const json = await fetchCached<OpsToday>(url);
            syncClock(json.serverNow);
            setData(json);
            if (json.propertyId && json.propertyId !== propertyId) setPropertyId(json.propertyId);
            // warm the Find tab for tonight so it opens instantly
            const t = isoToday(), p = new URLSearchParams({ from: t, to: shiftIso(t, 1) });
            if (json.propertyId && json.propertyId !== 'all') p.set('propertyId', json.propertyId);
            fetchCached(`/api/ops/availability?${p}`).catch(() => {});
        } catch (e: any) {
            setError(e?.message || 'Could not load');
        } finally {
            setLoading(false);
        }
    }, [propertyId]);

    useEffect(() => { load(); }, [load]);
    // live: a booking, payment or check-out made by anyone shows up here within a second
    const loadSilent = useCallback(() => load(true), [load]);
    useLiveUpdates(loadSilent);
    // the bottom nav links to ?tab=find; follow it when the page re-renders
    useEffect(() => { setTab(initialTab); }, [initialTab]);

    // Keep the screen fresh: every minute while visible, and whenever the
    // phone comes back to the app.
    useEffect(() => {
        const tick = () => { if (document.visibilityState === 'visible') load(true); };
        document.addEventListener('visibilitychange', tick);
        return () => document.removeEventListener('visibilitychange', tick);
    }, [load]);

    const selectProperty = (id: string) => {
        setPropertyId(id);
        try { localStorage.setItem(STORE_KEY, id); } catch { /* ignore */ }
    };

    const today = data?.today || isoToday();
    const unitById = useMemo(() => new Map((data?.units || []).map(u => [u.id, u] as const)), [data]);
    const typeById = useMemo(() => new Map((data?.roomTypes || []).map(t => [t.id, t] as const)), [data]);
    const propertyById = useMemo(() => new Map((data?.properties || []).map(p => [p.id, p] as const)), [data]);
    const allMode = data?.propertyId === 'all';
    // "A1" on one property, "Kaura · A1" when showing every property
    const unitNameOf = useCallback((b: OpsBooking) => {
        const unit = unitLabel(unitById.get(b.room_id) || b.room);
        if (!allMode) return unit;
        const p = propertyById.get(b.property_id) || b.property;
        return p ? `${shortName(p.name)} · ${unit}` : unit;
    }, [unitById, propertyById, allMode]);

    const lists = useMemo(() => {
        const bs = data?.bookings || [];
        const expected = (b: OpsBooking) => ['confirmed', 'paid'].includes(b.status);
        const byIn = (a: OpsBooking, b: OpsBooking) => a.check_in.localeCompare(b.check_in);
        const byOut = (a: OpsBooking, b: OpsBooking) => a.check_out.localeCompare(b.check_out);
        return {
            // rooms held right now while someone pays: staff locks and website checkouts
            locks: bs.filter(b => b.status === 'pending' && !(b.viewing_with && b.viewing_with === data?.me)).sort((a, b) => (a.expires_at || '').localeCompare(b.expires_at || '')),
            // rooms a rep held for a guest who wants to see them first, handed to this caretaker
            viewings: bs.filter(b => b.status === 'pending' && !!b.viewing_with && b.viewing_with === data?.me).sort((a, b) => (a.expires_at || '').localeCompare(b.expires_at || '')),
            // due to arrive (today, or earlier and still not checked in)
            arrivals: bs.filter(b => expected(b) && b.check_in <= today && b.check_out > today).sort(byIn),
            // leaving today, or should already have left
            departures: bs.filter(b => b.status === 'checked_in' && b.check_out <= today).sort(byOut),
            inHouse: bs.filter(b => b.status === 'checked_in' && b.check_out > today).sort(byOut),
            // booked, never checked in, and the dates have passed
            missed: bs.filter(b => expected(b) && b.check_out <= today).sort(byIn),
            // tomorrow, so nobody gives those rooms away and leavers are asked about extending in time
            arrivingTomorrow: bs.filter(b => expected(b) && b.check_in === shiftIso(today, 1)).sort(byIn),
            leavingTomorrow: bs.filter(b => b.status === 'checked_in' && b.check_out === shiftIso(today, 1)).sort(byIn),
            upcoming: bs.filter(b => expected(b) && b.check_in > shiftIso(today, 1)).sort(byIn),
        };
    }, [data, today]);

    // What each unit is doing tonight.
    const unitStatus = useMemo(() => {
        const m = new Map<string, UnitState>();
        if (!data) return m;
        const bs = data.bookings;
        const bookingById = new Map(bs.map(b => [b.id, b] as const));
        const heldToday = data.held.filter(h => h.date === today);
        const blocksToday = data.blocks.filter(k => k.date === today);
        for (const u of data.units) {
            const staying = bs.find(b => b.room_id === u.id && b.status === 'checked_in');
            if (staying) { m.set(u.id, { kind: 'occupied', booking: staying }); continue; }
            const due = bs.find(b => b.room_id === u.id && ['pending', 'confirmed', 'paid'].includes(b.status) && b.check_in <= today && b.check_out > today);
            if (due) { m.set(u.id, { kind: 'arriving', booking: due }); continue; }
            // extra rooms of a duplex / whole-apartment booking
            const held = heldToday.find(h => h.room_id === u.id);
            const hb = held ? bookingById.get(held.booking_id) : undefined;
            // a guest who already checked out keeps the night's cell, but the unit is free again
            if (hb && hb.status !== 'completed') { m.set(u.id, { kind: hb.status === 'checked_in' ? 'occupied' : 'arriving', booking: hb }); continue; }
            const blk = blocksToday.find(k => k.room_id === u.id);
            if (blk) { m.set(u.id, { kind: blk.status === 'maintenance' ? 'maintenance' : 'cleaning' }); continue; }
            m.set(u.id, { kind: 'free' });
        }
        return m;
    }, [data, today]);
    const freeTonight = [...unitStatus.values()].filter(s => s.kind === 'free').length;
    const groups = useMemo(() => data ? groupAllUnits(data) : [], [data]);

    const quick = async (id: string, payload: Record<string, unknown>) => {
        setBusyId(id);
        try {
            const res = await fetch(`/api/ops/bookings/${id}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
            });
            const json = await res.json();
            if (!res.ok) { alert(json.error || 'Failed'); return; }
            await load(true);
        } catch {
            alert('Network error — check your connection and try again');
        } finally {
            setBusyId(null);
        }
    };
    // expectedStatus: a card that is out of date (changed on another phone) is refused, not applied
    const checkIn = (b: OpsBooking) => {
        if (b.check_in > today && !confirm(`${b.guest_name} is arriving early. The stay will start today and the extra night(s) are added to the bill. Continue?`)) return;
        quick(b.id, { status: 'checked_in', expectedStatus: b.status });
    };
    const checkOut = (b: OpsBooking) => {
        if (owes(b) && !confirm(`${b.guest_name} still owes ${naira(balanceOf(b))}. Check out anyway?`)) return;
        if (b.check_out > today && !confirm(`${b.guest_name} is leaving before ${fmtDay(b.check_out)}. The room goes back on sale from tonight. Continue?`)) return;
        quick(b.id, { status: 'completed', expectedStatus: b.status });
    };

    const property = data?.properties.find(p => p.id === data.propertyId) || null;

    if (error && !data) {
        return (
            <div className="max-w-2xl mx-auto py-16 text-center">
                <p className="text-gray-600 mb-4">{error}</p>
                <button type="button" onClick={() => load()} className="h-11 px-5 rounded-xl bg-green-500 text-white font-bold">Try again</button>
            </div>
        );
    }

    if (data && data.properties.length === 0) {
        return (
            <div className="max-w-2xl mx-auto py-16 text-center text-gray-500">
                <p className="font-semibold text-gray-800 mb-1">No properties assigned to you yet</p>
                <p className="text-sm">Ask the 9jaRooms team to link your account to a property.</p>
            </div>
        );
    }

    return (
        <div className="max-w-2xl mx-auto">
            {error && data && (
                <p className="mb-3 text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                    No connection: this is the last saved view and may be out of date. It updates by itself when the signal is back.
                </p>
            )}
            {/* header */}
            <div className="mb-4">
                <div className="flex items-center gap-2">
                    {data && data.properties.length > 1 ? (
                        <select
                            value={data.propertyId || ''}
                            onChange={e => selectProperty(e.target.value)}
                            className="flex-1 min-w-0 h-12 rounded-xl border border-gray-200 bg-white px-3 text-[16px] font-semibold text-gray-900 shadow-sm"
                        >
                            <option value="all">All properties</option>
                            {data.properties.map(p => (
                                <option key={p.id} value={p.id}>{p.name}{p.area ? ` — ${p.area}` : ''}</option>
                            ))}
                        </select>
                    ) : (
                        <h1 className="flex-1 min-w-0 text-[22px] font-semibold tracking-tight text-gray-900 truncate">
                            {allMode ? 'All properties' : (property?.name || (loading ? 'Loading…' : 'Today'))}
                        </h1>
                    )}
                    <button type="button" onClick={() => load(true)} aria-label="Refresh"
                        className="w-12 h-12 rounded-full border border-gray-200 bg-white flex items-center justify-center text-gray-500 hover:bg-gray-900 hover:text-white hover:border-gray-900 transition-all duration-150 shrink-0">
                        <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
                    </button>
                </div>
                <p className="text-[13px] text-gray-500 mt-1.5">
                    {fmtDay(today, { year: true })}{data && <> · <b className={freeTonight > 0 ? 'text-green-600' : 'text-red-600'}>{freeTonight} free</b> of {data.units.length} tonight</>}
                </p>

                <div className="mt-3 grid grid-cols-4 bg-gray-100 rounded-full p-1">
                    {TABS.map(t => (
                        <button key={t.key} type="button" onClick={() => setTab(t.key)}
                            className={`h-9 rounded-full text-sm font-medium transition-colors duration-150 ${tab === t.key ? 'bg-white text-green-700 shadow-sm' : 'text-gray-500 hover:text-gray-900'}`}>
                            {t.label}
                        </button>
                    ))}
                </div>
            </div>

            {loading && !data && <p className="text-center text-gray-400 py-16">Loading…</p>}

            {data && tab === 'today' && (
                <div className="space-y-6">
                    {/* double bookings come first: sort them before anyone arrives (audit 9 Dec) */}
                    {(data.clashes || []).length > 0 && (
                        <div className="rounded-2xl border-2 border-red-300 bg-red-50 p-4 space-y-3">
                            <p className="font-semibold text-[15px] text-red-800 flex items-center gap-2"><AlertTriangle size={18} /> Double booking: sort this out now</p>
                            {data.clashes!.map(c => (
                                <div key={c.key} className="space-y-2">
                                    <p className="text-[13.5px] text-red-900">{c.text}</p>
                                    <div className="flex flex-wrap gap-2">
                                        {c.bookingIds.map((id, i) => (
                                            <button key={id} type="button" onClick={() => setOpenBooking(id)}
                                                className="h-9 px-3 rounded-full bg-white border border-red-200 text-[12.5px] font-semibold text-red-800">Open booking {c.bookingIds.length > 1 ? i + 1 : ''}</button>
                                        ))}
                                    </div>
                                </div>
                            ))}
                            <p className="text-[12px] text-red-700">Who keeps the room: the guest already inside, otherwise whoever confirmed and paid first. Move the other guest to an identical room (Find), or upgrade or refund them. Call them before they travel.</p>
                        </div>
                    )}

                    {/* a guest at the door with no booking: put them in the app before handing over a key */}
                    <button type="button" onClick={() => setNewBooking({ mode: 'booking', date: today, nights: 1 })}
                        className="w-full h-14 rounded-2xl bg-gray-900 text-white text-[16px] font-semibold flex items-center justify-center gap-2 shadow-sm btn-press">
                        <DoorOpen size={20} /> Walk-in: guest is here now
                    </button>
                    {(data.websiteUnits || []).length > 0 && (
                        <button type="button" onClick={() => setLinkSheet({})}
                            className="!mt-3 w-full h-14 rounded-2xl bg-green-600 text-white text-[16px] font-semibold flex items-center justify-center gap-2 shadow-sm btn-press">
                            <Link2 size={20} /> Make a booking link
                        </button>
                    )}
                    <p className="!mt-2 text-[12px] text-gray-500 text-center">No key without a booking in the app. It stops the room being sold twice.</p>
                    <div className="grid grid-cols-4 gap-2">
                        {[
                            { label: 'Free tonight', value: freeTonight, accent: true, go: 'units' as Tab },
                            { label: 'Arriving', value: lists.arrivals.length },
                            { label: 'Leaving', value: lists.departures.length },
                            { label: 'In house', value: lists.inHouse.length },
                        ].map(t => (
                            <button key={t.label} type="button" onClick={() => t.go && setTab(t.go)}
                                className="bg-white rounded-2xl border border-gray-100 shadow-sm px-1 py-3 text-center btn-press">
                                <p className={`text-[22px] font-semibold tabular-nums leading-none ${t.accent ? (t.value > 0 ? 'text-green-600' : 'text-red-600') : 'text-gray-900'}`}>{t.value}</p>
                                <p className="text-[10px] font-semibold uppercase tracking-widest text-gray-400 mt-1.5">{t.label}</p>
                            </button>
                        ))}
                    </div>

                    {lists.viewings.length > 0 && (
                        <Section title="Viewings for you · show the room, then record the payment" count={lists.viewings.length} empty="">
                            {lists.viewings.map(b => (
                                <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)} onOpen={() => setOpenBooking(b.id)} />
                            ))}
                        </Section>
                    )}

                    {lists.locks.length > 0 && (
                        <Section title="Locked right now · waiting for payment" count={lists.locks.length} empty="">
                            {lists.locks.map(b => (
                                <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)} onOpen={() => setOpenBooking(b.id)} />
                            ))}
                        </Section>
                    )}

                    <Section title="Arriving today" count={lists.arrivals.length} empty="No arrivals today">
                        {lists.arrivals.map(b => (
                            <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)} busy={busyId === b.id}
                                onOpen={() => setOpenBooking(b.id)} onCheckIn={() => checkIn(b)} />
                        ))}
                    </Section>

                    <Section title="Leaving today" count={lists.departures.length} empty="No check-outs today">
                        {lists.departures.map(b => (
                            <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)} busy={busyId === b.id}
                                onOpen={() => setOpenBooking(b.id)} onCheckOut={() => checkOut(b)} />
                        ))}
                    </Section>

                    {lists.missed.length > 0 && (
                        <Section title="Never checked in" count={lists.missed.length} empty="">
                            {lists.missed.map(b => (
                                <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)} busy={busyId === b.id}
                                    onOpen={() => setOpenBooking(b.id)} />
                            ))}
                        </Section>
                    )}

                    <Section title="In house" count={lists.inHouse.length} empty="No guests staying tonight">
                        {lists.inHouse.map(b => (
                            <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)} busy={busyId === b.id}
                                onOpen={() => setOpenBooking(b.id)} />
                        ))}
                    </Section>

                    {data?.role !== 'caretaker' && data?.refundsDue === null && (
                        <p className="text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">The Refund due list could not load right now. It will try again on the next update.</p>
                    )}
                    {data?.role !== 'caretaker' && (data?.refundsDue || []).length > 0 && (
                        <Section title="Refund due · money to give back" count={data!.refundsDue!.length} empty="">
                            {data!.refundsDue!.map(b => (
                                <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)}
                                    onOpen={() => setOpenBooking(b.id)} />
                            ))}
                        </Section>
                    )}

                    {(data?.lapsed || []).length > 0 && (
                        <Section title="Lock ran out · money may still come" count={data!.lapsed!.length} empty="">
                            {data!.lapsed!.map(b => (
                                <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)}
                                    onOpen={() => setOpenBooking(b.id)} />
                            ))}
                        </Section>
                    )}

                    {lists.arrivingTomorrow.length > 0 && (
                        <Section title="Arriving tomorrow · keep these rooms" count={lists.arrivingTomorrow.length} empty="">
                            {lists.arrivingTomorrow.map(b => (
                                <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)}
                                    onOpen={() => setOpenBooking(b.id)} />
                            ))}
                        </Section>
                    )}

                    {lists.leavingTomorrow.length > 0 && (
                        <Section title="Leaving tomorrow · ask if they’ll extend" count={lists.leavingTomorrow.length} empty="">
                            {lists.leavingTomorrow.map(b => (
                                <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)}
                                    onOpen={() => setOpenBooking(b.id)} />
                            ))}
                        </Section>
                    )}

                    <Section
                        title="Coming up"
                        count={lists.upcoming.length}
                        empty="Nothing else booked for the next 30 days"
                        right={lists.upcoming.length > 8 && (
                            <button type="button" onClick={() => setTab('bookings')} className="text-[13px] font-bold text-green-600 flex items-center gap-0.5">
                                See all <ChevronRight size={14} />
                            </button>
                        )}
                    >
                        {lists.upcoming.slice(0, 8).map(b => (
                            <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)}
                                onOpen={() => setOpenBooking(b.id)} />
                        ))}
                    </Section>
                </div>
            )}

            {data && tab === 'find' && (
                <FindRoomPanel data={data} onHold={preset => setNewBooking(preset)} onLink={preset => setLinkSheet(preset)} />
            )}

            {data && tab === 'units' && (
                <div className="space-y-5">
                    {groups.length === 0 && <p className="text-center text-gray-400 py-10">No active units on this property.</p>}
                    {groups.map(g => {
                        const free = g.units.filter(u => unitStatus.get(u.id)?.kind === 'free').length;
                        return (
                            <div key={g.key}>
                                <div className="flex items-center justify-between gap-2 px-1 mb-2">
                                    <h2 className="text-[11px] font-semibold uppercase tracking-widest text-gray-500 min-w-0">
                                        {g.label}{g.price != null && <span className="font-semibold text-gray-400 normal-case tracking-normal"> · {naira(g.price)}/night</span>}
                                        {g.hidden && <span className="ml-1.5 inline-flex items-center gap-1 normal-case tracking-normal text-amber-700"><EyeOff size={11} /> not on website</span>}
                                        {g.typeId && g.photos === 0 && <span className="ml-1.5 inline-flex items-center gap-1 normal-case tracking-normal text-amber-700"><ImageOff size={11} /> no photos</span>}
                                    </h2>
                                    <span className="flex items-center gap-2 shrink-0">
                                        <span className={`text-[12px] font-bold ${free > 0 ? 'text-green-600' : 'text-red-600'}`}>{free} free</span>
                                        {g.typeId && (
                                            <button type="button" onClick={() => setTypeSheet(g.typeId!)} aria-label={`Edit ${g.label}`}
                                                className="h-8 px-3 rounded-full border border-gray-200 bg-white text-[12px] font-medium text-gray-700 flex items-center gap-1 hover:border-gray-900">
                                                <Pencil size={12} /> Photos & price
                                            </button>
                                        )}
                                    </span>
                                </div>
                                <div className="bg-white rounded-2xl border border-gray-100 shadow-sm divide-y divide-gray-100 overflow-hidden">
                                    {g.units.map(u => {
                                        const st = unitStatus.get(u.id) || { kind: 'free' as const };
                                        const price = unitPrice(u, data.roomTypes);
                                        return (
                                            <button key={u.id} type="button" onClick={() => setUnitSheet(u.id)}
                                                className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-gray-50">
                                                <span className="w-12 shrink-0 font-bold text-[15px] text-gray-900">{unitLabel(u)}
                                                    {data.websiteUnits?.includes(u.id) && <span className="block text-[10px] font-semibold text-green-700 leading-tight">website</span>}</span>
                                                <span className="flex-1 min-w-0">
                                                    {st.booking ? (
                                                        <>
                                                            <span className="block font-semibold text-[14px] text-gray-800 truncate">{st.booking.guest_name}</span>
                                                            <span className="block text-[12px] text-gray-500">
                                                                {st.kind === 'arriving' ? 'arrives' : 'leaves'} {relDayLower(st.kind === 'arriving' ? st.booking.check_in : st.booking.check_out, today)}
                                                                {owes(st.booking) && <span className="font-bold text-red-600"> · {naira(balanceOf(st.booking))} owing</span>}
                                                            </span>
                                                        </>
                                                    ) : (
                                                        <span className="block text-[13px] text-gray-400">
                                                            {g.price == null && typeById.get(u.room_type_id || '')?.name}
                                                            {g.price == null && price != null && ` · ${naira(price)}/night`}
                                                            {g.price != null && (st.kind === 'free' ? 'Ready for a guest' : '')}
                                                        </span>
                                                    )}
                                                </span>
                                                <KindPill kind={st.kind} />
                                                <ChevronRight size={16} className="text-gray-300 shrink-0" />
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {data && tab === 'bookings' && data.propertyId && (
                <BookingSearch propertyId={data.propertyId} today={today} unitNameOf={unitNameOf} onOpen={id => setOpenBooking(id)} />
            )}

            {/* new booking */}
            {data && data.units.length > 0 && (
                <button
                    type="button"
                    onClick={() => setNewBooking({})}
                    className={`fixed right-4 z-30 h-14 pl-4 pr-5 rounded-full bg-gradient-to-r from-green-500 to-green-600 hover:from-green-600 hover:to-green-700 text-white font-semibold text-[15px] shadow-lg shadow-green-500/30 flex items-center gap-2 transition-all ${bottomBar ? 'bottom-[calc(4.75rem+env(safe-area-inset-bottom))] lg:bottom-8' : 'bottom-[calc(1.25rem+env(safe-area-inset-bottom))] sm:bottom-8'}`}
                >
                    <Plus size={20} strokeWidth={2.5} /> New booking
                </button>
            )}

            {openBooking && data && (
                <BookingSheet bookingId={openBooking} role={data.role} today={today}
                    onClose={() => setOpenBooking(null)} onChanged={() => load(true)} />
            )}
            {newBooking && data && (
                <NewBookingSheet data={data} preset={newBooking}
                    onClose={() => setNewBooking(null)} onCreated={() => { setNewBooking(null); load(true); }} onRefresh={() => load(true)}
                    onLink={p => { setNewBooking(null); setLinkSheet(p); }} />
            )}
            {linkSheet && <BookingLinkSheet preset={linkSheet} onClose={() => setLinkSheet(null)} />}
            {typeSheet && data && typeById.get(typeSheet) && (
                <RoomTypeSheet
                    type={typeById.get(typeSheet)!}
                    unitCount={data.units.filter(u => u.room_type_id === typeSheet).length}
                    propertyName={propertyById.get(typeById.get(typeSheet)!.property_id || '')?.name}
                    onClose={() => setTypeSheet(null)}
                    onSaved={() => { setTypeSheet(null); load(true); }}
                />
            )}
            {unitSheet && data && unitById.get(unitSheet) && (
                <UnitSheet
                    unit={unitById.get(unitSheet)!}
                    typeName={[
                        allMode ? propertyById.get(unitById.get(unitSheet)!.property_id || '')?.name : null,
                        typeById.get(unitById.get(unitSheet)!.room_type_id || '')?.name,
                    ].filter(Boolean).join(' · ') || null}
                    state={unitStatus.get(unitSheet) || { kind: 'free' }}
                    today={today}
                    blocks={data.blocks}
                    onClose={() => setUnitSheet(null)}
                    onOpenBooking={id => { setUnitSheet(null); setOpenBooking(id); }}
                    website={!!data.websiteUnits?.includes(unitSheet)} isAdmin={data.role === 'admin'}
                    onLink={() => { const id = unitSheet; setUnitSheet(null); setLinkSheet({ unitId: id }); }}
                    onNewBooking={() => { const id = unitSheet; setUnitSheet(null); setNewBooking({ unitId: id, mode: 'booking' }); }}
                    onBlock={status => { const id = unitSheet; setUnitSheet(null); setNewBooking({ unitId: id, mode: 'block', blockStatus: status }); }}
                    onChanged={() => load(true)}
                />
            )}
        </div>
    );
}

// "Single Room in Kaura" -> "Kaura", "Studio in Garki" -> "Studio Garki"
function shortName(name: string) {
    const m = name.match(/^(.*?)\s+in\s+(.+)$/i);
    if (!m) return name;
    return /^single room$/i.test(m[1]) ? m[2] : `${m[1]} ${m[2]}`;
}

function Section({ title, count, empty, right, children }: {
    title: string; count: number; empty: string; right?: ReactNode; children: ReactNode;
}) {
    // long lists stay short: 3 cards, then "Show all"
    const [all, setAll] = useState(false);
    const items = Children.toArray(children);
    const shown = all ? items : items.slice(0, 3);
    return (
        <section>
            <div className="flex items-center justify-between px-1 mb-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-widest text-gray-500">
                    {title}<span className="ml-1.5 text-gray-400">{count}</span>
                </h2>
                {right}
            </div>
            {count === 0
                ? <p className="text-[13px] text-gray-400 bg-white/60 border border-dashed border-gray-200 rounded-2xl px-4 py-4 text-center">{empty}</p>
                : <div className="space-y-2.5">
                    {shown}
                    {items.length > 3 && (
                        <button type="button" onClick={() => setAll(!all)} className="w-full py-2.5 text-[13px] font-semibold text-gray-600 bg-white border border-gray-200 rounded-2xl">
                            {all ? 'Show fewer' : `Show all ${items.length}`}
                        </button>
                    )}
                </div>}
        </section>
    );
}

const SCOPES = [
    { value: 'upcoming', label: 'Upcoming' },
    { value: 'inhouse', label: 'In house' },
    { value: 'past', label: 'Past' },
    { value: 'all', label: 'All' },
];

// Search every booking on the property. Typing a name searches everything;
// otherwise the chips narrow to upcoming / in house / past.
function BookingSearch({ propertyId, today, unitNameOf, onOpen }: {
    propertyId: string; today: string; unitNameOf: (b: OpsBooking) => string; onOpen: (id: string) => void;
}) {
    const [q, setQ] = useState('');
    const [scope, setScope] = useState('upcoming');
    const [rows, setRows] = useState<OpsBooking[]>([]);
    const [loading, setLoading] = useState(true);

    const load = useCallback(async () => {
        setLoading(true);
        const p = new URLSearchParams({ limit: '100' });
        if (propertyId !== 'all') p.set('propertyId', propertyId);
        if (q.trim()) {
            p.set('q', q.trim());
        } else if (scope === 'upcoming') {
            p.set('from', today); p.set('sort', 'check_in'); p.set('activeOnly', '1');
        } else if (scope === 'inhouse') {
            p.set('status', 'checked_in'); p.set('sort', 'check_out');
        } else if (scope === 'past') {
            p.set('outTo', shiftIso(today, -1));
        }
        const url = `/api/ops/bookings?${p}`;
        const cached = cacheGet<{ bookings: OpsBooking[] }>(url);
        if (cached) { setRows(cached.bookings || []); setLoading(false); }
        try {
            setRows((await fetchCached<{ bookings: OpsBooking[] }>(url)).bookings || []);
        } catch { /* keep what we have */ } finally {
            setLoading(false);
        }
    }, [propertyId, q, scope, today]);

    useEffect(() => {
        const t = setTimeout(load, q ? 300 : 0);
        return () => clearTimeout(t);
    }, [load, q]);
    useLiveUpdates(load);   // a booking made on another phone appears here by itself

    return (
        <div className="space-y-3">
            <div className="relative">
                <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                    placeholder="Search guest name or phone…"
                    value={q}
                    onChange={e => setQ(e.target.value)}
                    className="w-full h-12 pl-10 pr-3 rounded-full border border-gray-200 bg-white text-[16px] outline-none shadow-sm focus:border-green-500"
                />
            </div>
            {!q.trim() && (
                <div className="flex gap-2 overflow-x-auto pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {SCOPES.map(s => (
                        <button key={s.value} type="button" onClick={() => setScope(s.value)}
                            className={`shrink-0 px-3.5 h-9 rounded-full text-xs font-medium border transition-colors ${scope === s.value ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-900'}`}>
                            {s.label}
                        </button>
                    ))}
                </div>
            )}
            <div className="space-y-2.5">
                {rows.map(b => (
                    <BookingCard key={b.id} b={b} today={today} unit={unitNameOf(b)} onOpen={() => onOpen(b.id)} />
                ))}
                {!loading && rows.length === 0 && <p className="text-center text-gray-400 py-10">No bookings found.</p>}
                {loading && rows.length === 0 && <p className="text-center text-gray-400 py-10">Loading…</p>}
            </div>
        </div>
    );
}
