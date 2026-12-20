// The email a guest gets the moment they pay (owner decision, 18 Dec 2026): their room, the full
// address, the caretaker to call for directions, the check-in and check-out times, and the house rules.
// Pure: it builds the page from what it is given, so it can be shown and tested without sending anything.
import { cleanTypeName, publicArea, publicPropertyName } from '@/lib/public-names';

export type Caretaker = { name: string; phone: string };

type Reader = { from: (t: string) => any };

// Who a guest of this listing calls. Kept in site_settings ("caretaker_contacts": { byProperty, byArea }),
// because the caretakers table holds shared logins, not the people. Falls back to the office line.
// The console's Property info page reads the same contacts, so staff see exactly what guests get.
export type CaretakerContacts = { byProperty: Record<string, Caretaker>; byArea: Record<string, Caretaker>; office: string | null; raw: Record<string, any> };

export async function readCaretakerContacts(db: Reader): Promise<CaretakerContacts> {
    const { data, error } = await db.from('site_settings').select('key, value').in('key', ['caretaker_contacts', 'contact_whatsapp', 'contact_phone']);
    if (error) throw new Error(error.message);
    const rows: Record<string, any> = Object.fromEntries(((data || []) as any[]).map(r => [r.key, r.value]));
    const c = rows.caretaker_contacts && typeof rows.caretaker_contacts === 'object' ? rows.caretaker_contacts : {};
    const office = [rows.contact_whatsapp, rows.contact_phone].map(v => (typeof v === 'string' ? v : '')).find(v => digits(v).length >= 10) || null;
    return { byProperty: c.byProperty || {}, byArea: c.byArea || {}, office, raw: c };
}

// from: 'property' = set for this listing, 'area' = the area's caretaker, 'office' = nobody set, the office line
export function pickCaretaker(c: CaretakerContacts, property: { id?: string | null; area?: string | null } | null | undefined): (Caretaker & { from: 'property' | 'area' | 'office' }) | null {
    const area = (property?.area || '').trim().toLowerCase();
    const own = property?.id ? c.byProperty[property.id] : undefined;
    const byArea = Object.entries(c.byArea).find(([k]) => k.trim().toLowerCase() === area)?.[1];
    for (const [hit, from] of [[own, 'property'], [byArea, 'area']] as const) {
        if (hit?.phone && digits(hit.phone).length >= 10) return { name: String(hit.name || 'your caretaker').trim(), phone: String(hit.phone), from };
    }
    return c.office ? { name: '9jaRooms', phone: c.office, from: 'office' } : null;
}

export async function caretakerFor(db: Reader, property: { id?: string | null; area?: string | null } | null | undefined): Promise<Caretaker | null> {
    try {
        const hit = pickCaretaker(await readCaretakerContacts(db), property);
        return hit ? { name: hit.name, phone: hit.phone } : null;
    } catch {
        return null;
    }
}

// What every room asks of a guest. A listing with its own house rules shows those instead.
export const STANDARD_RULES = [
    'No smoking inside the room.',
    'No parties or loud music. Quiet hours are after 10 PM.',
    'Only the guests on this booking stay overnight.',
    'Keep the room tidy. Damage or missing items will be charged.',
    'Switch off the AC and lights when you go out.',
];

const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '');
// 07047749800 -> 2347047749800 (for tel: and wa.me), and "0704 774 9800" to read
const intl = (s: string) => { const d = digits(s); return d.startsWith('234') ? d : d.startsWith('0') ? `234${d.slice(1)}` : d; };
const readable = (s: string) => { const d = digits(s); const l = d.startsWith('234') ? `0${d.slice(3)}` : d; return l.length === 11 ? `${l.slice(0, 4)} ${l.slice(4, 7)} ${l.slice(7)}` : l; };

