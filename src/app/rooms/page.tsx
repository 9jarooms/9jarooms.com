import type { Metadata } from 'next';
import Link from 'next/link';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import GroupCard from '@/components/GroupCard';
import StaySearch from '@/components/StaySearch';
import AreaMapLazy from '@/components/AreaMapLazy';
import { headers } from 'next/headers';
import { readSearchDates, searchGroups, searchAllowed, cachedGroups, nearestFreeDates, type StayResult, type NearestFree } from '@/lib/search';
import { dateRange } from '@/components/GroupCard';
import { areaInfo, distanceLine } from '@/lib/areas';

export const metadata: Metadata = {
    title: 'Choose your room',
    description: 'Affordable studios and rooms in Garki, Kaura, Wuye and Wuse 2. Search your dates, see what is free and book online.',
    alternates: { canonical: '/rooms' },
};

const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || '';

export default async function RoomsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const sp = await searchParams;
    const all = await cachedGroups();
    const areas = [...new Set(all.map(g => g.area))];
    const wanted = one(sp.area).trim();
    const area = areas.find(a => a.toLowerCase() === wanted.toLowerCase()) || '';
    const groups = area ? all.filter(g => g.area === area) : all;

    let dates = readSearchDates(one(sp.in) || null, one(sp.out) || null);
    if (dates && !('error' in dates)) {
        const ip = ((await headers()).get('x-forwarded-for') || 'local').split(',')[0].trim();
        if (!searchAllowed(ip)) dates = { error: 'Too many searches. Please wait a few minutes and try again.' };
    }
    const searched = dates && !('error' in dates) ? dates : null;
    const results: Record<string, StayResult> = searched ? await searchGroups(area, searched.checkIn, searched.checkOut) : {};
    const free = searched ? groups.filter(g => results[g.slug]?.available) : groups;
    const notFree = searched ? groups.filter(g => !results[g.slug]?.available) : [];
    const cheapestFirst = (a: typeof groups[number], b: typeof groups[number]) =>
        (results[a.slug]?.total ?? a.price) - (results[b.slug]?.total ?? b.price);

    // full for these dates: the closest dates each room is free for the same nights (owner, 18 Dec 2026)
    const nearest: Record<string, NearestFree | null> = searched && notFree.length
        ? await nearestFreeDates(area, searched.checkIn, searched.nights).catch(() => ({}))
        : {};
    const gap = (n: NearestFree | null | undefined) => (n && searched ? Math.abs(Date.parse(n.checkIn) - Date.parse(searched.checkIn)) : Infinity);
    const closestFirst = [...notFree].sort((a, b) => gap(nearest[a.slug]) - gap(nearest[b.slug]) || cheapestFirst(a, b));
    const best = closestFirst.map(g => nearest[g.slug]).find(Boolean) || null;
    // nothing free in the area picked: say which other areas have a room for these dates
    const elsewhere = searched && area && free.length === 0
        ? Object.entries(await searchGroups('', searched.checkIn, searched.checkOut).catch(() => ({} as Record<string, StayResult>)))
            .filter(([, r]) => r.available).map(([slug]) => all.find(g => g.slug === slug)?.area).filter((a): a is string => !!a && a !== area)
        : [];
    const otherAreas = [...new Set(elsewhere)];

    // the map: one circle per area we have rooms in; a click shows that area (dates kept)
    const keep = searched ? `&in=${searched.checkIn}&out=${searched.checkOut}` : '';
    const mapAreas = areas.flatMap(a => {
        const info = areaInfo(a);
        if (!info) return [];
        const gs = all.filter(g => g.area === a);
        const from = Math.min(...gs.map(g => g.price));
        return [{ key: a, name: info.name, at: info.at, radius: info.radius, label: `${a} · from ₦${from.toLocaleString()}`, href: `/rooms?area=${encodeURIComponent(a)}${keep}` }];
    });
    const cardDates = searched ? { in: searched.checkIn, out: searched.checkOut, nights: searched.nights } : undefined;
    const chip = (label: string, href: string, on: boolean) => (
        <Link key={label} href={href} scroll={false}
            className={`rounded-full border px-3.5 py-1.5 text-[13.5px] font-medium transition-colors ${on ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400'}`}>
            {label}
        </Link>
    );

    return (
        <>
            <Header />
            <main className="page-enter min-h-[100dvh] bg-[#fafaf8] pt-[76px] pb-24">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-10">
                    <h1 className="text-[28px] sm:text-4xl font-bold tracking-tight text-gray-900">
                        {searched ? `Rooms for ${fmt(searched.checkIn)} – ${fmt(searched.checkOut)}` : 'Choose your room'}
                    </h1>
                    <p className="mt-2 max-w-xl text-[15px] text-gray-600">
                        {searched
                            ? `${searched.nights} night${searched.nights === 1 ? '' : 's'}${area ? ` in ${area}` : ''}. Prices are for your whole stay.`
                            : 'Every room in a group is the same room type: same furniture, same finish, same price. Search your dates to see what is free.'}
                    </p>

                    <div className="mt-5 max-w-3xl">
                        <StaySearch key={`${area}|${one(sp.in)}|${one(sp.out)}`} areas={areas} area={area}
                            checkIn={searched?.checkIn || ''} checkOut={searched?.checkOut || ''} />
                    </div>
                    {dates && 'error' in dates && (
                        <p className="mt-3 inline-block rounded-xl bg-amber-50 px-4 py-2 text-[14px] text-amber-900">{dates.error}</p>
                    )}

                    <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_400px]">
                        <div>
                            {areas.length > 1 && (
                                <div className="flex flex-wrap gap-2">
                                    {chip('All areas', `/rooms${keep ? `?${keep.slice(1)}` : ''}`, !area)}
                                    {areas.map(a => chip(a, `/rooms?area=${encodeURIComponent(a)}${keep}`, area === a))}
                                </div>
                            )}

                            {searched ? (
                                <>
                                    <section className="mt-6">
                                        <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-gray-500">
                                            {free.length ? `${free.length} room type${free.length === 1 ? '' : 's'} free for your dates` : 'Nothing free for those dates'}
                                        </h2>
                                        {free.length > 0 ? (
                                            <div className="mt-3 grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3">
                                                {[...free].sort(cheapestFirst).map(g => <GroupCard key={g.slug} group={g} stay={results[g.slug]} dates={cardDates} />)}
                                            </div>
                                        ) : (
                                            <div className="mt-3 max-w-xl space-y-3">
                                                {best ? (
                                                    <>
                                                        <p className="text-[15px] text-gray-600">Every room is booked for those dates. The closest free dates for {searched.nights} night{searched.nights === 1 ? '' : 's'} are below: tap a room to book it.</p>
                                                        <Link href={`/rooms?${area ? `area=${encodeURIComponent(area)}&` : ''}in=${best.checkIn}&out=${best.checkOut}`} scroll={false}
                                                            className="inline-flex items-center gap-2 rounded-full bg-gray-900 px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-gray-800">
                                                            See every room free {dateRange(best.checkIn, best.checkOut)} →
                                                        </Link>
                                                    </>
                                                ) : (
                                                    <p className="text-[15px] text-gray-600">Try other dates{area ? ' or another area' : ''}, or message us on WhatsApp: we may be able to split your stay across two rooms.</p>
                                                )}
                                                {otherAreas.length > 0 && (
                                                    <p className="text-[14px] text-gray-600">Free for your dates in another area:{' '}
                                                        {otherAreas.map((a, i) => (
                                                            <span key={a}>{i ? ', ' : ''}<Link href={`/rooms?area=${encodeURIComponent(a)}&in=${searched.checkIn}&out=${searched.checkOut}`} className="font-semibold text-green-700 underline">{a}</Link></span>
                                                        ))}
                                                    </p>
                                                )}
                                            </div>
                                        )}
                                    </section>
                                    {notFree.length > 0 && (
                                        <section className="mt-9">
                                            <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-gray-500">{free.length ? 'Full for your dates' : 'Closest free dates'}</h2>
                                            {free.length > 0 && best && <p className="mt-1 text-[13px] text-gray-500">Each card shows the closest dates that room is free. Tap it to book those dates.</p>}
                                            <div className="mt-3 grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3">
                                                {closestFirst.map(g => <GroupCard key={g.slug} group={g} stay={results[g.slug]} dates={cardDates} next={nearest[g.slug]} />)}
                                            </div>
                                        </section>
                                    )}
                                </>
                            ) : (
                                (area ? [area] : areas).map(a => {
                                    const info = areaInfo(a);
                                    const line = info && distanceLine(info);
                                    return (
                                        <section key={a} className="mt-7">
                                            <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-gray-500">{a}</h2>
                                            {line && <p className="mt-0.5 text-[13px] text-gray-500">{line.charAt(0).toUpperCase() + line.slice(1)}</p>}
                                            <div className="mt-3 grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3">
                                                {groups.filter(g => g.area === a).map(g => <GroupCard key={g.slug} group={g} />)}
                                            </div>
                                        </section>
                                    );
                                })
                            )}
                            {all.length === 0 && <p className="mt-10 text-gray-500">No rooms are on the website right now. Call or WhatsApp us to book.</p>}
                        </div>

                        {mapAreas.length > 0 && (
                            <aside className="lg:sticky lg:top-[84px] h-fit">
                                <AreaMapLazy areas={mapAreas} selected={area || null} height={300} />
                                <ul className="mt-3 space-y-1.5 text-[13px] text-gray-600">
                                    {mapAreas.map(m => {
                                        const info = areaInfo(m.key)!;
                                        return (
                                            <li key={m.key}><b className="text-gray-900">{m.key}</b>: {[distanceLine(info), distanceLine(info, 'wuse2')].filter(Boolean).join(', ')}</li>
                                        );
                                    })}
                                </ul>
                                <p className="mt-2 text-[12px] text-gray-400">Circles show the neighbourhood. Times are by car in normal traffic. We send the exact address as soon as you book.</p>
                            </aside>
                        )}
                    </div>
                </div>
            </main>
            <Footer />
        </>
    );
}
