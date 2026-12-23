import StayPage from './stay/StayPage';

// THE HOME PAGE (owner, 22 Dec 2026: "it shouldn't be just the LP page, let's make [it] the original page,
// just the booking one, since that's what we're testing"): 9jarooms.com is now the pay-online page that was
// at /lp: the website rooms, dates first, pay here through Paystack (Meta event: Purchase). It keeps the
// site's own menu and footer. /lp now opens this page (next.config.ts), so ads already pointing there still
// work. The WhatsApp version is still at /stay for the WhatsApp ads.
export const revalidate = 60;

export default function HomePage() {
    return <StayPage mode="book" only="web" site tag={{ page: 'home', ref: 'WEB-B' }} />;
}
