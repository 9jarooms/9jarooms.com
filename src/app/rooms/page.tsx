import type { Metadata } from 'next';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import GroupCard from '@/components/GroupCard';
import { loadGroups } from '@/lib/groups';

export const revalidate = 300;

export const metadata: Metadata = {
    title: 'Choose your room',
    description: 'Affordable studios and rooms in Garki, Kaura, Wuye and Wuse 2. Pick your room type, choose your dates and book online.',
    alternates: { canonical: '/rooms' },
};

export default async function RoomsPage() {
    const groups = await loadGroups();
    const areas = [...new Set(groups.map(g => g.area))];
    return (
        <>
            <Header />
            <main className="page-enter min-h-[100dvh] bg-[#fafaf8] pt-[76px] pb-24">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-10">
                    <h1 className="text-[28px] sm:text-4xl font-bold tracking-tight text-gray-900">Choose your room</h1>
                    <p className="mt-2 max-w-xl text-[15px] text-gray-600">Every room in a group is the same room type: same furniture, same finish, same price. Pick one, choose your dates and book online.</p>
                    {areas.map(area => (
                        <section key={area} className="mt-9">
                            <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-gray-500">{area}</h2>
                            <div className="mt-3 grid grid-cols-2 gap-3 sm:gap-5 md:grid-cols-3 lg:grid-cols-4">
                                {groups.filter(g => g.area === area).map(g => <GroupCard key={g.slug} group={g} />)}
                            </div>
                        </section>
                    ))}
                    {groups.length === 0 && <p className="mt-10 text-gray-500">No rooms are on the website right now. Call or WhatsApp us to book.</p>}
                </div>
            </main>
            <Footer />
        </>
    );
}
