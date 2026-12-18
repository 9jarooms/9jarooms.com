import Link from 'next/link';
import Image from 'next/image';
import { MapPin, ShieldCheck } from 'lucide-react';
import type { RoomGroup } from '@/lib/groups';
import type { StayResult } from '@/lib/search';

// "Sat 19 – Mon 21 Dec", or "Wed 30 Dec – Fri 1 Jan" across two months
export function dateRange(a: string, b: string) {
    const d = (s: string) => new Date(`${s}T12:00:00Z`);
    const day = (s: string) => d(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
    const month = (s: string) => d(s).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
    return month(a) === month(b) ? `${day(a)} – ${day(b)} ${month(b)}` : `${day(a)} ${month(a)} – ${day(b)} ${month(b)}`;
}

// One card per room group ("Studio in Garki · ₦35,000"). Used on the homepage and /rooms.
// With a date search, `stay` says whether a room is free for those dates and what the stay costs,
// and the card opens the group page with the dates already picked. A room that is full for those dates
// but free close to them (`next`) says when, and opens with those dates instead (owner, 18 Dec 2026).
export default function GroupCard({ group, stay, dates, next }: { group: RoomGroup; stay?: StayResult; dates?: { in: string; out: string; nights: number }; next?: { checkIn: string; checkOut: string } | null }) {
    const img = group.images[0];
    const full = !!stay && !stay.available;
    const moved = full && next ? next : null;
    const href = moved ? `/rooms/${group.slug}?in=${moved.checkIn}&out=${moved.checkOut}` : dates ? `/rooms/${group.slug}?in=${dates.in}&out=${dates.out}` : `/rooms/${group.slug}`;
    return (
        <Link href={href} className={`group block btn-press ${full && !moved ? 'opacity-60 grayscale-[60%]' : ''}`}>
            <div className="relative aspect-[4/5] overflow-hidden rounded-2xl bg-gray-100">
                {img ? (
                    <Image src={img} alt={group.title} fill sizes="(max-width: 640px) 80vw, (max-width: 1024px) 45vw, 25vw"
                        className="object-cover transition-transform duration-700 group-hover:scale-[1.04]" />
                ) : null}
                {moved ? (
                    <span className="absolute inset-x-2.5 top-2.5 rounded-xl bg-white/95 px-2.5 py-1.5 text-[11px] leading-tight text-gray-600 shadow-sm">
                        Full for your dates.<br /><b className="text-[12px] text-green-800">Free {dateRange(moved.checkIn, moved.checkOut)}</b>
                    </span>
                ) : stay && (
                    <span className={`absolute right-2.5 top-2.5 rounded-full px-2.5 py-1 text-[11px] font-bold leading-none ${stay.available ? 'bg-white text-green-800' : 'bg-black/70 text-white'}`}>
                        {stay.available ? (stay.freeRooms <= 3 ? `${stay.freeRooms} left` : 'Free') : stay.reason === 'min_stay' ? 'Longer stay needed' : stay.reason === 'no_address' ? 'Ask our team' : 'Full for your dates'}
                    </span>
                )}
                {!group.live && (
                    <span className="absolute left-2.5 top-2.5 rounded-full bg-black/65 px-2 py-0.5 text-[10.5px] font-semibold text-white">Preview</span>
                )}
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-3.5 sm:p-4 pt-20 text-white">
                    <p className="text-[12px] font-medium text-white/85 inline-flex items-center gap-1"><MapPin size={12} /> {group.area}, Abuja</p>
                    <p className="mt-0.5 text-[19px] font-bold leading-tight tracking-tight">{group.title}</p>
                    {stay?.available && stay.total != null && dates ? (
                        <p className="mt-1 text-[15px]"><span className="font-bold">₦{stay.total.toLocaleString()}</span><span className="text-white/80"> for {dates.nights} night{dates.nights === 1 ? '' : 's'}</span></p>
                    ) : (
                        <p className="mt-1 text-[15px]"><span className="font-bold">₦{group.price.toLocaleString()}</span><span className="text-white/80"> / night</span></p>
                    )}
                    <p className="mt-2 inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#9BE870] px-2 py-1 text-[11px] font-bold leading-none text-[#0c1a0e]">
                        <ShieldCheck size={13} strokeWidth={2.5} /> Move-or-refund promise
                    </p>
                </div>
            </div>
        </Link>
    );
}
