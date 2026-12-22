// Limits on what a booking or a calendar request may ask for (audit 9 Dec, A1-01 / A1-02).
// Checked on the raw strings BEFORE any list of nights is built, so a huge range can never
// make the server build millions of dates.

export const ONLINE_MAX_NIGHTS = 120;    // as long as the calendar reads (was 14 until 22 Dec 2026: the owner opened long stays online, at the monthly price)
export const STAFF_MAX_NIGHTS = 365;     // staff can enter up to a year
export const CALENDAR_DAYS = 120;        // how far ahead the public calendars read
export const MAX_RANGE_NIGHTS = 400;     // the most any public availability request may span

// Website guests book from TOMORROW (owner, 22 Dec 2026). Someone who needs a room today is sent to
// WhatsApp, where the team checks which rooms are really free. "Today" is always the Lagos date.
export const SAME_DAY_MESSAGE = 'We do not take same-day bookings online. For a room today, message us on WhatsApp and we will check what is free.';

// The version of the booking terms a guest agrees to when they pay; bump it when the text changes.
export const TERMS_VERSION = '2026-12-14';

const ISO = /^\d{4}-\d{2}-\d{2}$/;

// A real calendar date written YYYY-MM-DD (2026-02-30 and 9999-99-99 are refused).
export function validDate(s: unknown): s is string {
    if (typeof s !== 'string' || !ISO.test(s)) return false;
    const [y, m, d] = s.split('-').map(Number);
    if (y < 2000 || y > 2100) return false;
    return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) === s;
}

const dayNumber = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86_400_000; };

// Nights between two valid dates (check-out minus check-in), by arithmetic only.
export function nightsBetween(checkIn: string, checkOut: string) {
    return Math.round(dayNumber(checkOut) - dayNumber(checkIn));
}

// Checks a stay's dates; returns an error for the guest, or the number of nights.
export function checkStayDates(checkIn: unknown, checkOut: unknown, maxNights: number, longMessage?: string): { error: string } | { nights: number } {
    if (!validDate(checkIn) || !validDate(checkOut)) return { error: 'Dates must be YYYY-MM-DD' };
    const nights = nightsBetween(checkIn, checkOut);
    if (nights <= 0) return { error: 'Check-out must be after check-in' };
    if (nights > maxNights) return { error: longMessage || `A stay can be at most ${maxNights} nights.` };
    return { nights };
}

export function addDays(iso: string, days: number) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// A Nigerian or international phone number with at least 10 digits.
export function phoneDigits(s: unknown) {
    const digits = String(s ?? '').replace(/\D/g, '');
    return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

// Common email typos guests make on a phone keyboard: the domain they most likely meant.
const DOMAIN_FIXES: Record<string, string> = {
    'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gnail.com': 'gmail.com',
    'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.om': 'gmail.com', 'gmaill.com': 'gmail.com',
    'yahooo.com': 'yahoo.com', 'yaho.com': 'yahoo.com', 'yahoo.co': 'yahoo.com', 'yahoo.con': 'yahoo.com', 'yhoo.com': 'yahoo.com',
    'hotmal.com': 'hotmail.com', 'hotmail.co': 'hotmail.com', 'hotmial.com': 'hotmail.com', 'outlok.com': 'outlook.com', 'outlook.co': 'outlook.com',
    'icloud.co': 'icloud.com', 'iclod.com': 'icloud.com',
};
export function emailSuggestion(email: string): string | null {
    const at = email.trim().toLowerCase().lastIndexOf('@');
    if (at < 1) return null;
    const domain = email.trim().toLowerCase().slice(at + 1);
    const fix = DOMAIN_FIXES[domain];
    return fix ? `${email.trim().slice(0, at)}@${fix}` : null;
}

export interface DiscountRuleLite { min_nights: number; discount_percent?: number | null; discount_amount?: number | null; room_type_ids?: string[] | null }

// A rule can name the kinds of room it is for (room_type_ids). The owner gave the monthly price for the
// ₦35,000 studios only (22 Dec 2026), and their buildings also hold other kinds of room, so a rule that
// names kinds never touches another kind, or a booking whose kind is not known.
export function rulesFor(rules: unknown, roomTypeId?: string | null): DiscountRuleLite[] {
    if (!Array.isArray(rules)) return [];
    return (rules as DiscountRuleLite[]).filter(r => r && (!Array.isArray(r.room_type_ids) || !r.room_type_ids.length || (!!roomTypeId && r.room_type_ids.includes(roomTypeId))));
}

// The property's best long-stay rule for this many nights: the ONE rule the booking API charges and
// the pages show (audit B3-06).
export function applyDiscount(total: number, nights: number, rules: unknown, roomTypeId?: string | null): number {
    const mine = rulesFor(rules, roomTypeId);
    if (!mine.length) return total;
    const best = [...mine].sort((a, b) => b.min_nights - a.min_nights).find(r => nights >= r.min_nights);
    if (!best) return total;
    if (best.discount_percent) return Math.round(total * (1 - best.discount_percent / 100));
    if (best.discount_amount) return Math.max(0, total - best.discount_amount);
    return total;
}

// The long-stay price a guest is close to (owner, 22 Dec 2026: "push someone when they see they are close").
// From 10 nights before a rule starts: how many more nights it takes and what the longer stay costs,
// worked out with the same applyDiscount the booking API charges with.
export interface NearDeal { nights: number; more: number; total: number; now: number; perNight: number }
export function nearDeal(perNight: number, nights: number, rules: unknown): NearDeal | null {
    if (!Array.isArray(rules) || nights <= 0 || !(perNight > 0)) return null;
    const next = (rules as DiscountRuleLite[])
        .filter(r => (r.discount_percent || r.discount_amount) && r.min_nights > nights)
        .sort((a, b) => a.min_nights - b.min_nights)[0];
    if (!next || next.min_nights - nights > 10) return null;
    const total = applyDiscount(perNight * next.min_nights, next.min_nights, rules);
    const now = applyDiscount(perNight * nights, nights, rules);
    if (total >= perNight * next.min_nights) return null;   // a rule that takes nothing off is no deal
    return { nights: next.min_nights, more: next.min_nights - nights, total, now, perNight: Math.round(total / next.min_nights) };
}

// The rules the booking system really applies (a percentage or an amount off), as a page may show them.
export function appliedRules(rules: unknown, roomTypeId?: string | null): DiscountRuleLite[] {
    return rulesFor(rules, roomTypeId).filter(r => Number(r?.min_nights) > 0 && (Number(r.discount_percent) > 0 || Number(r.discount_amount) > 0))
        .map(r => ({ min_nights: Number(r.min_nights), ...(r.discount_percent ? { discount_percent: Number(r.discount_percent) } : { discount_amount: Number(r.discount_amount) }) }))
        .sort((a, b) => a.min_nights - b.min_nights);
}
