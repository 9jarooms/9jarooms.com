'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { format, addDays } from 'date-fns';
import { Check, MapPin, Phone, MessageCircle, ShieldCheck, Layers, Clock } from 'lucide-react';
import PropertyGallery from '@/components/PropertyGallery';
import BookingCalendar from '@/components/BookingCalendar';
import GroupCard from '@/components/GroupCard';
import type { RoomGroup } from '@/lib/groups';

const fmtTime = (t: string | null) => {
    if (!t) return null;
    if (/[ap]\.?m/i.test(t)) return t.replace(/:00\s*/, '').replace(/\s+/g, '').toLowerCase(); // "2:00 PM" -> "2pm"
    const [h, m] = t.split(':').map(Number);
    if (Number.isNaN(h)) return t;
    return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
};

const waLink = (n: string, text: string) => `https://wa.me/${n.replace(/[^0-9]/g, '').replace(/^0/, '234')}?text=${encodeURIComponent(text)}`;

export default function GroupClient({ group, others, fullNights, contactPhone, contactWhatsapp }: {
    group: RoomGroup;
    others: RoomGroup[];
    fullNights: Record<string, string[]>;
    contactPhone: string;
    contactWhatsapp: string;
}) {
    const [checkIn, setCheckIn] = useState<Date | null>(null);
    const [checkOut, setCheckOut] = useState<Date | null>(null);

    // A night is shown as taken only when EVERY room of the group (in every building) is taken.
    const calendar = useMemo(() => {
        const sets = group.members.map(m => new Set(fullNights[m.roomTypeId] || []));
        const all = [...new Set(Object.values(fullNights).flat())];
        return all.filter(d => sets.every(s => s.has(d)))
            .map(d => ({ id: `g:${d}`, room_id: group.slug, date: d, status: 'booked' as const, booking_id: null }));
    }, [group, fullNights]);

    const nights = checkIn && checkOut ? Math.round((checkOut.getTime() - checkIn.getTime()) / 86400000) : 0;
    const stay = useMemo(() => {
        if (!checkIn || nights <= 0) return [] as string[];
        return Array.from({ length: nights }, (_, i) => format(addDays(checkIn, i), 'yyyy-MM-dd'));
    }, [checkIn, nights]);

    // The building + room type that has a free room for EVERY night (live listings first).
    const pick = useMemo(() => {
        if (!stay.length) return null;
        const ordered = [...group.members].sort((a, b) => Number(b.live) - Number(a.live));
        return ordered.find(m => !stay.some(d => (fullNights[m.roomTypeId] || []).includes(d))) || null;
    }, [stay, group, fullNights]);

    const total = nights * group.price;
    const bookHref = pick && checkIn && checkOut
        ? `/property/${pick.propertyId}?type=${pick.roomTypeId}&in=${format(checkIn, 'yyyy-MM-dd')}&out=${format(checkOut, 'yyyy-MM-dd')}`
        : null;
    const ci = fmtTime(group.members[0]?.checkIn ?? null);
    const co = fmtTime(group.members[0]?.checkOut ?? null);
    const waText = `Hi 9jaRooms, I'd like to book: ${group.title} (₦${group.price.toLocaleString()}/night)${checkIn && checkOut ? `, ${format(checkIn, 'd MMM')} to ${format(checkOut, 'd MMM')}` : ''}.`;

    return (
        <main className="page-enter min-h-[100dvh] bg-[#fafaf8] pt-[68px] pb-32 lg:pb-16">
            <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-10">
                <nav className="text-[13px] text-gray-500 py-3"><Link href="/rooms" className="hover:text-gray-900">Rooms</Link> <span className="mx-1.5">›</span> <span className="text-gray-900">{group.title}</span></nav>

                {!group.live && (
                    <div className="mb-4 flex items-start gap-3 rounded-xl border-2 border-amber-400 bg-amber-100 px-4 py-3.5 text-amber-950">
                        <span className="shrink-0 rounded-md bg-amber-400 px-2 py-0.5 text-[12px] font-extrabold uppercase tracking-wide text-black">Preview</span>
                        <p className="text-[14.5px] font-semibold leading-snug">Not on the website yet. The team switches this group on once its rooms, photos and address are set.</p>
                    </div>
                )}

                <PropertyGallery images={group.images} />

                <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_380px]">
                    <div>
                        <p className="text-[13px] font-medium text-gray-500 inline-flex items-center gap-1.5"><MapPin size={14} /> {group.area}, Abuja</p>
                        <h1 className="mt-1 text-[28px] sm:text-[34px] font-bold tracking-tight text-gray-900 leading-tight">{group.title}</h1>
                        <p className="mt-2 text-[17px] text-gray-900"><b>₦{group.price.toLocaleString()}</b> <span className="text-gray-500">/ night</span></p>
                        {group.summary && <p className="mt-4 text-[15.5px] leading-relaxed text-gray-700">{group.summary}</p>}

                        {/* Arrival promise: the guest's main worry, answered first */}
                        <div className="mt-5 overflow-hidden rounded-2xl border-2 border-[#9BE870] bg-[#0c1a0e] text-white">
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

                        {/* One room type */}
                        <div className="mt-6 rounded-2xl border border-gray-200 bg-white p-5">
                            <div className="flex items-start gap-3">
                                <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-green-50 text-green-700"><Layers size={18} /></span>
                                <div>
                                    <p className="font-semibold text-gray-900">One room type, same finish</p>
                                    <p className="mt-1 text-[14.5px] leading-relaxed text-gray-600">
                                        You are booking a room type, not one particular room. Every room in this group has the same furniture, the same finish and the same price.
                                        The room you get may be laid out slightly differently from the photos.
                                    </p>
                                </div>
                            </div>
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

                        <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-[14px] text-gray-600">
                            {ci && <span className="inline-flex items-center gap-1.5"><Clock size={15} /> Check-in from {ci}</span>}
                            {co && <span className="inline-flex items-center gap-1.5"><Clock size={15} /> Check-out by {co}</span>}
                            <span className="inline-flex items-center gap-1.5"><MapPin size={15} /> Exact address sent as soon as you book</span>
                        </div>
                    </div>

                    {/* Booking */}
                    <aside className="lg:sticky lg:top-[84px] h-fit rounded-2xl border border-gray-200 bg-white p-5 shadow-sm" id="book">
                        <p className="text-[17px] font-semibold text-gray-900">Choose your dates</p>
                        <p className="mt-0.5 text-[13px] text-gray-500">Book online and get your confirmation straight away.</p>
                        <div className="mt-4">
                            <BookingCalendar availability={calendar} selectedCheckIn={checkIn} selectedCheckOut={checkOut}
                                onDateSelect={(a, b) => { setCheckIn(a); setCheckOut(b); }} />
                        </div>

                        {nights > 0 && (
                            <div className="mt-4 rounded-xl bg-gray-50 p-4 text-[14.5px]">
                                <div className="flex justify-between text-gray-700"><span>₦{group.price.toLocaleString()} × {nights} night{nights === 1 ? '' : 's'}</span><span>₦{total.toLocaleString()}</span></div>
                                {!pick && <p className="mt-2 text-[13.5px] text-red-600">Sorry, every room of this type is taken on at least one of those nights. Try other dates.</p>}
                            </div>
                        )}

                        {bookHref && pick?.live ? (
                            <Link href={bookHref} className="mt-4 flex h-12 w-full items-center justify-center rounded-xl bg-green-700 text-[15.5px] font-semibold text-white hover:bg-green-800">
                                Book now · ₦{total.toLocaleString()}
                            </Link>
                        ) : (
                            <button type="button" disabled className="mt-4 h-12 w-full rounded-xl bg-gray-200 text-[15px] font-semibold text-gray-500">
                                {nights > 0 && pick && !pick.live ? 'Preview: booking opens when this group is live' : 'Pick your dates to book'}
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
