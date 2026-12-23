import Image from 'next/image';
import Link from 'next/link';
import { MapPin, ShieldCheck, Sun, BadgeCheck, MessageCircle, Phone } from 'lucide-react';
import { createAdminClient } from '@/lib/supabase/admin';
import { loadGroups } from '@/lib/groups';
import { readAllIn } from '@/lib/supabase/read-all';
import { isBlockedSlot } from '@/lib/booking/room-types';
import { lagosToday, overstayRooms } from '@/lib/booking/hold';
import { CALENDAR_DAYS, addDays, applyDiscount } from '@/lib/booking/limits';
import { onlineBookingOpen } from '@/lib/booking/quote';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import LpVideo from '../lp/LpVideo';
import LpBooking, { type LpRoom } from '../lp/LpBooking';
import VisitTracker from './VisitTracker';
import WaButton from './WaButton';
import SameRoomType from '@/components/SameRoomType';

// THE /stay SPLIT TEST (owner, 20 Dec 2026): one ad page for ALL our rooms, in two versions that are the
// same page except for the last step:
//   /stay       (mode 'whatsapp') the guest taps a room, a pop-up asks for the dates, and one more tap sends "I am looking for
//               [room] from [dates], [N nights]" to the team on WhatsApp. Meta event: Lead.
//   /           THE HOME PAGE (mode 'book', only the website rooms, `site`), and the pay-online page the ads
//               use since 22 Dec 2026; Ref WEB-B. It was at /lp, which now opens the home page. Its WhatsApp
//               buttons open a pop-up first (WaSheet in LpBooking).
//   /stay/book  (mode 'book') the guest picks dates and a room and pays here through Paystack.
//               Meta event: Purchase (sent when the money is confirmed).
// The sections follow the "lp" skill (promise, video, rooms, old vs new, 3 steps, promise, who it is
// for, FAQ, two options); the LOOK is the main website's (owner, 20 Dec: "match our original website"):
// its font, white header, photo hero, green strip, rounded white cards and dark green block. Rooms that
// are not website rooms are shown on both pages and asked for on WhatsApp, never sold online.
// /stay and /stay/book are not linked from the site and not indexed.
// `site` = the site's own menu and footer, so guests, staff and partners can still sign in and reach /rooms.

const G = '#008737';          // 9jaRooms green (the site's green-500)
const G_DARK = '#005A23';
const LIME = '#9BE870';       // the site's promise pill
const INK = '#0c1a0e';        // the site's dark green block

const WRAP = 'mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-10';
const KICKER = 'text-green-600 text-[10px] font-bold uppercase tracking-widest mb-1.5';
const H2 = 'text-[22px] md:text-3xl font-bold text-gray-900 tracking-tight';

const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;
const waLink = (number: string, text: string) =>
    `https://wa.me/${number.replace(/[^0-9]/g, '').replace(/^0/, '234')}?text=${encodeURIComponent(text)}`;
const isStudio = (name: string) => /studio/i.test(name);
// listings whose first photo is a designed cover (area and price written on it), not the room
const COVER_FIRST = new Set(['wuye-studio-room-40000']);

const STUDIO_INCLUDES = [
    'Double bed with fresh linen',
    'Your own kitchenette',
    'Your own bathroom with a water heater',
    'Air conditioning',
    'TV and a desk to work at',
    'Solar power',
];

function Cta({ label, sub, center = true, dark = false }: { label: string; sub?: string; center?: boolean; dark?: boolean }) {
    return (
        <div className={`mt-8 w-full ${center ? 'text-center' : ''}`}>
            <a href="#rooms" className="btn-press inline-flex w-full max-w-[420px] items-center justify-center rounded-xl px-5 py-4 text-[15px] font-bold text-white transition-colors hover:bg-green-600" style={{ background: G }}>
                {label}
            </a>
            {sub && <p className={`mt-2.5 text-[13px] ${dark ? 'text-white/55' : 'text-gray-400'}`}>{sub}</p>}
        </div>
    );
}

