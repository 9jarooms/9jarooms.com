'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { addDays, format } from 'date-fns';
import { Check, MapPin, Phone, MessageCircle, ShieldCheck, Layers, Clock } from 'lucide-react';
import PropertyGallery from '@/components/PropertyGallery';
import BookingCalendar from '@/components/BookingCalendar';
import GroupCard from '@/components/GroupCard';
import type { RoomGroup } from '@/lib/groups';
import { CALENDAR_DAYS, applyDiscount, nearDeal } from '@/lib/booking/limits';
import AreaMapLazy from '@/components/AreaMapLazy';
import { areaInfo, distanceLine } from '@/lib/areas';

const day = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// Dates from a search (/rooms/<group>?in=&out=): picked as the page opens; the quote checks them
// with the full rules (past, too long, too far ahead) and says so.
function DatesFromSearch({ onDates }: { onDates: (a: Date, b: Date) => void }) {
    const q = useSearchParams();
    const ci = q.get('in') || '', co = q.get('out') || '';
    useEffect(() => {
        if (ISO.test(ci) && ISO.test(co) && co > ci) onDates(day(ci), day(co));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ci, co]);
    return null;
}

const fmtTime = (t: string | null) => {
    if (!t) return null;
    if (/[ap]\.?m/i.test(t)) return t.replace(/:00\s*/, '').replace(/\s+/g, '').toLowerCase(); // "2:00 PM" -> "2pm"
    const [h, m] = t.split(':').map(Number);
    if (Number.isNaN(h)) return t;
    return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
};

const waLink = (n: string, text: string) => `https://wa.me/${n.replace(/[^0-9]/g, '').replace(/^0/, '234')}?text=${encodeURIComponent(text)}`;

type Quote = { available: boolean; propertyId?: string; roomTypeId?: string; total?: number; live?: boolean; message?: string };