function esc(s: unknown) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}
const naira = (n: number | string | null | undefined) => '₦' + Math.round(Number(n || 0)).toLocaleString('en-NG');
// "Sun, 20 Dec": short, so the date and time fit on one line of a phone
const fmtShort = (d: string) => {
    const day = new Date(d + 'T00:00:00');
    const nextYear = day.getFullYear() !== new Date().getFullYear();   // a stay in another year says which
    return day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(nextYear ? { year: 'numeric' } : {}) });
};

// What the map app is asked to find: the full address, with the city when the address leaves it out.
function mapQuery(address: string, city: string) {
    return address.toLowerCase().includes(city.toLowerCase()) ? address : `${address}, ${city}`;
}

// BUILT TO SURVIVE EVERY MAIL APP (owner, 18 Dec 2026: in the Yahoo app on an iPhone, every bold
// word and heading came out huge). Yahoo gives its own giant size to bold text and headings that do
// not carry a size of their own. So: a complete page (doctype, viewport, light colour scheme), tables
// for layout, NO h1-h6, strong or b tags, and every piece of text carries its own font size, weight,
// line height and colour. A test checks that nothing bold is left without a size. The logo is a
// transparent mark (a white-background logo shows as a white block on a dark screen) and the
// brand name is real text, so the email still reads with images turned off.
export function guestEmailHtml(booking: any, caretaker: Caretaker | null, site = 'https://www.9jarooms.com'): string {
    const p = booking.property || {};
    const area = publicArea(p.area);
    const place = publicPropertyName(p);                                  // "Area 2 Garki", never the street
    const unit = String(booking.room?.unit_code || booking.room?.name || '').trim();
    // some rooms are a type of their own, named by their unit ("ST1"): that is a unit, not a kind of room
    const typeName = cleanTypeName(booking.room_type?.name, area);
    const type = typeName.toLowerCase() === unit.toLowerCase() ? '' : typeName;
    const room = [type, unit].filter(Boolean).join(' · ');
    const title = type && area ? `${type} in ${area}` : place;
    const cin = String(p.check_in_time || '2:00 PM'), cout = String(p.check_out_time || '11:00 AM');
    const nights = Number(booking.nights) || Math.round((Date.parse(booking.check_out) - Date.parse(booking.check_in)) / 86400000) || 0;
    const address = String(p.address || '').trim();
    const city = String(p.city || 'Abuja').trim();
    const person = caretaker && caretaker.name !== '9jaRooms' ? caretaker.name : null;   // a named caretaker, or the office line
    const who = person || 'us';
    const rules = String(p.house_rules || '').trim();
    const arrival = String(p.check_in_instructions || '').trim();
    const first = String(booking.guest_name || '').trim().split(/\s+/)[0] || 'there';
    // images always from the www address: the bare domain answers with a redirect some mail apps do not follow
    const img = 'https://www.9jarooms.com';

    const FONT = "font-family:Helvetica,Arial,sans-serif;mso-line-height-rule:exactly";
    // one style for every piece of text: size, weight, line height and colour always written out
    // sizes one step down from the first rebuild (owner, 18 Dec 2026: "still a bit too big for me")
    const SMALLER: Record<number, number> = { 20: 17, 18: 15, 17: 15, 16: 14, 15: 13, 14: 13, 13: 12, 12: 11, 11: 10 };
    const t = (size: number, weight: number, color: string, extra = '') => {
        const px = SMALLER[size] ?? size;
        return `${FONT};font-size:${px}px;line-height:${Math.round(px * 1.45)}px;font-weight:${weight};color:${color};${extra}`;
    };
    const bold = (text: string, size = 14, color = '#111827') => `<span style="${t(size, 700, color)}">${text}</span>`;
    const label = (text: string) => `<p style="margin:0 0 6px;${t(11, 700, '#6b7280', 'letter-spacing:1px;text-transform:uppercase;')}">${text}</p>`;
    const btn = (href: string, bg: string, fg: string, border: string, text: string) =>
        `<td style="padding:0 8px 0 0"><a href="${href}" target="_blank" style="display:inline-block;background-color:${bg};border:1px solid ${border};border-radius:8px;padding:8px 14px;text-decoration:none;${t(14, 700, fg)}">${text}</a></td>`;
    const row = (k: string, v: string, last = false) =>
        `<tr><td valign="top" style="padding:9px 12px 9px 0;${last ? '' : 'border-bottom:1px solid #eef0f2;'}width:36%;${t(13, 400, '#6b7280')}">${k}</td>`
        + `<td valign="top" align="right" style="padding:9px 0;${last ? '' : 'border-bottom:1px solid #eef0f2;'}${t(14, 700, '#111827', 'word-break:break-word;')}">${v}</td></tr>`;
    const soft = (text: string) => `<br/><span style="${t(12, 400, '#6b7280')}">${text}</span>`;
    const bullet = (text: string) =>
        `<tr><td valign="top" width="14" style="padding:0 0 6px;${t(13, 400, '#9ca3af')}">&#8226;</td><td valign="top" style="padding:0 0 6px;${t(13, 400, '#4b5563')}">${text}</td></tr>`;
    const bullets = (items: string[]) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items.map(bullet).join('')}</table>`;
    const block = (inner: string) =>
        `<tr><td style="padding:16px 0 0">${inner}</td></tr>`;
    const paid = `${naira(booking.paid_so_far ?? booking.total_amount)}${nights ? soft(`${nights} night${nights === 1 ? '' : 's'}`) : ''}`;
    const maps = address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery(address, city))}` : '';
    const extended = !!booking.extension;
    const extendLink = `${site}/extend?ref=${encodeURIComponent(String(booking.paystack_reference || ''))}`;
    const preheader = `${fmtShort(booking.check_in)} to ${fmtShort(booking.check_out)}${address ? ` · ${address}` : ''}${caretaker ? ` · ${caretaker.name} ${readable(caretaker.phone)}` : ''}`;

    return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${booking.extension ? 'Your 9jaRooms stay is extended' : 'Your 9jaRooms booking is confirmed'}</title>
