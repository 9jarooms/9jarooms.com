import StayPage from './stay/StayPage';

// THE HOME PAGE (owner, 20 Dec 2026): 9jarooms.com shows the same page as the /stay ad page: every room
// with real photos and prices, dates, and one tap to WhatsApp. It keeps the site's own menu and footer.
// The earlier home page (search box, featured rooms) is in git history before this commit; /rooms is unchanged.
export const revalidate = 60;

export default function HomePage() {
    return <StayPage mode="whatsapp" site />;
}
