// Caretaker training: the eight lessons (video + written SOP) shown in /dashboard/training and /crm/training.
// Videos live in Supabase storage: public-assets/training/<file>.mp4 (+ .jpg poster), 720p, made by
// growth-team/output/creatives/9jarooms/caretaker-training. To change a lesson's words, edit it here.

const BASE = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/public-assets/training`;
const media = (file: string) => ({ video: `${BASE}/${file}.mp4`, poster: `${BASE}/${file}.jpg` });

export interface Lesson {
    n: string;
    slug: string;
    title: string;
    minutes: string;
    what: string;                       // one line: what this is for
    when: string;                       // when to use it
    steps: string[];
    tips?: string[];
    links: { label: string; href: string }[];
    video: string;
    poster: string;
}

export const GOLDEN_RULES = [
    { title: 'Never promise a room in chat', body: 'Check it in the app first. When the guest says yes, Hold it, then send the payment link. Website rooms: send a booking link.' },
    { title: 'Record money the moment you get it', body: 'Cash, transfer or POS: open the booking and tap Record payment. The balance and daily log update by themselves.' },
    { title: 'Check guests in and out on time', body: 'The website and the daily log only know a room is free once you tap Check out.' },
    { title: 'Block a room while it is cleaned or repaired', body: 'Then nobody can book it. Tap Mark as ready when it is done.' },
];

export const LESSONS: Lesson[] = [
    {
        n: '01', slug: 'today', title: 'Your Today screen', minutes: '0:42',
        what: 'Your home screen: tonight at a glance and every guest you need to act on today.',
        when: 'Open it first thing every morning and whenever a guest arrives or leaves.',
        steps: [
            'Pick your property at the top (or "All properties").',
            'Read the four boxes: free tonight, arriving, leaving, in house.',
            'Each guest has a card: call or WhatsApp them, or check them in with one tap.',
            'Units shows every room and what it is doing tonight. Tap a unit to book it or block it.',
            'Bookings lets you search any guest by name or phone number.',
        ],
        tips: ['The screen updates itself: when anyone books, pays or checks a guest out, you see it within a second. No need to refresh.', 'Arriving tomorrow and Leaving tomorrow show at the bottom: keep those rooms, and ask leavers if they will extend.'],
        links: [{ label: 'Open Today', href: '/dashboard' }, { label: 'Open Units', href: '/dashboard?tab=units' }, { label: 'Open Bookings', href: '/dashboard?tab=bookings' }],
        ...media('9JR-Training-01-your-today-screen'),
    },
    {
        n: '02', slug: 'find', title: 'Find a room and share it', minutes: '0:34',
        what: 'Answer "do you have a room from X to Y?" in seconds, and send the options to the guest.',
        when: 'Every time a guest asks about dates on WhatsApp or by phone.',
        steps: [
            'Open Find.',
            'Pick the check-in date, then the number of nights.',
            'Every free room shows up with its price per night and the total for the stay.',
            'Tap Send the list on WhatsApp to send every option and its price in one message. WhatsApp opens: pick the guest\'s chat and send.',
            'When they choose: tap Lock room, or Booking link if it is a website room. They pay on the link and the booking goes into your earnings.',
        ],
        tips: ['Sharing holds nothing. You can send options to many guests at once; the first to pay gets the room.', 'The video shows the old share buttons: follow the steps here.'],
        links: [{ label: 'Open Find', href: '/dashboard?tab=find' }],
        ...media('9JR-Training-02-find-a-room-and-share-it'),
    },
    {
        n: '03', slug: 'hold', title: 'Lock a unit while the guest pays', minutes: '0:52',
        what: 'Keep a room for a WhatsApp guest while they pay (you choose how long, up to an hour).',
        when: 'The moment a guest says "yes, I will take it".',
        steps: [
            'In Find, tap Lock room on the room they chose (the button was called Hold a unit in the video).',
            'The unit and dates are filled in. Add the guest name and WhatsApp number.',
            'Choose how long (15 min, 30 min, 1 hour or type the minutes), tap Lock unit, then Tell them on WhatsApp. The message has the account number and the time the lock ends.',
            'When the money shows in the account, check the amount and tap Payment received. Adding the bank reference or a photo of the receipt is optional. The booking is confirmed and counts for your commission.',
            'Card instead? Pick Paystack link: the guest pays the link and the booking confirms itself.',
            'Guest changed their mind? Open the booking and tap Release hold. If nobody pays, the room frees itself when the time is up.',
        ],
        tips: ['Only tap Payment received when you can SEE the money in the account. A screenshot from the guest is not proof.'],
        links: [{ label: 'Open Find', href: '/dashboard?tab=find' }],
        ...media('9JR-Training-03-hold-a-unit-and-send-the-pay-link'),
    },
    {
        n: '04', slug: 'book-now', title: 'Walk-in or transfer: Book now', minutes: '0:36',
        what: 'Record a guest who is at the door, or who has already paid you.',
        when: 'Walk-ins, phone bookings, and anyone who paid by cash, transfer or POS.',
        steps: [
            'Tap New booking (green button, bottom right).',
            'Choose Book now. Pick the unit, the check-in date and the number of nights.',
            'Add the guest name, phone number and how they found us. Stayed before? Type part of their name or number and tap them to fill both.',
            'Enter what they paid and how (cash, transfer, POS). Leave the price empty to use the standard rate, or type the price you agreed.',
            'Tap Create booking. They appear under Arriving today and the room is off the website.',
        ],
        links: [{ label: 'Open Today (New booking)', href: '/dashboard' }],
        ...media('9JR-Training-04-walk-in-or-transfer-book-now'),
    },
    {
        n: '05', slug: 'check-in-out', title: 'Check in, payments, check out', minutes: '0:31',
        what: 'Everything during a stay: arrival, money, extending, and leaving.',
        when: 'When a guest arrives, pays, wants to stay longer, or leaves.',
        steps: [
            'When the guest arrives, tap Check in on their card. They move to In house.',
            'Tap the guest any time to see the total, what they paid, and what they still owe.',
            'Money comes in? Tap Record payment, enter the amount and how they paid.',
            'Staying longer? Open Extend stay or change unit: add nights or move them to another room. Pick Standard price, or Agreed / discount and type the total they agreed to pay.',
            'When they leave, tap Check out. If they still owe, the app warns you first.',
        ],
        tips: ['Always check guests out when they leave. Until you do, the website thinks the room is taken.'],
        links: [{ label: 'Open Today', href: '/dashboard' }],
        ...media('9JR-Training-05-check-in-payments-check-out'),
    },
    {
        n: '06', slug: 'cleaning', title: 'Cleaning and maintenance', minutes: '0:26',
        what: 'Stop a room being booked while it is cleaned or repaired.',
        when: 'After every check-out, and whenever something needs fixing.',
        steps: [
            'Open Units and tap the room.',
            'Tap Block for cleaning today. For repairs, tap Block for maintenance and pick the dates.',
            'The room shows Cleaning and is off the website.',
            'When it is ready, open it again and tap Mark as ready. It is free and back on the website.',
        ],
        links: [{ label: 'Open Units', href: '/dashboard?tab=units' }],
        ...media('9JR-Training-06-cleaning-and-maintenance'),
    },
    {
        n: '07', slug: 'rooms', title: 'Group rooms, price and photos', minutes: '0:50',
        what: 'Put rooms that are the same in one group: one name, one price, one set of photos, one listing on the website.',
        when: 'Setting up a property, changing prices, adding photos, or putting rooms on the website.',
        steps: [
            'Open Rooms and pick the property. Every room is listed.',
            'Tap the rooms that are the same (for example 1A, 2A, 3A), then tap Group.',
            'Choose New group, type the name guests will see and the price per night (or add them to an existing group).',
            'Tap Group. Those rooms now share one listing. A room that is different stays on its own.',
            'Tap Photos & price on the group: add a few photos of one room, check the price, and switch Showing on the website on or off.',
            'When the property is ready, switch the property on at the top. Then guests can book it online.',
            'New room? Tap + Add rooms on the property, type the names (e.g. 9A, 9B, 9C), and put them in a group or give them a price.',
            'Room no longer used? Select it and tap the bin. Rooms with a current or upcoming booking cannot be removed until that stay is finished or moved.',
        ],
        tips: ['A guest books the group, and the app gives them whichever room in it is free. You never upload the same photos twice.'],
        links: [{ label: 'Open Rooms', href: '/dashboard/rooms' }],
        ...media('9JR-Training-07-group-rooms-price-and-photos'),
    },
    {
        n: '08', slug: 'daily-log', title: 'The daily log', minutes: '0:34',
        what: 'The occupancy sheet, written automatically from what you record in the app.',
        when: 'Every morning, for the team report, and whenever you need to know who owes what.',
        steps: [
            'Open Daily log. Today\'s sheet shows every unit, the guest, rate, dates, nights, total, paid and balance.',
            'Use the arrows (or the date box) to see any other day.',
            'Scroll down for future bookings and guests who still owe money.',
            'Tap Print / PDF to save it or share it with the team.',
        ],
        tips: ['Nobody types the log any more. If something is wrong in it, fix the booking (check in, payment, check out) and the log follows.'],
        links: [{ label: 'Open Daily log', href: '/dashboard/log' }],
        ...media('9JR-Training-08-the-daily-log'),
    },
];

export const FAQ = [
    { q: 'The guest paid after the lock ran out.', a: 'If the room is still free, the booking confirms itself. If someone else took it, you get a message: call the guest and offer another room or a refund.' },
    { q: 'A room shows taken, but it is empty.', a: 'Someone did not check the last guest out. Open the booking and tap Check out.' },
    { q: 'The guest wants to pay part now and the rest later.', a: 'Book or hold as normal, then Record payment for what they paid. The balance shows on their card and in the daily log until it is paid.' },
    { q: 'I need to move a guest to another room.', a: 'Open their booking, Extend stay or change unit, pick the new unit, Save.' },
    { q: 'How do I book a website room?', a: 'On Today, tap Make a booking link. Pick the room, pick the dates, tap Confirm, then send the link to the guest. They pay on the website, the booking appears in the app and the commission is yours. If the room is taken, or another guest is paying for it, the app will not make a link.' },
    { q: 'How do I earn commission?', a: 'Take the booking in the app (Book now, Hold + pay link, or a booking link for a website room) while signed in with your own username. You earn 1.5% of the whole stay once the guest has paid in full. See it any time under Earnings.' },
    { q: 'I forgot my password.', a: 'Ask an admin: they set a new one for you in Settings. Never share your username: bookings you take are counted to it.' },
];
