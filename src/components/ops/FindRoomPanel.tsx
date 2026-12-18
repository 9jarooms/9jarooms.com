'use client';

import { useCallback, useEffect, useState } from 'react';
import { Search, Share2, Lock, Link2, MapPin } from 'lucide-react';
import { StayPicker, naira, fmtDay, shiftIso, isoToday, cacheGet, fetchCached, openWhatsApp, type OpsToday } from './shared';
import type { NewBookingPreset } from './NewBookingSheet';
import type { LinkPreset } from './BookingLinkSheet';

interface FreeUnit { id: string; label: string; perNight: number | null; total: number | null }
interface FreeGroup {
    key: string; propertyId: string; propertyName: string; area: string | null;
    label: string; perNight: number | null; total: number | null;
    units: FreeUnit[]; unitCount: number; link: string; hidden?: boolean;
}

// The caretaker's answer to "do you have a room from X to Y?": type the
// dates, see what is free, share the options to the guest's WhatsApp, or
// hold a unit while the guest pays. Nothing is promised in chat; the app
// is where the room gets claimed.
export default function FindRoomPanel({ data, onHold, onLink }: {
    data: OpsToday;
    onHold: (preset: NewBookingPreset) => void;
    onLink: (preset: LinkPreset) => void;      // website rooms: a booking link, credited to whoever makes it
}) {
    const [checkIn, setCheckIn] = useState(data.today || isoToday());
    const [nights, setNights] = useState(1);
    const [groups, setGroups] = useState<FreeGroup[] | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const checkOut = shiftIso(checkIn, Math.max(nights, 1));

    const search = useCallback(async () => {
        setError(null);
        const p = new URLSearchParams({ from: checkIn, to: checkOut });
        if (data.propertyId && data.propertyId !== 'all') p.set('propertyId', data.propertyId);
        const url = `/api/ops/availability?${p}`;
        const cached = cacheGet<{ groups: FreeGroup[] }>(url);
        if (cached) setGroups(cached.groups || []); else setLoading(true);
        try {
            const json = await fetchCached<{ groups: FreeGroup[] }>(url);
            setGroups(json.groups || []);
        } catch (e: any) {
            setError(e?.message || 'Could not check availability');
        } finally {
            setLoading(false);
        }
    }, [checkIn, checkOut, data.propertyId]);

    // search as soon as the dates change (small debounce for the stepper),
    // and again whenever the screen behind reloads (a hold was just placed)
    useEffect(() => {
        const t = setTimeout(search, 120);
        return () => clearTimeout(t);
    }, [search, data]);

    const stayLabel = `${fmtDay(checkIn)} to ${fmtDay(checkOut)} (${nights} night${nights === 1 ? '' : 's'})`;

    // The list of options, without links: a link is made for the room the guest picks, so it is checked
    // at that moment and the booking is credited to the person who sent it.
    const messageForAll = (list: FreeGroup[]) =>
        `9jaRooms: available ${stayLabel}\n\n` +
        list.map(g => `${g.label}${g.area ? `, ${g.area}` : ''}${g.total != null ? `: ${naira(g.perNight)}/night, ${naira(g.total)} total` : ''}`).join('\n') +
        `\n\nTell me which one you like and I will book it for you.`;

    // straight into WhatsApp (pick the guest's chat there)
    const share = (text: string) => openWhatsApp(text);
    const free = (groups || []).filter(g => g.units.length > 0);
    const web = new Set(data.websiteUnits || []);
    const full = (groups || []).filter(g => g.units.length === 0);

    return (
        <div className="space-y-4">
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 space-y-3">
                <StayPicker checkIn={checkIn} nights={nights} onCheckIn={setCheckIn} onNights={setNights} minDate={data.today} />
                {loading && !groups && <p className="text-[13px] text-gray-400">Checking…</p>}
            </div>

            {free.length > 1 && (
                <div className="rounded-2xl bg-white border border-gray-100 p-5 text-gray-900 shadow-sm flex flex-col sm:flex-row sm:items-center gap-4">
                    <div className="flex-1 min-w-0">
                        <p className="text-[10px] font-semibold uppercase tracking-widest text-gray-400">Send to the guest</p>
                        <p className="font-semibold text-lg leading-snug mt-1">{free.length} options for {stayLabel}</p>
                        <p className="text-gray-500 text-sm mt-1">One message with every option and its price. When they choose, lock the room or make their booking link.</p>
                    </div>
                    <button type="button" onClick={() => share(messageForAll(free))}
                        className="shrink-0 flex items-center justify-center gap-2 px-4 py-3 bg-green-600 text-white hover:bg-green-700 rounded-xl text-sm font-semibold transition-all shadow-sm">
                        <Share2 size={16} /> Send the list on WhatsApp
                    </button>
                </div>
            )}

            {error && <p className="text-[13px] text-red-600 bg-red-50 rounded-xl px-3 py-2">{error}</p>}

            {groups && free.length === 0 && !loading && (
                <p className="text-sm text-gray-500 bg-white border border-dashed border-gray-200 rounded-2xl px-4 py-6 text-center">
                    Nothing is free for {stayLabel}. Try other dates.
                </p>
            )}

            {free.map(g => {
                const webUnit = g.units.find(u => web.has(u.id)), staffUnit = g.units.find(u => !web.has(u.id));
                return (
                <div key={g.key} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <span className="inline-block bg-green-50 text-green-700 text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full">
                                {g.units.length} of {g.unitCount} free
                            </span>
                            {webUnit && <span className="ml-1.5 inline-block bg-sky-50 text-sky-700 text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full">{staffUnit ? 'Some website only' : 'Website only'}</span>}
                            <h3 className="mt-2 text-base font-semibold text-gray-900 leading-snug truncate">{g.label}</h3>
                            <p className="text-xs text-gray-400 mt-0.5 flex items-center gap-1 truncate">
                                <MapPin size={11} /> {g.propertyName}{g.area ? `, ${g.area}` : ''}
                            </p>
                        </div>
                        <div className="text-right shrink-0">
                            {g.total != null ? (
                                <>
                                    <p className="text-sm font-semibold text-gray-900 tabular-nums">{naira(g.perNight)}<span className="font-normal text-gray-400 text-xs ml-1">/ night</span></p>
                                    <p className="text-xs text-gray-500 tabular-nums mt-0.5">{naira(g.total)} for {nights} night{nights === 1 ? '' : 's'}</p>
                                </>
                            ) : (
                                <p className="text-xs text-gray-400">Agree a price</p>
                            )}
                        </div>
                    </div>
                    <p className="mt-3 text-xs text-gray-400 truncate">Free units: {g.units.map(u => u.label + (staffUnit && web.has(u.id) ? ' (website)' : '')).join(', ')}</p>

                    <div className={`mt-4 grid gap-2 ${webUnit && staffUnit ? 'grid-cols-2' : 'grid-cols-1'}`}>
                        {webUnit && (
                            <button type="button" onClick={() => onLink({ unitId: webUnit.id, date: checkIn, nights })}
                                className="h-11 rounded-xl bg-green-600 hover:bg-green-700 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors shadow-sm btn-press">
                                <Link2 size={16} /> Booking link
                            </button>
                        )}
                        {staffUnit && (
                            <button type="button" onClick={() => onHold({ unitId: staffUnit.id, date: checkIn, nights, mode: 'hold' })}
                                className="h-11 rounded-xl bg-green-500 hover:bg-green-600 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors shadow-sm btn-press">
                                <Lock size={16} /> Lock room
                            </button>
                        )}
                    </div>
                </div>
                );
            })}

            {full.length > 0 && (
                <div className="text-xs text-gray-400 px-1">
                    Fully booked: {full.map(g => `${g.propertyName} ${g.label}`).join(' · ')}
                </div>
            )}
            {!groups && !error && <p className="text-center text-gray-400 py-6 flex items-center justify-center gap-2"><Search size={15} /> Checking…</p>}
        </div>
    );
}
