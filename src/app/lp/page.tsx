import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { Oswald, Roboto } from 'next/font/google';
import { createAdminClient } from '@/lib/supabase/admin';
import { loadGroups } from '@/lib/groups';
import { readAllIn } from '@/lib/supabase/read-all';
import { isBlockedSlot } from '@/lib/booking/room-types';
import { lagosToday, overstayRooms } from '@/lib/booking/hold';
import { CALENDAR_DAYS, addDays } from '@/lib/booking/limits';
import { onlineBookingOpen } from '@/lib/booking/quote';
import LpVideo from './LpVideo';
import LpBooking, { type LpRoom } from './LpBooking';

// DEMO (18 Dec 2026): one long sales page for the studios, built from the "lp" skill's approved
// template (Urban Kinetics /v2): callout bar, promise headline, video, proof, pain, old vs new,
// 3 steps, what you get with the price, booking, boxed promise, who it is for, photos, FAQ, two options.
// Unlike the template, guests book ON the page (owner, 18 Dec): the rooms on the website, their real
// prices and free dates come from the same data as /rooms; WhatsApp is the second way in.
// Not linked from the site, not indexed. Every claim is one the business already makes; the
// "Demo note" boxes mark proof still to add.

const display = Oswald({ subsets: ['latin'], weight: ['500', '700'], variable: '--font-display' });
const body = Roboto({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-lp' });

export const revalidate = 60;
export const metadata: Metadata = {
    title: 'Your own studio in Abuja from ₦35,000 a night',
    description: 'Private studios in Abuja with their own kitchenette and bathroom. Mainly ₦35,000 to ₦40,000 a night. Pick your dates and book online.',
    robots: { index: false, follow: false },
};

const G = '#008737';          // 9jaRooms green
const G_DARK = '#005C25';

const D = 'lp-d font-bold uppercase';
const WRAP = 'mx-auto w-full max-w-[720px] px-5 lg:max-w-[1120px] lg:px-10';
const H2 = `${D} text-[2rem] leading-[1.05] tracking-tight text-[#111] sm:text-[2.6rem] lg:text-[3rem]`;
const P = 'mt-5 text-[1.12rem] leading-[1.7] text-[#2b2b2b]';
const MARK = 'bg-[linear-gradient(transparent_55%,#FFE45C_55%)] px-0.5';

const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;
const waLink = (number: string, text: string) =>
    `https://wa.me/${number.replace(/[^0-9]/g, '').replace(/^0/, '234')}?text=${encodeURIComponent(text)}`;
const isStudio = (name: string) => /studio/i.test(name);

function Cta({ label, wa, left = false }: { label: string; wa: string; left?: boolean }) {
    return (
        <div className={`mt-9 text-center ${left ? 'lg:text-left' : ''}`}>
            <a href="#book"
                className="inline-flex w-full max-w-[560px] items-center justify-center rounded-lg px-4 py-5 text-white transition hover:translate-y-[2px]"
                style={{ background: G, boxShadow: `0 6px 0 ${G_DARK}` }}>
                <span className={`${D} text-[1.12rem] tracking-wide sm:text-[1.5rem]`}>{label}</span>
            </a>
            <p className="mt-3 text-[0.92rem] text-[#666]">Pick your dates and book in two minutes. <a href={wa} target="_blank" rel="noopener noreferrer" className="font-bold underline">Or ask us on WhatsApp.</a></p>
        </div>
    );
}

function Ticks({ items, cross = false }: { items: string[]; cross?: boolean }) {
    return (
        <ul className="mt-5 space-y-3">
            {items.map(t => (
                <li key={t} className="flex gap-3 text-[1.1rem] leading-[1.5] text-[#222]">
                    <span className="mt-[3px] flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[0.8rem] font-bold text-white" style={{ background: cross ? '#999' : G }}>{cross ? '✕' : '✓'}</span>
                    <span>{t}</span>
                </li>
            ))}
        </ul>
    );
}

function DemoNote({ children }: { children: React.ReactNode }) {
    return <p className="mx-auto mt-6 max-w-[720px] rounded-lg border-2 border-dashed border-[#c9c9c9] bg-[#fafafa] px-4 py-3 text-[0.92rem] leading-[1.5] text-[#666]"><b className="text-[#111]">Demo note:</b> {children}</p>;
}

const Photo = ({ n, alt, ratio = 'aspect-[4/5]' }: { n: string; alt: string; ratio?: string }) => (
    <div className={`relative ${ratio} w-full overflow-hidden rounded-lg bg-[#eee]`}>
        <Image src={`/lp/studio-${n}.jpg`} alt={alt} fill sizes="(max-width: 720px) 50vw, 360px" className="object-cover" />
    </div>
);

const STUDIO_INCLUDES = [
    'Double bed with fresh linen',
    'Your own kitchenette: hob, sink and extractor',
    'Your own bathroom with a water heater',
    'Air conditioning',
    'TV and a desk to work at',
    'Wardrobe',
    'Solar power',
    'A caretaker you can call or WhatsApp',
];

export default async function StudioLandingPage() {
    const db = createAdminClient();
    let whatsapp = '09067779344';
    let online = false;
    let rooms: LpRoom[] = [];
    const today = lagosToday();
    try {
        const { data } = await db.from('site_settings').select('key, value').in('key', ['contact_whatsapp', 'contact_phone']);
        const s = Object.fromEntries((data || []).map((r: { key: string; value: unknown }) => [r.key, typeof r.value === 'string' ? r.value : '']));
        whatsapp = s.contact_whatsapp || s.contact_phone || whatsapp;
        online = await onlineBookingOpen(db);
        // the rooms guests can book here = the room groups that are on the website, studios first
        const live = (await loadGroups()).filter(g => g.live).sort((a, b) => Number(isStudio(b.name)) - Number(isStudio(a.name)) || a.price - b.price);
        // the nights each website room is taken (next CALENDAR_DAYS, read page by page): the page greys
        // out nights when nothing at all is free and suggests the nearest free dates for a room
        const until = addDays(today, CALENDAR_DAYS);
        type Slot = { room_id: string; date: string; status: string; booking?: { expires_at: string | null; status?: string | null } | null };
        const slots = await readAllIn(live.flatMap(g => g.members.flatMap(m => m.unitIds)), 150, (part, from, to) => db
            .from('availability')
            .select('room_id, date, status, booking:bookings(expires_at, status)')
            .in('room_id', part).gte('date', today).lt('date', until)
            .order('date').order('room_id').range(from, to)) as unknown as Slot[];
        const now = new Date();
        const takenBy = new Map<string, string[]>();
        for (const x of slots) if (isBlockedSlot(x, now)) takenBy.set(x.room_id, [...(takenBy.get(x.room_id) || []), x.date]);
        // a guest still in a room past their check-out keeps it tonight (the search says the same)
        for (const id of await overstayRooms(db)) takenBy.set(id, [...(takenBy.get(id) || []), today]);
        rooms = live.map(g => {
            const studio = isStudio(g.name);
            // a room that is not a studio is a single room; say so even when the team named it after its balcony
            const single = !studio && !/single/i.test(g.name);
            const fallback = studio ? '/lp/studio-0612.jpg' : '/lp/studio-0598.jpg';
            return {
                slug: g.slug, price: g.price,
                units: g.members.flatMap(m => m.unitIds.map(u => takenBy.get(u) || [])),
                title: single ? `Single room in ${g.area}` : g.title,
                // a listing's first picture is often its designed cover (area name and price written on it), which crops badly on a card
                image: g.images[1] || g.images[0] || fallback,
                photos: g.images.length ? g.images.slice(0, 16) : [fallback],
                kind: studio ? 'Private studio. Your own kitchenette and bathroom.' : `${single ? `${g.name}. ` : ''}Your own room. The kitchen and sitting area are shared.`,
                includes: g.includes?.length ? g.includes : studio ? STUDIO_INCLUDES : [],
            };
        });
    } catch (e) { console.error('[lp]', e instanceof Error ? e.message : e); }

    // "mainly ₦35,000 to ₦40,000": taken from the studios that are on the website right now
    const studioPrices = rooms.filter(r => /studio/i.test(r.title)).map(r => r.price);
    const from = studioPrices.length ? Math.min(...studioPrices) : 35000;
    const to = studioPrices.length ? Math.max(...studioPrices) : 40000;
    const FROM = naira(from);
    const RANGE = to > from ? `${naira(from)} to ${naira(to)}` : naira(from);
    const hasShared = rooms.some(r => !/studio/i.test(r.title));
    const wa = waLink(whatsapp, 'Hi 9jaRooms, I have a question about your studios in Abuja.');
    const cta = `Yes, I want a studio from ${FROM} a night`;

    const COMPARE: [string, string][] = [
        ['₦50,000 or more a night', `${RANGE} a night`],
        ['You pay for space you never use', 'A private studio, sized for your stay'],
        ['Eat out for every meal', 'Your own kitchenette in every studio'],
        ['Photos you cannot trust', 'Real photos of the real room'],
        ['Unhappy? You are stuck with it', 'Unhappy? Tell us within 1 hour of arriving'],
        ['Nobody to call when you land', 'Your caretaker’s number the moment you pay'],
    ];

    const STEPS: [string, string][] = online ? [
        ['Pick your dates', 'Right here on this page. You see every room that is free, with the price for your exact dates.'],
        ['Pay online', 'Card or bank transfer, through Paystack. The room is yours the moment you pay.'],
        ['You arrive', 'You get the address and your caretaker’s number straight away. Check-in is from 2:00 PM.'],
    ] : [
        ['Pick your dates', 'Right here on this page. You see every room that is free, with the price for your exact dates.'],
        ['We confirm and you pay', 'We send your payment link on WhatsApp. The room is yours once you pay.'],
        ['You arrive', 'You get the address and your caretaker’s number straight away. Check-in is from 2:00 PM.'],
    ];

    const FAQ: [string, string][] = [
        ['Are all your rooms studios?', 'No. The studios on this page are fully private: your own kitchenette and your own bathroom. We also have single rooms, which cost less and share a kitchen and sitting area. Each room on this page says which one it is.'],
        ['Is every studio the same price?', `Studios are mainly ${RANGE} a night, depending on the area. You see the exact price for your dates before you pay.`],
        ['Where exactly is it?', 'Each room shows its area in Abuja. You get the full address, and your caretaker’s phone number, the moment you pay.'],
        ['What if I do not like the room?', 'Check the room when you arrive. If you are not happy, tell us within 1 hour. We move you to another room of the same kind if one is free. If you would rather leave, we refund you. The terms are just below.'],
        ['What time can I check in and out?', 'Check-in is from 2:00 PM. Check-out is by 11:00 AM. Need to arrive early or leave late? Ask your caretaker first. It depends on the next guest and may cost extra.'],
        ['Can I cook?', 'Yes. Every studio has its own kitchenette with a hob, a sink and an extractor.'],
        ['Is there a pool, a gym or room service?', 'No. This is a clean, private studio at a fair price. If you want hotel extras, a hotel is the better choice.'],
        ['Can I have a party or bring a crowd?', 'No. No parties or loud music, quiet hours are after 10 PM, and only the guests on the booking stay overnight.'],
        online
            ? ['How do I pay?', 'Pick your dates on this page, choose a room that is free, enter your name and WhatsApp number, and pay by card or bank transfer through Paystack. Paystack’s fee is shown before you pay.']
            : ['How do I pay?', 'Pick your dates on this page, choose a room that is free and send it to us on WhatsApp. We send you a payment link. The room is yours once you pay.'],
        ['Does picking dates hold the room for me?', 'No. A room is held only when it is paid for. If two people want the same dates, the first to pay gets it.'],
        ['Can I stay for a few weeks or a month?', 'Yes. You can book up to 14 nights here. For longer, message us on WhatsApp and we will give you the price for a long stay.'],
        ['I would rather talk to someone first.', 'No problem. Tap any WhatsApp link on this page and ask us anything before you book.'],
    ];

    return (
        <div className={`${display.variable} ${body.variable} min-h-screen scroll-smooth bg-[#f6f4ef] pb-24 font-[family-name:var(--font-lp)] text-[#111] sm:pb-0`}>
            {/* the site's own heading font is set on h1-h3, so the template's display font needs the last word */}
            <style>{`.lp-d{font-family:var(--font-display),'Arial Narrow',sans-serif !important;letter-spacing:.005em} html{scroll-behavior:smooth}`}</style>
            <div className="bg-[#111] py-1.5 text-center text-[0.72rem] uppercase tracking-[0.14em] text-white/70">
                Demo version. The live site is still at <Link href="/" className="underline">9jarooms home</Link>
            </div>
            <div className="px-4 py-3 text-center text-[0.95rem] font-bold text-white sm:text-[1.05rem]" style={{ background: G }}>
                ATTENTION: For people coming to Abuja for a few days, who are tired of overpaying for a place to sleep.
            </div>

            {/* promise + video: one column on a phone, words left and video right on a computer */}
            <section className="pb-14 pt-8 sm:pt-12 lg:pb-20 lg:pt-16">
                <div className={`${WRAP} lg:grid lg:grid-cols-[1.2fr_0.8fr] lg:items-center lg:gap-x-14`}>
                    <div className="text-center lg:col-start-1 lg:row-start-1 lg:text-left">
                        <Image src="/logo-transparent.png" alt="9jaRooms" width={160} height={48} className="mx-auto h-10 w-auto lg:mx-0" priority />
                        <p className="mt-7 text-[0.95rem] font-semibold uppercase tracking-[0.12em] text-[#666]">9jaRooms · Private studios in Abuja</p>
                        <h1 className={`${D} mt-3 text-[2.6rem] leading-[1.02] tracking-tight text-[#111] sm:text-[3.7rem] lg:text-[4.4rem]`}>
                            Your own studio in Abuja from <span className={MARK}>{FROM} a night</span>
                        </h1>
                        <p className="mt-5 text-[1.2rem] leading-[1.55] text-[#333] sm:text-[1.3rem]">Without hotel prices. Without guessing what the room looks like. Without waiting on anyone to book.</p>
                        <p className="mt-3 text-[1.02rem] leading-[1.55] text-[#555]">Every studio has its own kitchenette and its own bathroom. Mainly {RANGE} a night.</p>
                    </div>
                    <div className="mt-8 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0">
                        <LpVideo src="/lp/studio-kidnap.mp4" poster="/lp/studio-kidnap-poster.jpg" accent={G} />
                        <p className="mt-2 text-center text-[0.9rem] text-[#666]">Watch this 37 second video first. Tap for sound.</p>
                    </div>
                    <div className="lg:col-start-1 lg:row-start-2">
                        <Cta label={cta} wa={wa} left />
                        <div className="mx-auto mt-10 grid max-w-[560px] grid-cols-3 gap-3 text-center lg:mx-0">
                            {[['80+', 'rooms in Abuja'], ['4.8★', 'guest rating'], ['2022', 'hosting in Abuja since']].map(([v, l]) => (
                                <div key={l} className="rounded-lg border border-[#e2dfd7] bg-white px-2 py-4">
                                    <div className={`${D} text-[1.9rem]`} style={{ color: G }}>{v}</div>
                                    <div className="text-[0.8rem] leading-tight text-[#555]">{l}</div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </section>

            {/* proof: the real room */}
            <section className="border-y border-[#e5e5e5] bg-white py-14 lg:py-20">
                <div className={WRAP}>
                    <div className="lg:grid lg:grid-cols-2 lg:items-center lg:gap-14">
                        <div>
                            <h2 className={H2}>This is the room <span style={{ color: G }}>you get</span></h2>
                            <p className="mt-3 text-[1.1rem] text-[#555]">Real photos. Taken on a phone. The same studios you will stay in.</p>
                            <p className={`${D} mt-10 hidden text-[1.6rem] leading-tight text-[#111] lg:block lg:text-[2rem]`}>Bed, kitchenette, bathroom. All yours.</p>
                            <p className="mt-2 hidden text-[1rem] text-[#555] lg:block">In a studio, nothing is shared with another guest.</p>
                        </div>
                        <div className="mt-7 grid grid-cols-2 gap-3 lg:mt-0">
                            <Photo n="0612" alt="Studio with double bed, wardrobe and kitchenette" />
                            <Photo n="0603" alt="Kitchenette with hob and sink, bedroom behind" />
                        </div>
                    </div>
                    <p className={`${D} mt-14 text-[1.6rem] leading-tight text-[#111] sm:text-[2rem] lg:hidden`}>Bed, kitchenette, bathroom. All yours.</p>
                    <p className="mt-2 text-[1rem] text-[#555] lg:hidden">In a studio, nothing is shared with another guest.</p>
                    <div className="mt-6 grid grid-cols-3 gap-3 lg:mt-8 lg:grid-cols-6">
                        {[['0598', 'Double bed'], ['0609', 'Kitchenette'], ['0605', 'Bathroom'], ['0608', 'TV and desk'], ['0633', 'Bed and wardrobe'], ['0602', 'Shower and water heater']].map(([n, alt]) => (
                            <Photo key={n} n={n} alt={alt} ratio="aspect-square" />
                        ))}
                    </div>
                    <p className={`${D} mt-14 text-[1.6rem] leading-tight text-[#111] sm:text-[2rem] lg:text-center`}>Messages from guests</p>
                    <DemoNote>real WhatsApp screenshots from guests go here, three side by side. None are made up, so this spot is empty until they are added.</DemoNote>
                    <Cta label={cta} wa={wa} />
                </div>
            </section>

            {/* pain + not your fault: side by side on a computer */}
            <section className="py-16 lg:py-20">
                <div className={WRAP}>
                    <div className="lg:grid lg:grid-cols-2 lg:gap-16">
                        <div>
                            <h2 className={H2}>If you are fed up with...</h2>
                            <Ticks items={[
                                'Paying ₦50,000 or more a night just to sleep in Abuja',
                                'Paying for a whole flat when you only need one good room',
                                'Photos that look nothing like the room you walk into',
                                'Eating out three times a day because there is nowhere to cook',
                                'Landing in Abuja with nobody to call for the key',
                            ]} />
                        </div>
                        <div>
                            <h2 className={`${H2} mt-16 lg:mt-0`}>First, it is <span className={MARK}>not your fault</span></h2>
                            <p className={P}>You are not bad at finding a place. Most places in Abuja are not built for a short stay on a budget. Three things work against you.</p>
                            <div className="mt-7 space-y-6">
                                {[
                                    ['Hotels charge for the lobby.', 'You pay for the restaurant, the hall and the front desk. You only wanted a clean room.'],
                                    ['Most short-lets are whole flats.', 'Two bedrooms and a living room, when you are one person for three nights.'],
                                    ['Nobody promises you anything.', 'If the room is not what you saw in the photos, that is your problem. Not theirs.'],
                                ].map(([t, d], i) => (
                                    <div key={t} className="flex gap-4">
                                        <span className={`${D} text-[2rem] leading-none`} style={{ color: G }}>{i + 1}</span>
                                        <div><p className="text-[1.15rem] font-bold text-[#111]">{t}</p><p className="mt-1 text-[1.05rem] leading-[1.6] text-[#444]">{d}</p></div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                    <Cta label={cta} wa={wa} />
                </div>
            </section>

            {/* old way vs new way */}
            <section className="bg-[#111] py-16 text-white lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${D} text-center text-[2rem] leading-[1.05] sm:text-[2.6rem] lg:text-[3rem]`}>A hotel or Airbnb vs <span className="text-[#FFE45C]">a 9jaRooms studio</span></h2>
                    <div className="mx-auto mt-8 max-w-[860px] overflow-hidden rounded-xl border border-white/15 text-[1.02rem] lg:text-[1.1rem]">
                        <div className={`${D} grid grid-cols-2 text-[0.95rem] tracking-wide`}>
                            <div className="bg-white/5 px-4 py-3 text-white/60 lg:px-6">Hotel or Airbnb</div>
                            <div className="px-4 py-3 lg:px-6" style={{ background: G }}>9jaRooms studio</div>
                        </div>
                        {COMPARE.map(([a, b]) => (
                            <div key={a} className="grid grid-cols-2 border-t border-white/10">
                                <div className="flex gap-2 bg-white/5 px-4 py-3.5 text-white/65 lg:px-6"><span className="text-[#ff6b6b]">✕</span><span>{a}</span></div>
                                <div className="flex gap-2 px-4 py-3.5 lg:px-6"><span className="text-[#5ee07a]">✓</span><span>{b}</span></div>
                            </div>
                        ))}
                    </div>
                </div>
            </section>

            {/* 3 steps: a row of three on a computer */}
            <section className="py-16 lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${H2} text-center`}>How it works</h2>
                    <p className="mt-3 text-center text-[1.1rem] text-[#555]">Three steps. That is all.</p>
                    <div className="mx-auto mt-9 max-w-[560px] space-y-7 lg:grid lg:max-w-none lg:grid-cols-3 lg:gap-6 lg:space-y-0">
                        {STEPS.map(([t, d], i) => (
                            <div key={t} className="flex gap-4 lg:flex-col lg:rounded-xl lg:border lg:border-[#e2dfd7] lg:bg-white lg:p-7">
                                <span className={`${D} flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-[1.4rem] text-white`} style={{ background: G }}>{i + 1}</span>
                                <div><p className="text-[1.2rem] font-bold text-[#111]">{t}</p><p className="mt-1 text-[1.05rem] leading-[1.6] text-[#444]">{d}</p></div>
                            </div>
                        ))}
                    </div>
                </div>
            </section>

            {/* what you get + price */}
            <section className="border-y border-[#e5e5e5] bg-white py-16 lg:py-20">
                <div className={WRAP}>
                    <p className="text-center text-[0.95rem] font-bold uppercase tracking-[0.12em]" style={{ color: G }}>Here is everything you get</p>
                    <h2 className={`${H2} mt-2 text-center`}>In every studio</h2>
                    <div className="mt-8 lg:grid lg:grid-cols-[1fr_400px] lg:items-center lg:gap-10">
                        <ul className="mx-auto max-w-[560px] divide-y divide-[#eee] rounded-xl border border-[#ddd] lg:mx-0 lg:max-w-none">
                            {STUDIO_INCLUDES.map(t => (
                                <li key={t} className="flex items-center justify-between gap-4 px-4 py-3.5 text-[1.05rem] lg:px-6">
                                    <span className="flex gap-3"><span className="font-bold" style={{ color: G }}>✓</span><span>{t}</span></span>
                                    <span className="shrink-0 text-[0.92rem] font-bold text-[#111]">Included</span>
                                </li>
                            ))}
                        </ul>
                        <div className="mx-auto mt-8 max-w-[560px] rounded-xl border-2 px-5 py-7 text-center lg:mt-0" style={{ borderColor: G }}>
                            <p className="text-[1.05rem] text-[#555]">What many places in Abuja charge a night: <span className="font-bold text-[#888] line-through">₦50,000+</span></p>
                            <p className="mt-3 text-[1rem] font-bold uppercase tracking-wider text-[#111]">Our studios, from</p>
                            <p className={`${D} text-[3.6rem] leading-none`} style={{ color: G }}>{FROM}</p>
                            <p className="mt-3 text-[0.98rem] text-[#555]">A night. {to > from ? `Most studios are ${RANGE}, depending on the area.` : ''} Everything in the list comes with it.</p>
                        </div>
                    </div>
                    <p className="mx-auto mt-7 max-w-[720px] text-center text-[1rem] leading-[1.6] text-[#555]"><b className="text-[#111]">Good to know:</b> the list above is for studios. We also have single rooms. They cost less, and the kitchen and sitting area are shared.{hasShared ? ' Each room below says which one it is.' : ''}</p>
                </div>
            </section>

            {/* book here */}
            <section id="book" className="scroll-mt-4 py-16 lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${H2} text-center`}>Book <span className={MARK}>{hasShared ? 'your room' : 'your studio'}</span></h2>
                    <p className="mt-3 text-center text-[1.1rem] text-[#555]">{online ? 'Tell us your dates. We show you every room that is free, and you pay here. It takes two minutes.' : 'Tell us your dates. We show you every room that is free, with the price.'}</p>
                    {rooms.length > 0 ? (
                        <LpBooking rooms={rooms} whatsapp={whatsapp} accent={G} accentDark={G_DARK} today={today} online={online} />
                    ) : (
                        <div className="mx-auto mt-8 max-w-[560px] rounded-xl border border-[#ddd] bg-white px-5 py-7 text-center">
                            <p className="text-[1.05rem] text-[#444]">Send us your dates and we will book you in.</p>
                            <a href={wa} target="_blank" rel="noopener noreferrer" className={`${D} mt-4 inline-flex w-full items-center justify-center rounded-lg px-4 py-4 text-[1.15rem] tracking-wide text-white`} style={{ background: G, boxShadow: `0 5px 0 ${G_DARK}` }}>Book on WhatsApp</a>
                        </div>
                    )}
                </div>
            </section>

            {/* the promise */}
            <section className="border-y border-[#e5e5e5] bg-white py-16 lg:py-20">
                <div className={WRAP}>
                    <div className="mx-auto max-w-[820px] rounded-2xl border-[3px] border-dashed bg-white px-5 py-9 sm:px-9 lg:px-14 lg:py-12" style={{ borderColor: G }}>
                        <div className={`${D} mx-auto flex h-24 w-24 flex-col items-center justify-center rounded-full text-white`} style={{ background: G, boxShadow: '0 0 0 4px #FFE45C' }}>
                            <span className="text-[0.7rem] tracking-wider">Our</span><span className="text-[1.2rem] leading-none">Room</span><span className="text-[0.7rem] tracking-wider">Promise</span>
                        </div>
                        <h2 className={`${D} mt-6 text-center text-[1.9rem] leading-[1.05] text-[#111] sm:text-[2.2rem] lg:text-[2.6rem]`}>
                            Not happy with your room? You are <span className={MARK}>not stuck with it</span><a href="#terms" className="align-super text-[1rem] no-underline" style={{ color: G }}>*</a>
                        </h2>
                        <p className={P}>Here is the deal. You do two things:</p>
                        <Ticks items={['Check the room when you arrive', 'Tell us within 1 hour if you are not happy']} />
                        <p className={P}>We move you to another room of the same kind if one is free. If you would rather leave, we refund you.</p>
                        <p className="mt-4 text-[0.95rem] text-[#666]">*No small print hiding anywhere. <a href="#terms" className="font-bold underline">Read the terms here.</a></p>
                    </div>
                    <DemoNote>a short guest video review goes in this spot on the template. There is none yet, so it is left out.</DemoNote>
                    <Cta label={cta} wa={wa} />
                </div>
            </section>

            {/* who it is for */}
            <section className="py-16 lg:py-20">
                <div className={WRAP}>
                    <div className="lg:grid lg:grid-cols-[0.9fr_1.1fr] lg:gap-16">
                        <div>
                            <h2 className={H2}>Why only <span style={{ color: G }}>a few studios?</span></h2>
                            <p className={P}>Because we only have a small number of studios at these prices, and each one takes one booking at a time. When your dates are taken, they are taken.</p>
                        </div>
                        <div className="mt-9 grid gap-8 sm:grid-cols-2 lg:mt-2">
                            <div>
                                <p className={`${D} text-[1.3rem] text-[#111]`}>This is for you if</p>
                                <Ticks items={['You are in Abuja for a few days or weeks', 'You want clean, private and affordable', 'You like to cook some of your own meals', 'You want someone to call when you land']} />
                            </div>
                            <div>
                                <p className={`${D} text-[1.3rem] text-[#777]`}>This is not for you if</p>
                                <Ticks cross items={['You want a pool, a gym or room service', 'You are planning a party', 'You need space for a large group', 'You are only looking, with no dates']} />
                            </div>
                        </div>
                    </div>
                    <Cta label={cta} wa={wa} />
                </div>
            </section>

            {/* photos */}
            <section className="bg-[#111] py-16 text-white lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${D} text-center text-[2rem] leading-[1.05] sm:text-[2.6rem] lg:text-[3rem]`}>This is where you will stay</h2>
                    <p className="mt-3 text-center text-[1.1rem] text-white/70">One of our studios in Area 2, Garki. Close to the centre of Abuja.</p>
                    <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
                        {[['0631', 'Studio with bed, TV and kitchenette'], ['0607', 'Bed and wardrobe'], ['0604', 'Bed with TV and desk'], ['0600', 'Studio from the door']].map(([n, alt]) => <Photo key={n} n={n} alt={alt} />)}
                    </div>
                </div>
            </section>

            {/* FAQ + terms: two columns on a computer */}
            <section className="py-16 lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${H2} text-center`}>Questions people ask us</h2>
                    <p className="mt-3 text-center text-[1.1rem] text-[#555]">Straight answers, even when the answer is no.</p>
                    <div className="mt-8 grid gap-3 lg:grid-cols-2 lg:items-start lg:gap-4">
                        {FAQ.map(([q, a]) => (
                            <details key={q} className="group rounded-lg border border-[#ddd] bg-white px-5 py-4">
                                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[1.08rem] font-bold text-[#111]">{q}<span className="text-[1.4rem] leading-none transition group-open:rotate-45">+</span></summary>
                                <p className="mt-3 text-[1.03rem] leading-[1.65] text-[#444]">{a}</p>
                            </details>
                        ))}
                    </div>
                    <div id="terms" className="mx-auto mt-10 max-w-[820px] scroll-mt-6 rounded-xl border border-[#ddd] bg-white px-5 py-6 lg:px-9 lg:py-8">
                        <p className={`${D} text-[1.5rem] text-[#111]`}>The room promise, in plain words</p>
                        <ul className="mt-4 list-disc space-y-2 pl-5 text-[1.02rem] leading-[1.6] text-[#444]">
                            <li>Check the room when you arrive.</li>
                            <li>If you are not happy, tell your caretaker or message us within 1 hour of arriving.</li>
                            <li>If another room of the same kind is free, we move you to it.</li>
                            <li>If you would rather leave, we refund you.</li>
                            <li>After the first hour, or once you have settled in, the booking stands.</li>
                        </ul>
                        <p className="mt-4 text-[0.95rem] text-[#666]">The full booking terms are at <Link href="/terms" className="font-bold underline">9jarooms.com/terms</Link>.</p>
                    </div>
                </div>
            </section>

            {/* close */}
            <section className="border-t border-[#e5e5e5] bg-white py-16 lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${H2} text-center`}>You have two options</h2>
                    <div className="mx-auto mt-8 grid max-w-[900px] gap-4 sm:grid-cols-2">
                        <div className="rounded-xl border border-[#ddd] bg-[#fafafa] px-5 py-6 lg:px-7 lg:py-8">
                            <p className={`${D} text-[1.3rem] text-[#888]`}>Option 1</p>
                            <p className="mt-2 text-[1.05rem] leading-[1.6] text-[#666]">Close this page. Keep scrolling listings. Pay ₦50,000 or more a night and hope the room looks like the photos.</p>
                        </div>
                        <div className="rounded-xl border-2 bg-white px-5 py-6 lg:px-7 lg:py-8" style={{ borderColor: G }}>
                            <p className={`${D} text-[1.3rem]`} style={{ color: G }}>Option 2</p>
                            <p className="mt-2 text-[1.05rem] leading-[1.6] text-[#222]">Pick your dates now. Your own studio from {FROM} a night, a caretaker to call, and a promise if you are not happy.</p>
                        </div>
                    </div>
                    <Cta label={cta} wa={wa} />
                </div>
            </section>

            <footer className="bg-[#111] py-8 text-center">
                <p className="text-[0.85rem] text-white/60">&copy; {new Date().getFullYear()} 9jaRooms · Affordable rooms in Abuja</p>
                <p className="mx-auto mt-4 max-w-[60ch] px-5 text-[0.78rem] text-white/40">Prices are per night and can change. Rooms are held only once paid for. This site is not part of, or endorsed by, Facebook or Meta.</p>
            </footer>

            {/* sticky button on phones */}
            <div className="fixed inset-x-0 bottom-0 z-40 border-t border-black/10 bg-white/95 px-3 py-2.5 backdrop-blur sm:hidden">
                <a href="#book" className={`${D} block rounded-lg py-3.5 text-center text-[1.05rem] tracking-wide text-white`} style={{ background: G }}>Book my studio · from {FROM}</a>
            </div>
        </div>
    );
}
