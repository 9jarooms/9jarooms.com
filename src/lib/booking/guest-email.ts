// The email a guest gets the moment they pay (owner decision, 18 Dec 2026): their room, the full
// address, the caretaker to call for directions, the check-in and check-out times, and the house rules.
// Pure: it builds the page from what it is given, so it can be shown and tested without sending anything.
import { cleanTypeName, publicArea, publicPropertyName } from '@/lib/public-names';

export type Caretaker = { name: string; phone: string };

type Reader = { from: (t: string) => any };

// Who a guest of this listing calls. Kept in site_settings ("caretaker_contacts": { byProperty, byArea }),
// because the caretakers table holds shared logins, not the people. Falls back to the office line.
export async function caretakerFor(db: Reader, property: { id?: string | null; area?: string | null } | null | undefined): Promise<Caretaker | null> {
    try {
        const { data } = await db.from('site_settings').select('key, value').in('key', ['caretaker_contacts', 'contact_whatsapp', 'contact_phone']);
        const rows: Record<string, any> = Object.fromEntries(((data || []) as any[]).map(r => [r.key, r.value]));
        const c = rows.caretaker_contacts || {};
        const area = (property?.area || '').trim().toLowerCase();
        const byArea = Object.entries((c.byArea || {}) as Record<string, Caretaker>).find(([k]) => k.trim().toLowerCase() === area)?.[1];
        const hit = (property?.id && c.byProperty?.[property.id]) || byArea;
        if (hit?.phone && digits(hit.phone).length >= 10) return { name: String(hit.name || 'your caretaker').trim(), phone: String(hit.phone) };
        const office = [rows.contact_whatsapp, rows.contact_phone].map(v => (typeof v === 'string' ? v : '')).find(v => digits(v).length >= 10);
        return office ? { name: '9jaRooms', phone: office } : null;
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
function fmtDate(d: string) {
    return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
const naira = (n: number | string | null | undefined) => '₦' + Math.round(Number(n || 0)).toLocaleString('en-NG');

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
    const person = caretaker && caretaker.name !== '9jaRooms' ? caretaker.name : null;   // a named caretaker, or the office line
    const who = person || 'us';
    const rules = String(p.house_rules || '').trim();
    const arrival = String(p.check_in_instructions || '').trim();

    const tr = (k: string, v: string) => `<tr><td style="padding:7px 0;color:#6b7280">${k}</td><td style="padding:7px 0;font-weight:bold;text-align:right">${v}</td></tr>`;
    const h3 = (t: string) => `<h3 style="color:#111827;border-bottom:1px solid #e5e7eb;padding-bottom:8px;margin:0">${t}</h3>`;
    const btn = (href: string, bg: string, t: string) => `<a href="${href}" style="display:inline-block;background:${bg};color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:999px;margin:0 8px 8px 0">${t}</a>`;
    const list = (items: string[]) => `<ul style="margin:10px 0 0;padding-left:20px;font-size:14px;line-height:1.7">${items.map(i => `<li>${i}</li>`).join('')}</ul>`;

    return `
<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:600px;margin:0 auto;color:#374151;padding:24px 18px">
  <div style="text-align:center;margin-bottom:26px"><img src="${site}/WHITE.jpg" alt="9jaRooms" style="height:60px;width:auto"/></div>
  <h1 style="color:#008737;text-align:center;margin:0 0 22px;font-size:28px">Booking Confirmed!</h1>
  <p style="font-size:16px;margin:0 0 10px">Hi <strong>${esc(booking.guest_name)}</strong>,</p>
  <p style="font-size:16px;margin:0 0 4px">Your room is booked and paid for. We are excited to host you in <strong>${esc(area || place)}</strong>.</p>

  <div style="background:#f3f4f6;padding:20px 22px;border-radius:12px;margin:22px 0">
    <h3 style="margin:0 0 8px;color:#111827">Booking Details</h3>
    <table style="width:100%;border-collapse:collapse;font-size:15px">
      ${tr('Reference', esc(booking.paystack_reference))}
      ${room ? tr('Room', esc(room)) : ''}
      ${tr('Amount Paid', naira(booking.paid_so_far ?? booking.total_amount))}
      ${tr('Check-in', `${fmtDate(booking.check_in)}<br/><span style="font-weight:normal;color:#6b7280">from ${esc(cin)}</span>`)}
      ${tr('Check-out', `${fmtDate(booking.check_out)}<br/><span style="font-weight:normal;color:#6b7280">by ${esc(cout)}</span>`)}
      ${nights ? tr('Nights', String(nights)) : ''}
    </table>
  </div>

  <div style="margin-bottom:22px">
    ${h3('📍 Address')}
    <p style="margin:10px 0 0;line-height:1.55;font-size:15px"><strong>${esc(title)}</strong><br/>${address
        ? esc(address)
        : `We will send you the exact address on WhatsApp shortly${person ? `, or call ${esc(person)} below` : ''}.`}<br/>${esc([p.city || 'Abuja'].filter(Boolean).join(', '))}</p>
  </div>

  ${caretaker ? `<div style="margin-bottom:22px;background:#ecfdf3;border:1px solid #bbf7d0;border-radius:12px;padding:18px 20px">
    <h3 style="margin:0 0 6px;color:#111827">📞 ${person ? 'Your caretaker' : 'Contact us'}</h3>
    <p style="margin:0 0 4px;font-size:17px;font-weight:700;color:#111827">${esc(caretaker.name)} · ${esc(readable(caretaker.phone))}</p>
    <p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#374151">Call or WhatsApp ${esc(who)} for directions, your arrival time or any questions about the room.${person ? ` ${esc(person)} will meet you and hand you the keys.` : ''}</p>
    ${btn(`tel:+${intl(caretaker.phone)}`, '#008737', `Call ${esc(person || '9jaRooms')}`)}${btn(`https://wa.me/${intl(caretaker.phone)}`, '#25D366', `WhatsApp ${esc(person || '9jaRooms')}`)}
  </div>` : ''}

  <div style="margin-bottom:22px">
    ${h3('🔑 Check-in and check-out')}
    ${list([
        `Check-in is from <strong>${esc(cin)}</strong>. Message ${esc(who)} before you set off so someone is there to meet you.`,
        `Check-out is by <strong>${esc(cout)}</strong>. Hand the keys back to the caretaker.`,
        'Need to arrive early or leave late? Ask the caretaker first. It depends on the next guest and may cost extra.',
    ])}
    ${arrival ? `<div style="background:#fff;border:1px solid #e5e7eb;padding:14px 16px;border-radius:8px;font-size:14px;margin-top:12px;line-height:1.6;white-space:pre-line">${esc(arrival)}</div>` : ''}
  </div>

  <div style="margin-bottom:22px">
    ${h3('🏠 House rules')}
    ${rules
        ? `<div style="font-size:14px;margin-top:10px;line-height:1.7;white-space:pre-line">${esc(rules)}</div>`
        : list(STANDARD_RULES.map(esc))}
  </div>

  <div style="margin-bottom:22px;background:#0c1a0e;color:#fff;border-radius:12px;padding:16px 20px">
    <p style="margin:0;font-weight:700;font-size:15px">Our promise: not happy with your room?</p>
    <p style="margin:6px 0 0;font-size:14px;line-height:1.5;color:#d1fae5">Check the room when you arrive. If you are not happy, tell us within 1 hour of arriving and we will move you to another room or refund you in full.</p>
  </div>
  <p style="font-size:13px;color:#6b7280;margin:0 0 8px">Your booking terms: <a href="${site}/terms" style="color:#008737">${site.replace(/^https?:\/\//, '')}/terms</a></p>
  <div style="margin-top:28px;padding-top:22px;border-top:1px solid #e5e7eb;font-size:14px;color:#4b5563">
    <p style="margin:0;font-weight:600;color:#111827;font-size:16px">9jaRooms Host</p>
    <p style="margin:0">Need help? Reply to this email${caretaker ? `, or call ${esc(person ? 'your caretaker' : 'us')}` : ''}.</p>
  </div>
  <div style="text-align:center;margin-top:30px;font-size:12px;color:#9ca3af"><p>&copy; ${new Date().getFullYear()} 9jaRooms. All rights reserved.</p></div>
</div>`;
}
