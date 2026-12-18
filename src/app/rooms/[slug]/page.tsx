import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import Header from '@/components/Header';
import { createAdminClient } from '@/lib/supabase/admin';
import { loadGroup, loadGroups, findOldGroup } from '@/lib/groups';
import GroupClient from './GroupClient';
import { onlineBookingOpen } from '@/lib/booking/quote';

export const revalidate = 60;

interface Props { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    const { slug } = await params;
    const g = (await loadGroups()).find(x => x.slug === slug);
    if (!g) return {};
    const title = `${g.title}, Abuja: ₦${g.price.toLocaleString()} a night`;
    const description = g.summary || `${g.title}. Affordable, clean and ready. Pick your dates and book in minutes.`;
    return {
        title, description,
        openGraph: { title, description, images: g.images[0] ? [{ url: g.images[0], alt: g.title }] : [] },
        alternates: { canonical: `/rooms/${slug}` },
    };
}

export default async function GroupPage({ params }: Props) {
    const { slug } = await params;
    const data = await loadGroup(slug);
    if (!data) {
        // a link from before the names changed still opens the same rooms
        const old = findOldGroup(await loadGroups(), slug);
        if (!old) notFound();
        permanentRedirect(`/rooms/${old.slug}`);
    }

    const db = createAdminClient();
    const { data: settings } = await db.from('site_settings').select('key, value').in('key', ['contact_phone', 'contact_whatsapp']);
    const online = await onlineBookingOpen(db);
    const s = Object.fromEntries((settings || []).map((r: any) => [r.key, typeof r.value === 'string' ? r.value : String(r.value ?? '')]));

    return (
        <>
            <Header />
            <GroupClient
                group={data.group}
                others={data.others.slice(0, 4)}
                fullNights={data.fullNights}
                roomNights={data.roomNights}
                contactPhone={s.contact_phone || '09067779344'}
                contactWhatsapp={s.contact_whatsapp || s.contact_phone || '09067779344'}
                online={online}
            />
        </>
    );
}
