import Link from 'next/link';
import Image from 'next/image';
import { MapPin, ShieldCheck } from 'lucide-react';
import type { RoomGroup } from '@/lib/groups';

// One card per room group ("Studio in Garki · ₦35,000"). Used on the homepage and /rooms.
export default function GroupCard({ group }: { group: RoomGroup }) {
    const img = group.images[0];
    return (
        <Link href={`/rooms/${group.slug}`} className="group block btn-press">
            <div className="relative aspect-[4/5] overflow-hidden rounded-2xl bg-gray-100">
                {img ? (
                    <Image src={img} alt={group.title} fill sizes="(max-width: 640px) 80vw, (max-width: 1024px) 45vw, 25vw"
                        className="object-cover transition-transform duration-700 group-hover:scale-[1.04]" />
                ) : null}
                {!group.live && (
                    <span className="absolute left-2.5 top-2.5 rounded-lg bg-amber-400 px-2.5 py-1 text-[12px] font-extrabold uppercase tracking-wide text-black shadow-md ring-2 ring-white/80">
                        Preview · not live
                    </span>
                )}
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-3.5 sm:p-4 pt-20 text-white">
                    <p className="text-[12px] font-medium text-white/85 inline-flex items-center gap-1"><MapPin size={12} /> {group.area}, Abuja</p>
                    <p className="mt-0.5 text-[19px] font-bold leading-tight tracking-tight">{group.title}</p>
                    <p className="mt-1 text-[15px]"><span className="font-bold">₦{group.price.toLocaleString()}</span><span className="text-white/80"> / night</span></p>
                    <p className="mt-2 inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[#9BE870] px-2 py-1 text-[11px] font-bold leading-none text-[#0c1a0e]">
                        <ShieldCheck size={13} strokeWidth={2.5} /> Move-or-refund promise
                    </p>
                </div>
            </div>
        </Link>
    );
}
