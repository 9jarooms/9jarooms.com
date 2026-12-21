import type { Metadata } from 'next';
import StayPage from '../stay/StayPage';

// THE PAY-ONLINE AD PAGE (owner, 20 Dec 2026: "the paid one will be on lp", "the lp should show the website
// rooms"): the same page as /stay, but it lists only the rooms that are on the website, and the guest
// picks dates and pays here through Paystack (Meta event: Purchase). Not linked from the site, not indexed.
// The 18 Dec studio sales page that was here is in git history before this commit.
export const revalidate = 60;
export const metadata: Metadata = {
    title: 'Affordable rooms in Abuja, no caution fee',
    description: 'Private studios and single rooms in Abuja. No caution fee, no hidden charges. Pick your dates and book online.',
    robots: { index: false, follow: false },
};

export default function Page() {
    return <StayPage mode="book" only="web" tag={{ page: 'lp', ref: 'LP-B' }} />;
}