export default function GroupClient({ group, others, fullNights, roomNights, contactPhone, contactWhatsapp, online }: {
    group: RoomGroup;
    others: RoomGroup[];
    fullNights: Record<string, string[]>;
    roomNights?: string[][];
    contactPhone: string;
    contactWhatsapp: string;
    online: boolean;      // guests can pay on the website (the admin switch)
}) {
    const [checkIn, setCheckIn] = useState<Date | null>(null);
    const [checkOut, setCheckOut] = useState<Date | null>(null);
    const where = areaInfo(group.area);

    // A night is shown as taken only when EVERY room of the group (in every building) is taken.
    const calendar = useMemo(() => {
        const sets = group.members.map(m => new Set(fullNights[m.roomTypeId] || []));
        const all = [...new Set(Object.values(fullNights).flat())];
        return all.filter(d => sets.every(s => s.has(d)))
            .map(d => ({ id: `g:${d}`, room_id: group.slug, date: d, status: 'booked' as const, booking_id: null }));
    }, [group, fullNights]);

    const nights = checkIn && checkOut ? Math.round((checkOut.getTime() - checkIn.getTime()) / 86400000) : 0;

    // The server picks the building + room type with ONE room free for EVERY night, and prices it
    // exactly as the payment will (audit 9 Dec, B1-08 / B3-06). The calendar alone cannot tell: a night
    // shows free while any room is free, but a stay needs the same room every night.
    const stayKey = checkIn && checkOut && nights > 0 ? `${format(checkIn, 'yyyy-MM-dd')}|${format(checkOut, 'yyyy-MM-dd')}` : '';
    const [quote, setQuote] = useState<Quote | null>(null);
    const [quoteFor, setQuoteFor] = useState('');
    useEffect(() => {
        if (!stayKey) return;   // nothing shown without dates; a later quote replaces the old one
        const [ci, co] = stayKey.split('|');
        let gone = false;
        fetch(`/api/quote?group=${encodeURIComponent(group.slug)}&in=${ci}&out=${co}`)
            .then(r => r.json().catch(() => null))
            .then((q: Quote | null) => { if (!gone) { setQuote(q && typeof q.available === 'boolean' ? q : { available: false, message: 'Could not check these dates. Please try again.' }); setQuoteFor(stayKey); } })
            .catch(() => { if (!gone) { setQuote({ available: false, message: 'Could not check these dates. Please try again.' }); setQuoteFor(stayKey); } });
        return () => { gone = true; };
    }, [stayKey, group.slug]);
    const checking = !!stayKey && quoteFor !== stayKey;
    const pick = !checking && quote?.available && quote.propertyId && quote.roomTypeId
        ? { propertyId: quote.propertyId, roomTypeId: quote.roomTypeId, live: !!quote.live } : null;

    const total = pick && typeof quote?.total === 'number' ? quote.total : applyDiscount(nights * group.price, nights, group.deals);
    // "push someone when they see they are close" (owner, 22 Dec 2026): the long-stay price a few nights away
    const deal = nearDeal(group.price, nights, group.deals);
    // the push is only shown when the longer stay can really be had: inside the calendar, and one room
    // free for every night of it
    const canTake = (n: number) => {
        if (!checkIn || addDays(checkIn, n) > addDays(new Date(), CALENDAR_DAYS)) return false;
        if (!roomNights?.length) return true;
        const want = Array.from({ length: n }, (_, i) => format(addDays(checkIn, i), 'yyyy-MM-dd'));
        return roomNights.some(taken => want.every(d => !taken.includes(d)));
    };
    const monthly = (group.deals || [])[0];
    const bookHref = pick && checkIn && checkOut
        ? `/property/${pick.propertyId}?type=${pick.roomTypeId}&in=${format(checkIn, 'yyyy-MM-dd')}&out=${format(checkOut, 'yyyy-MM-dd')}`
        : null;
    const ci = fmtTime(group.members[0]?.checkIn ?? null);
    const co = fmtTime(group.members[0]?.checkOut ?? null);
    const waText = `Hi 9jaRooms, I'd like to book: ${group.title} (₦${group.price.toLocaleString()}/night)${checkIn && checkOut ? `, ${format(checkIn, 'd MMM')} to ${format(checkOut, 'd MMM')}` : ''}.`;

    return (
        <main className="page-enter min-h-[100dvh] bg-[#fafaf8] pt-[68px] pb-32 lg:pb-16">
            <Suspense fallback={null}><DatesFromSearch onDates={(a, b) => { setCheckIn(a); setCheckOut(b); }} /></Suspense>
            <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-10">
                <nav className="text-[13px] text-gray-500 py-3"><Link href="/rooms" className="hover:text-gray-900">Rooms</Link> <span className="mx-1.5">›</span> <span className="text-gray-900">{group.title}</span></nav>

                {!group.live && (
                    <div className="mb-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900">
                        <span className="shrink-0 text-[13px] font-bold">Preview.</span>
                        <p className="text-[13.5px] leading-snug">Not on the website yet. The team switches this group on once its rooms, photos and address are set.</p>
                    </div>
                )}

                <PropertyGallery images={group.images} />

                <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_380px]">
                    <div>
                        <p className="text-[13px] font-medium text-gray-500 inline-flex items-center gap-1.5"><MapPin size={14} /> {group.area}, Abuja</p>
                        <h1 className="mt-1 text-[28px] sm:text-[34px] font-bold tracking-tight text-gray-900 leading-tight">{group.title}</h1>
                        <p className="mt-2 text-[17px] text-gray-900"><b>₦{group.price.toLocaleString()}</b> <span className="text-gray-500">/ night</span></p>
                        {group.summary && <p className="mt-4 text-[15.5px] leading-relaxed text-gray-700">{group.summary}</p>}

                        {/* SAME ROOM TYPE: every room in the group is the same; only small things differ */}
                        <div className="mt-6 rounded-2xl border-2 border-green-600 bg-white p-5 shadow-sm">
                            <div className="flex items-center gap-3">
                                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-green-600 text-white"><Layers size={22} strokeWidth={2.3} /></span>
                                <div>
                                    <p className="text-[12px] font-bold uppercase tracking-[0.14em] text-green-700">One room type</p>
                                    <p className="text-[20px] sm:text-[22px] font-bold leading-tight text-gray-900">Every room in this group is the same.</p>
                                </div>
                            </div>

                            {group.images.length >= 3 && (
                                <div className="mt-4 grid grid-cols-3 gap-2">
                                    {group.images.slice(0, 3).map((src, i) => (
                                        <div key={src} className="relative aspect-[3/4] overflow-hidden rounded-xl bg-gray-100">
                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                            <img src={src} alt={`${group.name}, room ${i + 1}`} className="h-full w-full object-cover" loading="lazy" />
                                            <span className="absolute bottom-1.5 left-1.5 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-bold text-white">Room {i + 1}</span>
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="mt-4 grid gap-3 sm:grid-cols-2">
                                <div className="rounded-xl bg-green-50 p-4">
                                    <p className="text-[14.5px] font-bold text-green-900">Always the same</p>
                                    <ul className="mt-2 space-y-1.5 text-[14.5px] text-gray-800">
                                        {['The furniture and the bed', 'The finish and the colours', 'Everything included', 'The price'].map(x => (
                                            <li key={x} className="flex items-center gap-2"><Check size={16} strokeWidth={3} className="shrink-0 text-green-600" /> {x}</li>
                                        ))}
                                    </ul>
                                </div>
                                <div className="rounded-xl bg-amber-50 p-4">
                                    <p className="text-[14.5px] font-bold text-amber-900">May differ slightly</p>
                                    <ul className="mt-2 space-y-1.5 text-[14.5px] text-gray-800">
                                        {['The layout (where the bed or door is)', 'The floor or the view'].map(x => (
                                            <li key={x} className="flex items-center gap-2"><span className="grid h-4 w-4 shrink-0 place-items-center text-[15px] font-bold leading-none text-amber-600">≈</span> {x}</li>
                                        ))}
                                    </ul>
                                </div>
                            </div>

                            <p className="mt-4 text-[14.5px] leading-relaxed text-gray-700">
                                You book the room type, and we give you a free room of that type. The photos show rooms from this group, so yours will look like them.
                            </p>
                        </div>

                        {/* Arrival promise: the guest's main worry, answered first */}
                        <div className="mt-6 overflow-hidden rounded-2xl border-2 border-[#9BE870] bg-[#0c1a0e] text-white">
                            <div className="flex items-center gap-3 px-5 pt-5">
                                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#9BE870] text-[#0c1a0e]"><ShieldCheck size={24} strokeWidth={2.4} /></span>
                                <div>
                                    <p className="text-[12px] font-bold uppercase tracking-[0.14em] text-[#9BE870]">Our promise to you</p>
                                    <p className="text-[19px] sm:text-[21px] font-bold leading-tight">Not happy with your room? We&rsquo;ll move you or refund you.</p>
                                </div>
                            </div>
                            <ol className="mt-4 grid gap-px bg-white/10 sm:grid-cols-3">
                                {[
                                    ['1', 'Check the room', 'Look around when you arrive, before you settle in.'],
                                    ['2', 'Not happy? Tell us', 'Let us know within 1 hour of arriving.'],
                                    ['3', 'We sort it', 'We move you to another room, or refund you in full.'],
                                ].map(([n, h, t]) => (
                                    <li key={n} className="bg-[#0c1a0e] px-5 py-4">
                                        <p className="flex items-center gap-2 text-[15px] font-bold"><span className="grid h-6 w-6 place-items-center rounded-full bg-white/15 text-[12.5px]">{n}</span>{h}</p>
                                        <p className="mt-1 text-[14px] leading-snug text-white/80">{t}</p>
                                    </li>
                                ))}
                            </ol>
                        </div>

                        {group.includes.length > 0 && (
                            <div className="mt-6">
                                <h2 className="text-[17px] font-semibold text-gray-900">What every room has</h2>
                                <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    {group.includes.map(x => (
                                        <li key={x} className="flex items-center gap-2.5 text-[15px] text-gray-700"><Check size={16} className="text-green-600 shrink-0" /> {x}</li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {where && (
                            <div className="mt-7">
                                <h2 className="text-[17px] font-semibold text-gray-900">Where it is</h2>
                                <p className="mt-1 text-[14.5px] text-gray-600">
                                    {group.area}, Abuja: {[distanceLine(where), distanceLine(where, 'wuse2')].filter(Boolean).join(', ')} by car.
                                </p>
                                <div className="mt-3">
                                    <AreaMapLazy areas={[{ key: group.area, name: where.name, at: where.at, radius: where.radius, label: group.area }]} selected={group.area} height={260} />
                                </div>
                                <p className="mt-2 text-[12px] text-gray-400">The circle shows the neighbourhood. We send the exact address as soon as you book.</p>
                            </div>
                        )}

                        <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-[14px] text-gray-600">
                            {ci && <span className="inline-flex items-center gap-1.5"><Clock size={15} /> Check-in from {ci}</span>}
                            {co && <span className="inline-flex items-center gap-1.5"><Clock size={15} /> Check-out by {co}</span>}
                            <span className="inline-flex items-center gap-1.5"><MapPin size={15} /> Exact address sent as soon as you book</span>
                        </div>
                    </div>

                    {/* Booking */}
                    <aside className="lg:sticky lg:top-[84px] h-fit rounded-2xl border border-gray-200 bg-white p-5 shadow-sm" id="book">
                        <p className="text-[17px] font-semibold text-gray-900">Choose your dates</p>
                        <p className="mt-0.5 text-[13px] text-gray-500">{online ? 'Book online and get your confirmation straight away.' : 'Pick your dates, then book with our team in minutes.'}</p>
                        <div className="mt-4">
                            <BookingCalendar fromTomorrow availability={calendar} rooms={roomNights} selectedCheckIn={checkIn} selectedCheckOut={checkOut} maxDaysAhead={CALENDAR_DAYS}
                                onDateSelect={(a, b) => { setCheckIn(a); setCheckOut(b); }} />
                        </div>
                        {/* no same-day bookings online (owner, 22 Dec 2026): today goes to WhatsApp */}
                        <p className="mt-3 rounded-xl bg-gray-50 px-3 py-2.5 text-[13px] leading-snug text-gray-600">
                            Online booking starts from tomorrow. Need a room today? <a href={waLink(contactWhatsapp, `Hi 9jaRooms, I need a room for today. Is the ${group.title} free, or another room?`)} target="_blank" rel="noopener noreferrer" className="font-semibold text-green-700 underline">Message us on WhatsApp</a>
                        </p>

                        {nights > 0 && (
                            <div className="mt-4 rounded-xl bg-gray-50 p-4 text-[14.5px]">
                                {checking ? <p className="text-gray-500">Checking these dates…</p> : pick ? (
                                    <>
                                        <div className="flex justify-between text-gray-700"><span>{nights} night{nights === 1 ? '' : 's'}</span><span>₦{total.toLocaleString()}</span></div>
                                        {total !== nights * group.price && <p className="mt-1 text-[12.5px] text-gray-500">Exact price for your dates (special prices and long-stay discounts included).</p>}
                                    </>
                                ) : (
                                    <p className="text-[13.5px] text-red-600">{quote?.message || 'Sorry, no room of this type is free for all of those nights.'}</p>
                                )}
                            </div>
                        )}

                        {deal && checkIn && !checking && pick && canTake(deal.nights) && (
                            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-[13.5px] leading-snug text-amber-950">
                                <p><b>{deal.now > deal.total ? `Stay ${deal.nights} nights and pay less.` : deal.now === deal.total ? `Stay ${deal.nights} nights for the same price.` : `${deal.more} more night${deal.more === 1 ? '' : 's'} gets you our ${deal.nights}-night price.`}</b>{' '}
                                    {deal.nights} nights is ₦{deal.total.toLocaleString()} (₦{deal.perNight.toLocaleString()} a night). Your {nights} nights cost ₦{deal.now.toLocaleString()}.</p>
                                <button type="button" onClick={() => setCheckOut(addDays(checkIn, deal.nights))} className="mt-1.5 font-semibold text-green-800 underline">Change to {deal.nights} nights</button>
                            </div>
                        )}
                        {monthly && nights < monthly.min_nights && !(deal && canTake(deal.nights)) && (
                            <p className="mt-3 text-[13px] text-gray-500">Staying longer? {monthly.min_nights} nights for <b className="text-gray-800">₦{applyDiscount(group.price * monthly.min_nights, monthly.min_nights, group.deals).toLocaleString()}</b>.</p>
                        )}

                        {bookHref && pick?.live ? (
                            <Link href={bookHref} className="mt-4 flex h-12 w-full items-center justify-center rounded-xl bg-green-700 text-[15.5px] font-semibold text-white hover:bg-green-800">
                                Book now · ₦{total.toLocaleString()}
                            </Link>
                        ) : (
                            <button type="button" disabled className="mt-4 h-12 w-full rounded-xl bg-gray-200 text-[15px] font-semibold text-gray-500">
                                {checking ? 'Checking these dates…' : nights > 0 && pick && !pick.live ? 'Preview: booking opens when this group is live' : nights > 0 ? 'Not free for these dates' : 'Pick your dates to book'}
                            </button>
                        )}

                        <p className="mt-3 flex items-start gap-2 rounded-xl bg-green-50 px-3 py-2.5 text-[13.5px] font-semibold leading-snug text-green-900">
                            <ShieldCheck size={18} className="mt-px shrink-0 text-green-700" />
                            <span>Protected by our promise: not happy within 1 hour of arriving, we move you or refund you in full.</span>
                        </p>

                        <div className="mt-3 grid grid-cols-2 gap-2">
                            <a href={`tel:${contactPhone}`} className="flex h-11 items-center justify-center gap-2 rounded-xl border border-gray-200 text-[14px] font-medium text-gray-800"><Phone size={16} /> Call us</a>
                            <a href={waLink(contactWhatsapp, waText)} target="_blank" rel="noopener noreferrer" className="flex h-11 items-center justify-center gap-2 rounded-xl border border-gray-200 text-[14px] font-medium text-gray-800"><MessageCircle size={16} /> WhatsApp</a>
                        </div>
                    </aside>
                </div>

                {others.length > 0 && (
                    <section className="mt-14">
                        <h2 className="text-[19px] font-bold tracking-tight text-gray-900">Other rooms</h2>
                        <div className="mt-4 grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-4">
                            {others.map(g => <GroupCard key={g.slug} group={g} />)}
                        </div>
                    </section>
                )}
            </div>

            {/* phone: price + book always in reach */}
            <div className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white/95 px-4 py-3 backdrop-blur lg:hidden">
                <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
                    <div>
                        <p className="text-[16px] font-bold text-gray-900">₦{group.price.toLocaleString()} <span className="text-[13px] font-normal text-gray-500">/ night</span></p>
                        <p className="text-[12px] text-gray-500">{nights > 0 ? `${nights} night${nights === 1 ? '' : 's'} · ₦${total.toLocaleString()}` : 'Not happy? Moved or refunded'}</p>
                    </div>
                    {bookHref && pick?.live
                        ? <Link href={bookHref} className="rounded-xl bg-green-700 px-6 py-3 text-[15px] font-semibold text-white">Book now</Link>
                        : <a href="#book" className="rounded-xl bg-green-700 px-6 py-3 text-[15px] font-semibold text-white">Choose dates</a>}
                </div>
            </div>
        </main>
    );
}