function Ticks({ items, cross = false }: { items: string[]; cross?: boolean }) {
    return (
        <ul className="mt-4 space-y-2.5">
            {items.map(t => (
                <li key={t} className="flex gap-2.5 text-[15px] leading-[1.5] text-gray-700">
                    <span className={`mt-[2px] flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${cross ? 'bg-gray-200 text-gray-500' : 'bg-green-100 text-green-700'}`}>{cross ? '✕' : '✓'}</span>
                    <span>{t}</span>
                </li>
            ))}
        </ul>
    );
}

export default async function StayPage({ mode, site = false, only, tag }: { mode: 'whatsapp' | 'book'; site?: boolean; only?: 'web'; tag?: { page: string; ref: string } }) {
    const db = createAdminClient();
    let whatsapp = '+234 911 110 1012';
    let online = false;
    let rooms: LpRoom[] = [];
    const today = lagosToday();
    try {
        const { data } = await db.from('site_settings').select('key, value').in('key', ['contact_whatsapp', 'contact_phone']);
        const s = Object.fromEntries((data || []).map((r: { key: string; value: unknown }) => [r.key, typeof r.value === 'string' ? r.value : '']));
        whatsapp = s.contact_whatsapp || s.contact_phone || whatsapp;
        online = await onlineBookingOpen(db);
        // every room we run; the website ones carry their free nights and can be paid for online
        const [all, web] = await Promise.all([loadGroups({ allRooms: true }), loadGroups()]);
        const webBySlug = new Map(web.filter(g => g.live).map(g => [g.slug, g]));
        // /lp (owner, 20 Dec 2026: "the lp should show the website rooms"): only the rooms a guest can pay for online
        const live = (only === 'web' ? web : all).filter(g => g.live).sort((a, b) => a.price - b.price || Number(isStudio(b.name)) - Number(isStudio(a.name)));
        const until = addDays(today, CALENDAR_DAYS);
        type Slot = { room_id: string; date: string; status: string; booking?: { expires_at: string | null; status?: string | null } | null };
        const slots = await readAllIn([...webBySlug.values()].flatMap(g => g.members.flatMap(m => m.unitIds)), 150, (part, from, to) => db
            .from('availability')
            .select('room_id, date, status, booking:bookings(expires_at, status)')
            .in('room_id', part).gte('date', today).lt('date', until)
            .order('date').order('room_id').range(from, to)) as unknown as Slot[];
        const now = new Date();
        const takenBy = new Map<string, string[]>();
        for (const x of slots) if (isBlockedSlot(x, now)) takenBy.set(x.room_id, [...(takenBy.get(x.room_id) || []), x.date]);
        for (const id of await overstayRooms(db)) takenBy.set(id, [...(takenBy.get(id) || []), today]);
        // WhatsApp page (owner, 20 Dec 2026): no "free / not free" check at all. Every room can be sent to
        // the team with the dates, and the team says on WhatsApp what is available. The booking page keeps
        // the check, because a guest can only pay for a room that is free.
        const askAll = mode === 'whatsapp';
        const cards: (LpRoom & { area: string; studio: boolean })[] = [];
        for (const g of live) {
            const studio = isStudio(g.name);
            const w = askAll ? undefined : webBySlug.get(g.slug);
            const fallback = studio ? '/lp/studio-0612.jpg' : '/lp/studio-0598.jpg';
            // the card shows the room itself: a listing's first photo, except where that is a designed cover
            const pics = COVER_FIRST.has(g.slug) ? g.images.slice(1) : g.images;
            const card = {
                slug: g.slug, price: g.price, area: g.area, studio,
                units: w ? w.members.flatMap(m => m.unitIds.map(u => takenBy.get(u) || [])) : [],
                ask: !w,
                title: g.title,
                image: pics[0] || fallback,
                photos: pics.length ? pics.slice(0, 16) : [fallback],
                kind: studio ? 'Private studio. Your own kitchenette and bathroom.' : 'Your own room. The kitchen and sitting area are shared.',
                includes: g.includes?.length ? g.includes : studio ? STUDIO_INCLUDES : [],
                deals: g.deals,
            };
            // two room types that are the same thing to a guest (same area, same kind, same price, both asked
            // for on WhatsApp, e.g. Kaura's "Room with Balcony" and "Room with Big Balcony") show as one card
            const twin = card.ask && cards.find(c => c.ask && c.area === card.area && c.studio === card.studio && c.price === card.price);
            if (twin) {
                twin.photos = [...new Set([...twin.photos, ...card.photos])].slice(0, 16);
                if (card.title.length < twin.title.length) twin.title = card.title;
                continue;
            }
            cards.push(card);
        }
        rooms = cards.map(({ area: _a, studio: _s, ...c }) => { void _a; void _s; return c; });
    } catch (e) { console.error('[stay]', e instanceof Error ? e.message : e); }

    const book = mode === 'book' && online;
    const prices = rooms.map(r => r.price);
    const FROM = naira(prices.length ? Math.min(...prices) : 30000);
    const areas = new Set(rooms.map(r => r.title.split(' in ').pop()));
    const page = tag?.page || (site ? 'home' : mode === 'book' ? 'stay-book' : 'stay-whatsapp');
    const refCode = tag?.ref || (site ? 'WEB-W' : mode === 'book' ? 'STAY-B' : 'STAY-W');
    const wa = waLink(whatsapp, `Hi 9jaRooms, I have a question about your rooms in Abuja. (Ref: ${refCode})`);
    // the pay-online page: a WhatsApp tap opens the pop-up (slow replies, common worries, our promise) first
    const gate = book && only === 'web' && rooms.length > 0;
    const cta = book ? 'Check my dates and book' : 'See the rooms';
    const ctaSub = book ? 'See every room that is free and pay here in two minutes.' : 'Choose a room and tell us your dates. It goes to us on WhatsApp, already typed in.';
    // the monthly price, where a room has one (owner, 22 Dec 2026: 30 nights in a ₦35,000 studio is ₦840,000)
    const monthRoom = rooms.find(r => r.deals?.length);
    const monthRule = monthRoom?.deals?.[0];
    const monthTotal = monthRoom && monthRule ? applyDiscount(monthRoom.price * monthRule.min_nights, monthRule.min_nights, monthRoom.deals) : 0;
    const monthLine = monthRoom && monthRule && monthTotal
        ? ` A long stay costs less: the ${monthRoom.title} is ${naira(monthTotal)} for ${monthRule.min_nights} nights, which is ${naira(monthTotal / monthRule.min_nights)} a night instead of ${naira(monthRoom.price)}.`
        : ' Ask us on WhatsApp for the price of a long stay.';


    // a guest on the pay page books a room TYPE, so its photos are never sold as "the" room they will get
    const PHOTOS = gate ? 'Real photos of our rooms' : 'Real photos of the real room';
    const COMPARE: [string, string][] = [
        ['₦50,000 or more a night', `From ${FROM} a night`],
        ['A caution fee on top', 'No caution fee. No hidden charges.'],
        ['Photos you cannot trust', PHOTOS],
        ['Unhappy? You are stuck with it', 'Unhappy? Tell us within 1 hour of arriving'],
        ['Nobody to call when you land', 'A caretaker you can call or WhatsApp'],
    ];

    const STEPS: [string, string][] = book ? [
        ['Pick your dates', 'Right here on this page. You see every room that is free, with the price for your exact dates.'],
        ['Pay online', 'Card or bank transfer, through Paystack. The room is yours the moment you pay.'],
        ['You arrive', 'You get the address and your caretaker’s number straight away. Check-in is from 2:00 PM.'],
    ] : [
        ['Choose a room', 'Right here on this page. You see every room, with real photos and the price.'],
        ['Tap WhatsApp and pick your dates', 'Your room and dates are typed in for you. Press send. We confirm it is free and send your payment link.'],
        ['You arrive', 'You get the address and your caretaker’s number once you pay. Check-in is from 2:00 PM.'],
    ];

    const FAQ: [string, string][] = [
        ['What kinds of rooms do you have?', 'Private studios, with your own kitchenette and bathroom, and single rooms, which cost less and share a kitchen and sitting area. Each room on this page says which one it is.'],
        ['Do I get the exact room in the photos?', 'You book a room type, not one exact room. We can have ten studios in the same place, and they have the same furniture, the same finish and the same price. We give you a free one. The layout, the size or the floor may differ a little.'],
        ['Is there a caution fee?', 'No. No caution fee and no hidden charges. The price you see for your dates is the price of the room.'],
        ['Where are the rooms?', 'In Garki (Area 2 and Area 3), Kaura, Wuye and Wuse 2. Each room shows its area. You get the full address and your caretaker’s phone number once you pay.'],
        ['What if I do not like the room?', 'Check the room when you arrive. If you are not happy, tell us within 1 hour. We move you to another room of the same kind if one is free. If you would rather leave, we refund you. The terms are just below.'],
        ['What time can I check in and out?', 'Check-in is from 2:00 PM. Check-out is by 11:00 AM. Need to arrive early or leave late? Ask your caretaker first. It depends on the next guest and may cost extra.'],
        ['Is there light?', 'Our buildings run on solar power, so you are not waiting on NEPA.'],
        ['Is there a pool, a gym or room service?', 'No. These are clean, private rooms at a fair price. If you want hotel extras, a hotel is the better choice.'],
        ['Can I have a party or bring a crowd?', 'No. No parties or loud music, quiet hours are after 10 PM, and only the guests on the booking stay overnight.'],
        book
            ? ['How do I pay?', 'Pick your dates on this page, choose a room that is free, enter your name and WhatsApp number, and pay by card or bank transfer through Paystack. Paystack’s fee is shown before you pay.' + (only === 'web' ? '' : ' Some rooms are booked on WhatsApp instead: those say so.')]
            : ['How do I pay?', 'Tap “Book on WhatsApp” on the room you like and pick your dates. Your message is typed in for you, so you just press send. We confirm the room is free and send you a payment link. The room is yours once you pay.'],
        ...(book ? [['Can I book a room for today?', 'Not online. Online booking starts from tomorrow. If you need a room today, message us on WhatsApp and we will check which rooms are free.'] as [string, string]] : []),
        ['Does picking dates hold the room for me?', 'No. A room is held only when it is paid for. If two people want the same dates, the first to pay gets it.'],
        ['Can I stay for a few weeks or a month?', (book ? 'Yes, for as long as you like. Pick your dates on this page and pay online.' : 'Yes, for as long as you like. Send us your dates on WhatsApp.') + monthLine],
        ['I would rather talk to someone first.', 'No problem. Tap any WhatsApp ' + (gate ? 'button on this page and ask us anything. We get a lot of messages every day, so our reply can be slow. You do not have to wait for it to book here.' : 'link on this page and ask us anything.')],
    ];


    const trust = ['No caution fee', 'Solar power, no NEPA wahala', 'Move-or-refund promise', '80+ rooms across Abuja', PHOTOS, `From ${FROM} a night`];
    const trustRepeated = [...trust, ...trust];

    return (
        <div className="min-h-[100dvh] bg-[#fafaf8] pb-20 sm:pb-0" data-page={page}>
            {site ? <Header /> : (<>
            {/* header: the site's, without the menu (an ad page keeps the guest on the rooms) */}
            <header className="sticky top-0 z-50 border-b border-black/[0.06] bg-white/95 shadow-sm backdrop-blur-md">
                <div className={`${WRAP} flex h-[60px] items-center justify-between`}>
                    <Image src="/logo-transparent.png" alt="9jaRooms" width={120} height={36} className="h-[1.925rem] w-auto object-contain" priority />
                    <div className="flex items-center gap-2">
                        <a href={`tel:${whatsapp.replace(/[^0-9+]/g, '')}`} aria-label="Call us" className="btn-press flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 text-gray-700 transition-all hover:border-gray-900 hover:bg-gray-900 hover:text-white"><Phone size={16} /></a>
                        <a href={wa} target="_blank" rel="noopener noreferrer" className="btn-press inline-flex h-9 items-center gap-1.5 rounded-full border border-gray-200 px-3.5 text-[13px] font-semibold text-gray-800 transition-all hover:border-gray-900 hover:bg-gray-900 hover:text-white"><MessageCircle size={15} /> WhatsApp</a>
                    </div>
                </div>
            </header>
            </>)}

            <main>
                {/* hero: the site's photo hero, on one of our own rooms */}
                <section data-sec="hero" className={`relative flex flex-col items-center justify-center text-center ${site ? 'pt-[60px]' : ''}`} style={{ minHeight: 'clamp(440px, 62vh, 640px)' }}>
                    <div className="absolute inset-0 overflow-hidden">
                        <Image src="/lp/wuse-room.jpeg" alt="One of our rooms in Wuse 2" fill priority quality={80} sizes="100vw" className="object-cover object-center" />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/40 to-black/20" />
                    </div>
                    <div className="relative z-10 mx-auto flex w-full max-w-3xl flex-col items-center px-4 py-12 sm:px-6 sm:py-16">
                        <p className="mb-3 text-[10px] font-bold uppercase tracking-widest text-[#9BE870] sm:text-[11px]">Budget-friendly rooms in Abuja</p>
                        <h1 className="mb-4 text-[34px] font-bold leading-[1.08] tracking-tight text-white sm:text-5xl lg:text-6xl">
                            Affordable rooms in Abuja,<br className="hidden sm:block" /> from {FROM} a night.
                        </h1>
                        <p className="mb-6 max-w-md text-[15px] text-white/75 sm:text-base">No caution fee. No hidden charges. {PHOTOS}, in {areas.size || 5} areas of Abuja.</p>
                        <div className="mb-2 flex flex-wrap justify-center gap-2">
                            <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold leading-none" style={{ background: LIME, color: INK }}><ShieldCheck size={13} strokeWidth={2.5} /> Move-or-refund promise</span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-bold leading-none text-green-800"><BadgeCheck size={13} strokeWidth={2.5} /> No caution fee</span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-bold leading-none text-green-800"><Sun size={13} strokeWidth={2.5} /> Solar power</span>
                        </div>
                        <Cta label={cta} sub={gate ? undefined : ctaSub} dark />
                        {gate && <WaButton href={wa} className="btn-press mt-3 inline-flex w-full max-w-[420px] items-center justify-center gap-2 rounded-xl border border-white/60 bg-black/25 px-5 py-3.5 text-[15px] font-bold text-white backdrop-blur-sm transition-colors hover:bg-black/45">Chat with us on WhatsApp</WaButton>}
                        {gate && <p className="mt-2.5 text-[13px] text-white/65">{ctaSub}</p>}
                    </div>
                    <div className="absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-[#fafaf8] to-transparent" />
                </section>

                {/* the site's green strip */}
                <div className="overflow-hidden py-3" style={{ background: G }}>
                    <div className="marquee-track">
                        {trustRepeated.map((item, i) => (
                            <span key={i} className="flex shrink-0 items-center">
                                <span className="whitespace-nowrap px-6 text-[10px] font-semibold uppercase tracking-widest text-white sm:px-8 sm:text-[11px]">{item}</span>
                                <span className="text-white/30">·</span>
                            </span>
                        ))}
                    </div>
                </div>

                {/* the video */}
                <section data-sec="video" className={`${WRAP} pt-10 md:pt-14`}>
                    <div className="grid items-center gap-6 rounded-2xl border border-gray-100 bg-white p-4 sm:p-6 md:grid-cols-[1fr_340px] md:gap-10 md:p-10">
                        <div className="order-2 md:order-1">
                            <p className={KICKER}>Watch this first</p>
                            <h2 className={H2}>“Is this a scam?” We hear it a lot.</h2>
                            <p className="mt-3 text-[15px] leading-relaxed text-gray-500">People see our prices and think it is too good to be true. So we show you {gate ? 'one of our real rooms' : 'the real room'}, the real price, and everything you get. 37 seconds. Tap the video for sound.</p>
                            <Ticks items={['Your own room, clean and private', 'No caution fee, nothing extra at check-out', 'A caretaker you can call or WhatsApp']} />
                        </div>
                        <div className="order-1 mx-auto w-full max-w-[340px] md:order-2">
                            <LpVideo src="/lp/studio-kidnap.mp4" poster="/lp/studio-kidnap-poster.jpg" accent={G} />
                        </div>
                    </div>
                </section>

                {/* the rooms: dates first, then every room with its photos */}
                <section id="rooms" data-sec="rooms" className={`${WRAP} scroll-mt-16 pt-10 md:pt-16`}>
                    <p className={KICKER}>All our rooms</p>
                    <h2 className={H2}>{book ? 'Pick your dates. See what is free.' : 'Choose your room.'}</h2>
                    <p className="mt-2 max-w-2xl text-[15px] text-gray-500">
                        {book ? 'We show you every room that is free for your dates, with the price. Pay here in two minutes.'
                            : 'Tap “Book on WhatsApp” on a room and tell us your dates. Your message is typed in for you. We reply with your payment link.'}
                    </p>
                    {rooms.length > 0 ? (
                        <LpBooking rooms={rooms} whatsapp={whatsapp} accent={G} accentDark={G_DARK} today={today} online={online} mode={book ? 'book' : 'whatsapp'} page={page} refCode={refCode} look="site" gate={gate} />
                    ) : (
                        <div className="mt-6 max-w-[560px] rounded-2xl border border-gray-100 bg-white px-5 py-7 text-center">
                            <p className="text-[15px] text-gray-600">Send us your dates and we will book you in.</p>
                            <a href={wa} target="_blank" rel="noopener noreferrer" className="btn-press mt-4 inline-flex w-full items-center justify-center rounded-xl px-4 py-4 text-[15px] font-bold text-white" style={{ background: G }}>Book on WhatsApp</a>
                        </div>
                    )}
                    {/* what a guest is paying for: a type of room, not one exact room */}
                    {gate && <div id="room-type" data-sec="room-type" className="scroll-mt-20 pt-8 md:pt-10">
                        <SameRoomType title="You are booking a room type, not one exact room."
                            note="For example, we can have ten studios in the same place. Inside, they look the same. You pay for the type, and we give you a free room of that type for your dates. If you are not happy with it when you arrive, tell us within 1 hour and our move-or-refund promise covers you." />
                    </div>}
                </section>

                {/* the site's stats strip */}
                <section data-sec="stats" className={`${WRAP} py-10 md:py-14`}>
                    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                        {[['80+', 'Rooms in Abuja'], ['90%', 'Avg Occupancy'], ['4.8★', 'Guest Rating'], ['2022', 'Serving Abuja Since']].map(([v, l]) => (
                            <div key={l} className="rounded-2xl border border-gray-100 bg-white p-4 sm:p-5">
                                <p className="text-2xl font-bold tabular-nums text-gray-900 sm:text-3xl">{v}</p>
                                <p className="mt-1 text-[10px] font-medium uppercase tracking-wide text-gray-400 sm:text-xs">{l}</p>
                            </div>
                        ))}
                    </div>
                </section>

                {/* old way vs new way: the site's dark green block */}
                <section data-sec="compare" className="relative mx-4 mb-10 overflow-hidden rounded-2xl text-white sm:mx-6 sm:rounded-3xl lg:mx-10" style={{ background: INK }}>
                    <div className="pointer-events-none absolute right-0 top-0 h-80 w-80 -translate-y-1/3 translate-x-1/3 rounded-full bg-green-900/20 blur-[80px]" />
                    <div className="relative mx-auto max-w-4xl px-5 py-10 sm:px-10 md:py-14">
                        <p className="mb-1.5 text-[10px] font-bold uppercase tracking-widest text-[#9BE870]">Why guests switch</p>
                        <h2 className="text-[22px] font-bold tracking-tight md:text-3xl">A hotel or Airbnb vs 9jaRooms</h2>
                        <div className="mt-6 overflow-hidden rounded-2xl border border-white/10 text-[14px] sm:text-[15px]">
                            <div className="grid grid-cols-2 text-[11px] font-bold uppercase tracking-widest">
                                <div className="bg-white/[0.04] px-4 py-3 text-white/50">Hotel or Airbnb</div>
                                <div className="px-4 py-3" style={{ background: G }}>9jaRooms</div>
                            </div>
                            {COMPARE.map(([a, b]) => (
                                <div key={a} className="grid grid-cols-2 border-t border-white/10">
                                    <div className="flex gap-2 bg-white/[0.04] px-4 py-3.5 text-white/55"><span className="text-[#ff8a8a]">✕</span><span>{a}</span></div>
                                    <div className="flex gap-2 px-4 py-3.5"><span className="text-[#9BE870]">✓</span><span>{b}</span></div>
                                </div>
                            ))}
                        </div>
                        <Cta label={cta} sub={ctaSub} center={false} dark />
                    </div>
                </section>

                {/* 3 steps */}
                <section data-sec="steps" className={`${WRAP} py-6 md:py-10`}>
                    <p className={KICKER}>How it works</p>
                    <h2 className={H2}>Three steps. That is all.</h2>
                    <div className="mt-6 grid gap-3 md:grid-cols-3 md:gap-5">
                        {STEPS.map(([t, d], i) => (
                            <div key={t} className="rounded-2xl border border-gray-100 bg-white p-5 sm:p-6">
                                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-green-100 text-[15px] font-bold text-green-700">{i + 1}</span>
                                <p className="mt-4 text-[17px] font-bold tracking-tight text-gray-900">{t}</p>
                                <p className="mt-1.5 text-[14px] leading-relaxed text-gray-500">{d}</p>
                            </div>
                        ))}
                    </div>
                </section>

                {/* the promise + who it is for */}
                <section data-sec="promise" className={`${WRAP} grid gap-4 py-6 md:grid-cols-2 md:gap-5 md:py-10`}>
                    <div className="rounded-2xl border-2 bg-white p-6 sm:p-8" style={{ borderColor: LIME }}>
                        <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold leading-none" style={{ background: LIME, color: INK }}><ShieldCheck size={13} strokeWidth={2.5} /> Move-or-refund promise</span>
                        <h2 className="mt-4 text-[22px] font-bold tracking-tight text-gray-900 md:text-2xl">Not happy with your room? You are not stuck with it.<a href="#terms" className="align-super text-[14px] no-underline" style={{ color: G }}>*</a></h2>
                        <p className="mt-3 text-[15px] text-gray-500">You do two things:</p>
                        <Ticks items={['Check the room when you arrive', 'Tell us within 1 hour if you are not happy']} />
                        <p className="mt-4 text-[15px] leading-relaxed text-gray-600">We move you to another room of the same kind if one is free. If you would rather leave, we refund you.</p>
                        <p className="mt-3 text-[13px] text-gray-400">*No small print hiding anywhere. <a href="#terms" className="font-semibold underline">Read the terms.</a></p>
                    </div>
                    <div className="rounded-2xl border border-gray-100 bg-white p-6 sm:p-8">
                        <p className={KICKER}>Is it for you?</p>
                        <div className="grid gap-6 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
                            <div>
                                <p className="text-[16px] font-bold text-gray-900">This is for you if</p>
                                <Ticks items={['You are in Abuja for a few days or weeks', 'You want clean, private and affordable', 'You want to know the real price first', 'You want someone to call when you land']} />
                            </div>
                            <div>
                                <p className="text-[16px] font-bold text-gray-400">This is not for you if</p>
                                <Ticks cross items={['You want a pool, a gym or room service', 'You are planning a party', 'You need space for a large group', 'You are only looking, with no dates']} />
                            </div>
                        </div>
                    </div>
                </section>

                {/* FAQ + terms */}
                <section data-sec="faq" className={`${WRAP} py-6 md:py-10`}>
                    <p className={KICKER}>Questions people ask us</p>
                    <h2 className={H2}>Straight answers, even when the answer is no.</h2>
                    <div className="mt-6 grid gap-2.5 lg:grid-cols-2 lg:items-start lg:gap-3">
                        {FAQ.map(([q, a]) => (
                            <details key={q} className="group rounded-2xl border border-gray-100 bg-white px-5 py-4">
                                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[15px] font-semibold text-gray-900">{q}<span className="text-[20px] leading-none text-gray-400 transition group-open:rotate-45">+</span></summary>
                                <p className="mt-2.5 text-[14px] leading-relaxed text-gray-500">{a}</p>
                            </details>
                        ))}
                    </div>
                    <div id="terms" className="mt-5 scroll-mt-20 rounded-2xl border border-gray-100 bg-white px-5 py-6 sm:px-8">
                        <p className="text-[16px] font-bold text-gray-900">The move-or-refund promise, in plain words</p>
                        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[14px] leading-relaxed text-gray-500">
                            <li>Check the room when you arrive.</li>
                            <li>If you are not happy, tell your caretaker or message us within 1 hour of arriving.</li>
                            <li>If another room of the same kind is free, we move you to it.</li>
                            <li>If you would rather leave, we refund you.</li>
                            <li>After the first hour, or once you have settled in, the booking stands.</li>
                        </ul>
                        <p className="mt-3 text-[13px] text-gray-400">The full booking terms are at <Link href="/terms" className="font-semibold underline">9jarooms.com/terms</Link>.</p>
                    </div>
                </section>

                {/* close */}
                <section data-sec="close" className={`${WRAP} pb-14 pt-6 md:pb-20 md:pt-10`}>
                    <h2 className={`${H2} text-center`}>You have two options</h2>
                    <div className="mx-auto mt-6 grid max-w-4xl gap-3 sm:grid-cols-2 sm:gap-5">
                        <div className="rounded-2xl border border-gray-100 bg-white p-6">
                            <p className="text-[11px] font-bold uppercase tracking-widest text-gray-400">Option 1</p>
                            <p className="mt-2 text-[15px] leading-relaxed text-gray-500">Close this page. Keep scrolling listings. Pay ₦50,000 or more a night, plus a caution fee, and hope the room looks like the photos.</p>
                        </div>
                        <div className="rounded-2xl border-2 bg-white p-6" style={{ borderColor: G }}>
                            <p className="text-[11px] font-bold uppercase tracking-widest" style={{ color: G }}>Option 2</p>
                            <p className="mt-2 text-[15px] leading-relaxed text-gray-800">{book ? 'Pick your dates now.' : 'Choose your room now.'} A clean, private room from {FROM} a night, no caution fee, a caretaker to call, and the move-or-refund promise.</p>
                        </div>
                    </div>
                    <Cta label={cta} sub={gate ? undefined : ctaSub} />
                    {gate && <div className="mt-3 text-center"><WaButton href={wa} className="btn-press inline-flex w-full max-w-[420px] items-center justify-center gap-2 rounded-xl border-2 border-green-600 bg-white px-5 py-3.5 text-[15px] font-bold text-green-700 transition-colors hover:bg-green-50">Chat with us on WhatsApp</WaButton></div>}
                </section>
            </main>

            {site ? <Footer /> : (<>
            <footer className="py-8 text-center" style={{ background: INK }}>
                <p className="inline-flex items-center gap-1 text-[13px] text-white/60"><MapPin size={13} /> 9jaRooms · Budget-friendly rooms in Abuja</p>
                <p className="mx-auto mt-3 max-w-[60ch] px-5 text-[12px] text-white/35">Prices are per night and can change. Rooms are held only once paid for. This site is not part of, or endorsed by, Facebook or Meta.</p>
            </footer>
            </>)}

            {/* what this visitor does on the page, for the owner's Visitors screen (lib/visits.ts) */}
            <VisitTracker page={page} />

            {/* sticky button on phones */}
            <div data-sec="sticky" className="fixed inset-x-0 bottom-0 z-40 flex gap-2 border-t border-black/[0.06] bg-white/95 px-3 py-2.5 backdrop-blur-md sm:hidden">
                {gate && <WaButton href={wa} icon={17} className="btn-press inline-flex shrink-0 items-center gap-1.5 rounded-xl border-2 border-green-600 bg-white px-3 text-[14px] font-bold text-green-700">WhatsApp</WaButton>}
                <a href="#rooms" className="btn-press block min-w-0 flex-1 rounded-xl py-3.5 text-center text-[15px] font-bold text-white" style={{ background: G }}>{gate ? `Book from ${FROM}` : `See the rooms · from ${FROM}`}</a>
            </div>
        </div>
    );
}
