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
import LpVideo from '../lp/LpVideo';
import LpBooking, { type LpRoom } from '../lp/LpBooking';

// THE /stay SPLIT TEST (owner, 20 Dec 2026): one ad page for ALL our rooms, in two versions that are the
// same page except for the last step:
//   /stay       (mode 'whatsapp') the guest picks dates and a room, and one tap sends "I am looking for
//               [room] from [dates], [N nights]" to the team on WhatsApp. Meta event: Lead.
//   /stay/book  (mode 'book') the guest picks dates and a room and pays here through Paystack.
//               Meta event: Purchase (sent when the money is confirmed).
// Built from the "lp" skill (the Urban Kinetics /v2 template, the same look as /lp), with the rooms
// moved up under the video. Rooms that are not website rooms are shown on both pages and asked for on
// WhatsApp, never sold online. Not linked from the site, not indexed.

const display = Oswald({ subsets: ['latin'], weight: ['500', '700'], variable: '--font-display' });
const body = Roboto({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-lp' });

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

const STUDIO_INCLUDES = [
    'Double bed with fresh linen',
    'Your own kitchenette',
    'Your own bathroom with a water heater',
    'Air conditioning',
    'TV and a desk to work at',
    'Solar power',
];

function Cta({ label, sub, left = false }: { label: string; sub: string; left?: boolean }) {
    return (
        <div className={`mt-9 text-center ${left ? 'lg:text-left' : ''}`}>
            <a href="#rooms"
                className="inline-flex w-full max-w-[560px] items-center justify-center rounded-lg px-4 py-5 text-white transition hover:translate-y-[2px]"
                style={{ background: G, boxShadow: `0 6px 0 ${G_DARK}` }}>
                <span className={`${D} text-[1.12rem] tracking-wide sm:text-[1.5rem]`}>{label}</span>
            </a>
            <p className="mt-3 text-[0.92rem] text-[#666]">{sub}</p>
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

export default async function StayPage({ mode }: { mode: 'whatsapp' | 'book' }) {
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
        const live = all.filter(g => g.live).sort((a, b) => a.price - b.price || Number(isStudio(b.name)) - Number(isStudio(a.name)));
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
        rooms = live.map(g => {
            const studio = isStudio(g.name);
            const w = webBySlug.get(g.slug);
            const fallback = studio ? '/lp/studio-0612.jpg' : '/lp/studio-0598.jpg';
            return {
                slug: g.slug, price: g.price,
                units: w ? w.members.flatMap(m => m.unitIds.map(u => takenBy.get(u) || [])) : [],
                ask: !w,
                title: g.title,
                // a listing's first picture is often its designed cover (area and price written on it)
                image: g.images[1] || g.images[0] || fallback,
                photos: g.images.length ? g.images.slice(0, 16) : [fallback],
                kind: studio ? 'Private studio. Your own kitchenette and bathroom.' : 'Your own room. The kitchen and sitting area are shared.',
                includes: g.includes?.length ? g.includes : studio ? STUDIO_INCLUDES : [],
            };
        });
    } catch (e) { console.error('[stay]', e instanceof Error ? e.message : e); }

    const book = mode === 'book' && online;
    const prices = rooms.map(r => r.price);
    const FROM = naira(prices.length ? Math.min(...prices) : 30000);
    const areas = new Set(rooms.map(r => r.title.split(' in ').pop()));
    const page = mode === 'book' ? 'stay-book' : 'stay-whatsapp';
    const refCode = mode === 'book' ? 'STAY-B' : 'STAY-W';
    const wa = waLink(whatsapp, `Hi 9jaRooms, I have a question about your rooms in Abuja. (Ref: ${refCode})`);
    const cta = book ? 'Pick my dates and book' : 'Pick my dates and room';
    const ctaSub = book ? 'See every room that is free and pay here in two minutes.' : 'See every room, then send us your dates on WhatsApp in one tap.';

    const COMPARE: [string, string][] = [
        ['₦50,000 or more a night', `From ${FROM} a night`],
        ['A caution fee on top', 'No caution fee. No hidden charges.'],
        ['Photos you cannot trust', 'Real photos of the real room'],
        ['Unhappy? You are stuck with it', 'Unhappy? Tell us within 1 hour of arriving'],
        ['Nobody to call when you land', 'A caretaker you can call or WhatsApp'],
    ];

    const STEPS: [string, string][] = book ? [
        ['Pick your dates', 'Right here on this page. You see every room that is free, with the price for your exact dates.'],
        ['Pay online', 'Card or bank transfer, through Paystack. The room is yours the moment you pay.'],
        ['You arrive', 'You get the address and your caretaker’s number straight away. Check-in is from 2:00 PM.'],
    ] : [
        ['Pick your dates and a room', 'Right here on this page. You see every room, with real photos and the price.'],
        ['Tap WhatsApp', 'Your room and dates are already typed in. We confirm it is free and send your payment link.'],
        ['You arrive', 'You get the address and your caretaker’s number once you pay. Check-in is from 2:00 PM.'],
    ];

    const FAQ: [string, string][] = [
        ['What kinds of rooms do you have?', 'Private studios, with your own kitchenette and bathroom, and single rooms, which cost less and share a kitchen and sitting area. Each room on this page says which one it is.'],
        ['Is there a caution fee?', 'No. No caution fee and no hidden charges. The price you see for your dates is the price of the room.'],
        ['Where are the rooms?', 'In Garki (Area 2 and Area 3), Kaura, Wuye and Wuse 2. Each room shows its area. You get the full address and your caretaker’s phone number once you pay.'],
        ['What if I do not like the room?', 'Check the room when you arrive. If you are not happy, tell us within 1 hour. We move you to another room of the same kind if one is free. If you would rather leave, we refund you. The terms are just below.'],
        ['What time can I check in and out?', 'Check-in is from 2:00 PM. Check-out is by 11:00 AM. Need to arrive early or leave late? Ask your caretaker first. It depends on the next guest and may cost extra.'],
        ['Is there light?', 'Our buildings run on solar power, so you are not waiting on NEPA.'],
        ['Is there a pool, a gym or room service?', 'No. These are clean, private rooms at a fair price. If you want hotel extras, a hotel is the better choice.'],
        ['Can I have a party or bring a crowd?', 'No. No parties or loud music, quiet hours are after 10 PM, and only the guests on the booking stay overnight.'],
        book
            ? ['How do I pay?', 'Pick your dates on this page, choose a room that is free, enter your name and WhatsApp number, and pay by card or bank transfer through Paystack. Paystack’s fee is shown before you pay. Some rooms are booked on WhatsApp instead: those say so.']
            : ['How do I pay?', 'Pick your dates and a room, then tap the WhatsApp button. We confirm the room is free and send you a payment link. The room is yours once you pay.'],
        ['Does picking dates hold the room for me?', 'No. A room is held only when it is paid for. If two people want the same dates, the first to pay gets it.'],
        ['Can I stay for a few weeks or a month?', 'Yes. Message us on WhatsApp and we will give you the price for a long stay.'],
        ['I would rather talk to someone first.', 'No problem. Tap any WhatsApp link on this page and ask us anything.'],
    ];

    return (
        <div className={`${display.variable} ${body.variable} min-h-screen scroll-smooth bg-[#f6f4ef] pb-24 font-[family-name:var(--font-lp)] text-[#111] sm:pb-0`} data-page={page}>
            {/* the site's own heading font is set on h1-h3, so the template's display font needs the last word */}
            <style>{`.lp-d{font-family:var(--font-display),'Arial Narrow',sans-serif !important;letter-spacing:.005em} html{scroll-behavior:smooth}`}</style>
            <div className="px-4 py-3 text-center text-[0.95rem] font-bold text-white sm:text-[1.05rem]" style={{ background: G }}>
                ATTENTION: For people coming to Abuja for a few days who want a clean, private room without overpaying.
            </div>

            {/* promise + video */}
            <section className="pb-12 pt-8 sm:pt-12 lg:pb-16 lg:pt-16">
                <div className={`${WRAP} lg:grid lg:grid-cols-[1.2fr_0.8fr] lg:items-center lg:gap-x-14`}>
                    <div className="text-center lg:col-start-1 lg:row-start-1 lg:text-left">
                        <Image src="/logo-transparent.png" alt="9jaRooms" width={160} height={48} className="mx-auto h-10 w-auto lg:mx-0" priority />
                        <p className="mt-7 text-[0.95rem] font-semibold uppercase tracking-[0.12em] text-[#666]">9jaRooms · Budget-friendly rooms in Abuja</p>
                        <h1 className={`${D} mt-3 text-[2.6rem] leading-[1.02] tracking-tight text-[#111] sm:text-[3.7rem] lg:text-[4.4rem]`}>
                            Affordable rooms in Abuja from <span className={MARK}>{FROM} a night</span>
                        </h1>
                        <p className="mt-5 text-[1.2rem] leading-[1.55] text-[#333] sm:text-[1.3rem]">No caution fee. No hidden charges. Real photos of the real room.</p>
                        <p className="mt-3 text-[1.02rem] leading-[1.55] text-[#555]">Private studios and single rooms in {areas.size || 5} areas of Abuja, on solar power.</p>
                    </div>
                    <div className="mt-8 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0">
                        <LpVideo src="/lp/studio-kidnap.mp4" poster="/lp/studio-kidnap-poster.jpg" accent={G} />
                        <p className="mt-2 text-center text-[0.9rem] text-[#666]">Watch this 37 second video first. Tap for sound.</p>
                    </div>
                    <div className="lg:col-start-1 lg:row-start-2">
                        <Cta label={cta} sub={ctaSub} left />
                        <div className="mx-auto mt-10 grid max-w-[560px] grid-cols-3 gap-3 text-center lg:mx-0">
                            {[['60+', 'rooms in Abuja'], [String(areas.size || 5), 'areas to choose from'], ['₦0', 'caution fee']].map(([v, l]) => (
                                <div key={l} className="rounded-lg border border-[#e2dfd7] bg-white px-2 py-4">
                                    <div className={`${D} text-[1.9rem]`} style={{ color: G }}>{v}</div>
                                    <div className="text-[0.8rem] leading-tight text-[#555]">{l}</div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </section>

            {/* the rooms: dates first, then every room with its photos */}
            <section id="rooms" className="scroll-mt-4 border-y border-[#e5e5e5] bg-white py-14 lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${H2} text-center`}>All our rooms. <span className={MARK}>Pick your dates.</span></h2>
                    <p className="mx-auto mt-3 max-w-[640px] text-center text-[1.1rem] text-[#555]">
                        {book ? 'Tell us your dates. We show you every room that is free, and you pay here. It takes two minutes.'
                            : 'Tell us your dates and tap a room. Your room and dates go to us on WhatsApp, already typed in.'}
                    </p>
                    {rooms.length > 0 ? (
                        <LpBooking rooms={rooms} whatsapp={whatsapp} accent={G} accentDark={G_DARK} today={today} online={online} mode={book ? 'book' : 'whatsapp'} page={page} refCode={refCode} />
                    ) : (
                        <div className="mx-auto mt-8 max-w-[560px] rounded-xl border border-[#ddd] bg-white px-5 py-7 text-center">
                            <p className="text-[1.05rem] text-[#444]">Send us your dates and we will book you in.</p>
                            <a href={wa} target="_blank" rel="noopener noreferrer" className={`${D} mt-4 inline-flex w-full items-center justify-center rounded-lg px-4 py-4 text-[1.15rem] tracking-wide text-white`} style={{ background: G, boxShadow: `0 5px 0 ${G_DARK}` }}>Book on WhatsApp</a>
                        </div>
                    )}
                </div>
            </section>

            {/* old way vs new way */}
            <section className="bg-[#111] py-16 text-white lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${D} text-center text-[2rem] leading-[1.05] sm:text-[2.6rem] lg:text-[3rem]`}>A hotel or Airbnb vs <span className="text-[#FFE45C]">9jaRooms</span></h2>
                    <div className="mx-auto mt-8 max-w-[860px] overflow-hidden rounded-xl border border-white/15 text-[1.02rem] lg:text-[1.1rem]">
                        <div className={`${D} grid grid-cols-2 text-[0.95rem] tracking-wide`}>
                            <div className="bg-white/5 px-4 py-3 text-white/60 lg:px-6">Hotel or Airbnb</div>
                            <div className="px-4 py-3 lg:px-6" style={{ background: G }}>9jaRooms</div>
                        </div>
                        {COMPARE.map(([a, b]) => (
                            <div key={a} className="grid grid-cols-2 border-t border-white/10">
                                <div className="flex gap-2 bg-white/5 px-4 py-3.5 text-white/65 lg:px-6"><span className="text-[#ff6b6b]">✕</span><span>{a}</span></div>
                                <div className="flex gap-2 px-4 py-3.5 lg:px-6"><span className="text-[#5ee07a]">✓</span><span>{b}</span></div>
                            </div>
                        ))}
                    </div>
                    <Cta label={cta} sub={ctaSub} />
                </div>
            </section>

            {/* 3 steps */}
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
                    <Cta label={cta} sub={ctaSub} />
                </div>
            </section>

            {/* who it is for */}
            <section className="py-16 lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${H2} text-center`}>Is 9jaRooms <span style={{ color: G }}>for you?</span></h2>
                    <div className="mx-auto mt-9 grid max-w-[900px] gap-8 sm:grid-cols-2">
                        <div>
                            <p className={`${D} text-[1.3rem] text-[#111]`}>This is for you if</p>
                            <Ticks items={['You are in Abuja for a few days or weeks', 'You want clean, private and affordable', 'You want to know the real price before you come', 'You want someone to call when you land']} />
                        </div>
                        <div>
                            <p className={`${D} text-[1.3rem] text-[#777]`}>This is not for you if</p>
                            <Ticks cross items={['You want a pool, a gym or room service', 'You are planning a party', 'You need space for a large group', 'You are only looking, with no dates']} />
                        </div>
                    </div>
                    <Cta label={cta} sub={ctaSub} />
                </div>
            </section>

            {/* FAQ + terms */}
            <section className="border-t border-[#e5e5e5] bg-white py-16 lg:py-20">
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
                    <div id="terms" className="mx-auto mt-10 max-w-[820px] scroll-mt-6 rounded-xl border border-[#ddd] bg-[#fafafa] px-5 py-6 lg:px-9 lg:py-8">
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
            <section className="py-16 lg:py-20">
                <div className={WRAP}>
                    <h2 className={`${H2} text-center`}>You have two options</h2>
                    <div className="mx-auto mt-8 grid max-w-[900px] gap-4 sm:grid-cols-2">
                        <div className="rounded-xl border border-[#ddd] bg-[#fafafa] px-5 py-6 lg:px-7 lg:py-8">
                            <p className={`${D} text-[1.3rem] text-[#888]`}>Option 1</p>
                            <p className="mt-2 text-[1.05rem] leading-[1.6] text-[#666]">Close this page. Keep scrolling listings. Pay ₦50,000 or more a night, plus a caution fee, and hope the room looks like the photos.</p>
                        </div>
                        <div className="rounded-xl border-2 bg-white px-5 py-6 lg:px-7 lg:py-8" style={{ borderColor: G }}>
                            <p className={`${D} text-[1.3rem]`} style={{ color: G }}>Option 2</p>
                            <p className="mt-2 text-[1.05rem] leading-[1.6] text-[#222]">Pick your dates now. A clean, private room from {FROM} a night, no caution fee, a caretaker to call, and a promise if you are not happy.</p>
                        </div>
                    </div>
                    <Cta label={cta} sub={ctaSub} />
                </div>
            </section>

            <footer className="bg-[#111] py-8 text-center">
                <p className="text-[0.85rem] text-white/60">&copy; {new Date().getFullYear()} 9jaRooms · Budget-friendly rooms in Abuja</p>
                <p className="mx-auto mt-4 max-w-[60ch] px-5 text-[0.78rem] text-white/40">Prices are per night and can change. Rooms are held only once paid for. This site is not part of, or endorsed by, Facebook or Meta.</p>
            </footer>

            {/* sticky button on phones */}
            <div className="fixed inset-x-0 bottom-0 z-40 border-t border-black/10 bg-white/95 px-3 py-2.5 backdrop-blur sm:hidden">
                <a href="#rooms" className={`${D} block rounded-lg py-3.5 text-center text-[1.05rem] tracking-wide text-white`} style={{ background: G }}>See the rooms · from {FROM}</a>
            </div>
        </div>
    );
}