</head>
<body style="margin:0;padding:0;width:100%;background-color:#f3f4f6;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;text-size-adjust:100%">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#f3f4f6">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f4f6" style="background-color:#f3f4f6">
<tr><td align="center" style="padding:20px 12px 28px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px">

  <tr><td style="padding:0 4px 14px">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td valign="middle" style="padding:0 8px 0 0"><img src="${img}/email/mark.png" width="22" height="22" alt="" style="display:block;width:22px;height:22px;border:0"/></td>
      <td valign="middle" style="${t(18, 700, '#111827')}">9jaRooms</td>
    </tr></table>
  </td></tr>

  <tr><td bgcolor="#ffffff" style="background-color:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:18px 16px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">

      <tr><td style="padding:0">
        ${extended
            ? `<p style="margin:0 0 6px;${t(20, 700, '#111827')}">Your stay is extended</p>
        <p style="margin:0;${t(14, 400, '#4b5563')}">Hi ${esc(first)}, you are staying on${unit ? ` in Room ${esc(unit)}` : ''} until ${bold(esc(fmtShort(booking.check_out)))}. The extra nights are paid for. Everything you need is below.</p>`
            : `<p style="margin:0 0 6px;${t(20, 700, '#111827')}">Your booking is confirmed</p>
        <p style="margin:0;${t(14, 400, '#4b5563')}">Hi ${esc(first)}, your room in ${bold(esc(area || place))} is booked and paid for. Everything you need is below.</p>`}
      </td></tr>

      ${booking.paystack_reference ? block(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f6f7f8" style="background-color:#f6f7f8;border-radius:10px"><tr><td style="padding:12px 14px">
        ${label('Booking reference')}
        <p style="margin:0;${t(20, 700, '#111827', 'letter-spacing:1px;word-break:break-all;')}">${esc(booking.paystack_reference)}</p>
        <p style="margin:4px 0 0;${t(12, 400, '#6b7280')}">Keep this. You need it to extend your stay or if you contact us.</p>
      </td></tr></table>`) : ''}

      ${block(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f0faf3" style="background-color:#f0faf3;border:2px solid #008737;border-radius:10px"><tr><td style="padding:12px 14px">
        ${label('Address')}
        ${address
            ? `<p style="margin:0 0 4px;${t(17, 700, '#111827')}">${esc(address)}, ${esc(city)}</p>
        <p style="margin:0 0 12px;${t(13, 400, '#4b5563')}">${esc(title)}${unit ? ` · Room ${esc(unit)}` : ''}</p>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${btn(maps, '#008737', '#ffffff', '#008737', 'Open in Maps')}</tr></table>`
            : `<p style="margin:0 0 4px;${t(15, 700, '#111827')}">${esc(title)}</p>
        <p style="margin:0;${t(13, 400, '#4b5563')}">We will send you the exact address on WhatsApp shortly${person ? `, or call ${esc(person)} below` : ''}.</p>`}
      </td></tr></table>`)}

      ${caretaker ? block(`${label(person ? 'Your caretaker' : 'Contact us')}
        <p style="margin:0 0 2px;${t(16, 700, '#111827')}">${esc(caretaker.name)} · ${esc(readable(caretaker.phone))}</p>
        <p style="margin:0 0 12px;${t(13, 400, '#4b5563')}">${extended ? `Call or WhatsApp ${esc(who)} if you need anything during your stay.` : `Call or WhatsApp ${esc(who)} when you are on your way, or for directions.${person ? ` ${esc(person)} will meet you with the keys.` : ''}`}</p>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${btn(`tel:+${intl(caretaker.phone)}`, '#111827', '#ffffff', '#111827', 'Call')}${btn(`https://wa.me/${intl(caretaker.phone)}`, '#ffffff', '#0b7a3a', '#b7e4c7', 'WhatsApp')}</tr></table>`) : ''}

      ${block(`${label('Your stay')}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          ${extended ? row('Extra nights from', fmtShort(booking.check_in)) : row('Check-in', `${fmtShort(booking.check_in)}${soft(`from ${esc(cin)}`)}`)}
          ${row(extended ? 'New check-out' : 'Check-out', `${fmtShort(booking.check_out)}${soft(`by ${esc(cout)}`)}`)}
          ${room ? row('Room', esc(room)) : ''}
          ${row('Paid', paid, true)}

        </table>`)}

      ${extended ? block(`${label('Before you leave')}
        ${bullets([
            `Your new check-out is ${bold(esc(fmtShort(booking.check_out)), 13)} by ${bold(esc(cout), 13)}. Hand the keys back to the caretaker.`,
            'Leaving later? Ask first. It may cost extra.',
        ])}`) : block(`${label('Before you arrive')}
        ${bullets([
            `Check-in is from ${bold(esc(cin), 13)}. Message ${esc(who)} before you set off.`,
            `Check-out is by ${bold(esc(cout), 13)}. Hand the keys back to the caretaker.`,
            'Arriving early or leaving late? Ask first. It may cost extra.',
        ])}
        ${arrival ? `<p style="margin:4px 0 0;${t(13, 400, '#374151', 'white-space:pre-line;')}">${esc(arrival)}</p>` : ''}`)}

      ${block(`${label('House rules')}
        ${rules
            ? `<p style="margin:0;${t(13, 400, '#4b5563', 'white-space:pre-line;')}">${esc(rules)}</p>`
            : bullets(STANDARD_RULES.map(esc))}`)}

      ${booking.paystack_reference ? block(`${label('Want to stay longer?')}
        <p style="margin:0 0 12px;${t(13, 400, '#4b5563')}">Extend your stay online with your reference and phone number. If your room is free, it is yours for the extra nights as soon as you pay.</p>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${btn(extendLink, '#ffffff', '#0b7a3a', '#b7e4c7', 'Extend my stay')}</tr></table>`) : ''}

      ${extended ? '' : block(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f6f7f8" style="background-color:#f6f7f8;border-radius:8px"><tr><td style="padding:12px 14px;${t(13, 400, '#4b5563')}">
        ${bold('Not happy with your room?', 13)} Tell us within 1 hour of arriving and we will move you to another room of the same kind if one is free, or refund you.
      </td></tr></table>`)}

    </table>
  </td></tr>

  <tr><td align="center" style="padding:16px 8px 0;${t(12, 400, '#6b7280')}">
    Need help? Reply to this email${caretaker ? `, or call ${esc(person ? 'your caretaker' : 'us')}` : ''}.<br/>
    <a href="${site}/terms" target="_blank" style="${t(12, 400, '#0b7a3a', 'text-decoration:underline;')}">Booking terms</a> <span style="${t(12, 400, '#9ca3af')}">· &copy; ${new Date().getFullYear()} 9jaRooms</span>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}

// The same email as plain text: mail apps that will not show the design, and spam filters, read this.
export function guestEmailText(booking: any, caretaker: Caretaker | null, site = 'https://www.9jarooms.com'): string {
    const p = booking.property || {};
    const area = publicArea(p.area);
    const place = publicPropertyName(p);
    const unit = String(booking.room?.unit_code || booking.room?.name || '').trim();
    const address = String(p.address || '').trim();
    const city = String(p.city || 'Abuja').trim();
    const cin = String(p.check_in_time || '2:00 PM'), cout = String(p.check_out_time || '11:00 AM');
    const first = String(booking.guest_name || '').trim().split(/\s+/)[0] || 'there';
    const person = caretaker && caretaker.name !== '9jaRooms' ? caretaker.name : null;
    const rules = String(p.house_rules || '').trim();
    return [
        booking.extension ? `Hi ${first}, your stay is extended: you are staying on${unit ? ` in Room ${unit}` : ''} until ${fmtShort(booking.check_out)}. The extra nights are paid for.` : `Hi ${first}, your room in ${area || place} is booked and paid for.`,
        '',
        booking.paystack_reference ? `BOOKING REFERENCE: ${booking.paystack_reference}\nKeep this. You need it to extend your stay or if you contact us.\n` : '',
        'ADDRESS',
        address ? `${address}, ${city}` : 'We will send you the exact address on WhatsApp shortly.',
        unit ? `Room ${unit}` : '',
        address ? `Map: https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery(address, city))}` : '',
        '',
        caretaker ? `${person ? 'YOUR CARETAKER' : 'CONTACT US'}\n${caretaker.name} · ${readable(caretaker.phone)}\nWhatsApp: https://wa.me/${intl(caretaker.phone)}\n` : '',
        'YOUR STAY',
        booking.extension ? `Extra nights from: ${fmtShort(booking.check_in)}` : `Check-in: ${fmtShort(booking.check_in)}, from ${cin}`,
        `${booking.extension ? 'New check-out' : 'Check-out'}: ${fmtShort(booking.check_out)}, by ${cout}`,
        `Paid: ${naira(booking.paid_so_far ?? booking.total_amount)}`,
        '',
        'HOUSE RULES',
        ...(rules ? [rules] : STANDARD_RULES.map(r => `- ${r}`)),
        '',
        booking.paystack_reference ? `Want to stay longer? Extend your stay here: ${site}/extend?ref=${encodeURIComponent(String(booking.paystack_reference))}` : '',
        '',
        booking.extension ? '' : 'Not happy with your room? Tell us within 1 hour of arriving and we will move you to another room of the same kind if one is free, or refund you.',
        `Booking terms: ${site}/terms`,
    ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
}
