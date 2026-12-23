import type { SupabaseClient } from '@supabase/supabase-js';
import { websiteRoomIds } from '@/lib/booking/website-rooms';
import { lagosToday } from '@/lib/booking/hold';
import { audit } from '@/lib/booking/crm-ops';
import { pushToStaff } from '@/lib/push';
import { paidExtensionOf, handOverToExtension } from '@/lib/booking/extend';

// AUTOMATIC CHECK-OUT FOR WEBSITE ROOMS (owner, 18 Dec 2026): the website keeps its own rooms up to date,
// so staff no longer tap "Check out" for them. On a guest's check-out day, once the building's check-out
// time has passed (11:00 AM unless the listing says otherwise), a guest still checked in to a website
// room is checked out, exactly as a staff check-out does: the booking is completed and tonight's night
// goes back on sale. Staff get a pop-up for each one, so a guest who is staying on can be extended.
//
// Only guests whose check-out is TODAY. A guest whose date passed before today (the stays the team has
// not caught up on yet) is left alone: the room stays blocked until staff extend or check them out,
// and an extended guest is then checked out on their new date.

// Starts on the 19th: on the 18th the team was still putting tonight's guests into the app (one of
// today's departures, Wuye C1_B, has a new guest tonight who was only on the Google Sheet).
export const AUTO_CHECKOUT_FROM = '2026-12-19';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

// "11:00 AM", "11am", "12 noon", "1:30 pm", "11:00" -> minutes after midnight (11:00 AM when unreadable)
export function checkoutMinutes(text: unknown): number {
    const s = String(text ?? '').trim().toLowerCase();
    if (/noon/.test(s)) return 12 * 60;
    const m = s.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/);
    if (!m) return 11 * 60;
    let h = Number(m[1]); const min = Number(m[2] || 0);
    if (h > 23 || min > 59) return 11 * 60;
    if (m[3] === 'pm' && h < 12) h += 12;
    if (m[3] === 'am' && h === 12) h = 0;
    return h * 60 + min;
}

// minutes after midnight in Lagos (UTC+1, no daylight saving)
export const lagosMinutesNow = (now = new Date()) => ((now.getUTCHours() + 1) % 24) * 60 + now.getUTCMinutes();

type Due = { id: string; room_id: string; property_id: string; guest_name: string; check_out: string; property: { name?: string | null; check_out_time?: string | null } | null; room: { unit_code?: string | null; name?: string | null } | null };

// which of today's departures are due now: website rooms only, past the building's check-out time
export function dueNow(rows: Due[], web: Set<string>, roomsOf: Map<string, string[]>, minutesNow: number): Due[] {
    return rows.filter(b => {
        const rooms = roomsOf.get(b.id) || [b.room_id];
        return rooms.some(r => web.has(r)) && minutesNow >= checkoutMinutes(b.property?.check_out_time);
    });
}

export async function autoCheckoutWebsiteRooms(supabase: Db, now = new Date()): Promise<number> {
    const web = await websiteRoomIds(supabase);
    if (!web || web.size === 0) return 0;               // no website list saved: nothing is automatic
    const today = lagosToday();
    if (today < AUTO_CHECKOUT_FROM) return 0;
    const { data } = await supabase.from('bookings')
        .select('id, room_id, property_id, guest_name, check_out, property:properties(name, check_out_time), room:rooms(unit_code, name)')
        .eq('status', 'checked_in').eq('check_out', today).limit(200);
    const rows = (data || []) as unknown as Due[];
    if (!rows.length) return 0;
    const { data: extra } = await supabase.from('booking_rooms').select('booking_id, room_id').in('booking_id', rows.map(b => b.id));
    const roomsOf = new Map<string, string[]>();
    for (const r of (extra || []) as { booking_id: string; room_id: string }[]) roomsOf.set(r.booking_id, [...(roomsOf.get(r.booking_id) || []), r.room_id]);

    let done = 0;
    for (const b of dueNow(rows, web, roomsOf, lagosMinutesNow(now))) {
        // the guest paid to stay on (extend page): out of this booking, into the extension, room kept
        const ext = await paidExtensionOf(supabase, b);
        if (ext) {
            if (await handOverToExtension(supabase, { id: b.id, status: 'checked_in' }, ext, now)) {
                const where = `${b.room?.unit_code || b.room?.name || ''}${b.property?.name ? `, ${b.property.name}` : ''}`;
                await pushToStaff(supabase, b.property_id, {
                    title: 'Guest staying on (extended online)',
                    body: `${b.guest_name} · ${where}: paid to stay until ${ext.check_out}. Nothing to do: they are checked in on the new booking.`,
                    url: '/dashboard', tag: `auto-checkout-${b.id}`,
                }).catch(() => null);
                done++;
            }
            continue;
        }
        // only if still checked in with the same date (staff may have extended them a moment ago)
        const { data: moved } = await supabase.from('bookings')
            .update({ status: 'completed', checked_out_at: now.toISOString() })
            .eq('id', b.id).eq('status', 'checked_in').eq('check_out', today).select('id');
        if (!moved?.length) continue;
        await supabase.from('availability').delete().eq('booking_id', b.id).gte('date', today);
        await audit(supabase, null, b.id, 'auto_checkout', { check_out: today });
        const where = `${b.room?.unit_code || b.room?.name || ''}${b.property?.name ? `, ${b.property.name}` : ''}`;
        await pushToStaff(supabase, b.property_id, {
            title: 'Checked out automatically',
            body: `${b.guest_name} · ${where}. The room is back on the website. Still staying? A guest who booked online extends online; one who pays you directly: open their booking and tap Renew.`,
            url: '/dashboard', tag: `auto-checkout-${b.id}`,
        }).catch(() => null);
        done++;
    }
    return done;
}
