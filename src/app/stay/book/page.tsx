import type { Metadata } from 'next';
import StayPage from '../StayPage';

// Split test version B: pick dates and a room, then pay here (Meta event: Purchase). See StayPage.tsx.
export const revalidate = 60;
export const metadata: Metadata = {
    title: 'Affordable rooms in Abuja, no caution fee',
    description: 'Private studios and single rooms in Abuja. No caution fee, no hidden charges. Pick your dates and book online.',
    robots: { index: false, follow: false },
};

export default function Page() {
    return <StayPage mode="book" />;
}
