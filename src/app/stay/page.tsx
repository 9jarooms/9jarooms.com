import type { Metadata } from 'next';
import StayPage from './StayPage';

// Split test version A: pick dates and a room, then WhatsApp (Meta event: Lead). See StayPage.tsx.
export const revalidate = 60;
export const metadata: Metadata = {
    title: 'Affordable rooms in Abuja, no caution fee',
    description: 'Private studios and single rooms in Abuja. No caution fee, no hidden charges. Pick your dates and send them to us on WhatsApp.',
    robots: { index: false, follow: false },
};

export default function Page() {
    return <StayPage mode="whatsapp" />;
}
