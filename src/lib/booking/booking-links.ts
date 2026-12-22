import { randomInt } from 'node:crypto';
import type { createAdminClient } from '@/lib/supabase/server';
import { lagosToday, overstayRooms, stayDates } from '@/lib/booking/hold';
import { bookedStays, isBlockedSlot, findFreeUnits, priceRoomTypeStay } from '@/lib/booking/room-types';
import { websiteRoomIds, siteUrl } from '@/lib/booking/website-rooms';
import { applyDiscount } from '@/lib/booking/limits';
import { readAll } from '@/lib/supabase/read-all';

// BOOKING LINKS (owner, 17 Dec 2026): website rooms are sold only on the website, and staff still earn
// on them. A staff member picks the room and the dates in the app, the server checks the room is free,
// and they get a short link (9jarooms.com/b/CODE) to send the guest. When the guest pays, the booking
// is credited to whoever made the link (bookings.created_by), so it lands in their My earnings.
//
// A link holds nothing: the room is held the moment a guest starts paying (10 minutes), and the calendar
// (one row per room and night) lets only one guest have it. Links live in audit_log, no new tables:
//   booking_link       the link: who made it, which room, which dates
//   booking_link_used  the website booking made from it
// created_by stays empty until the money is in, because an unpaid website checkout must keep following
// the website rules (hold limits, only website rooms, full payment).

type Db = ReturnType<typeof createAdminClient>;

export const LINK_DAYS = 7;                // a link, and the credit for it, lasts a week
export const LINK_COOKIE = 'bk_link';
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';   // no 0/o, 1/l/i: some people will type it
export const CODE_RE = /^[2-9a-z]{8}$/;

export const newLinkCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
export const shortLink = (code: string) => `${siteUrl()}/b/${code}`;

export interface BookingLink {
    code: string; staffId: string; at: string;
    roomId: string; roomTypeId: string; propertyId: string;
    checkIn: string; checkOut: string; total: number; room: string;
}

export async function findLink(supabase: Db, code: string | null | undefined): Promise<BookingLink | null> {
    const c = String(code || '').trim().toLowerCase();
    if (!CODE_RE.test(c)) return null;
    const since = new Date(Date.now() - LINK_DAYS * 86_400_000).toISOString();
    const { data, error } = await supabase.from('audit_log').select('actor, at, detail')
        .eq('action', 'booking_link').eq('detail->>code', c).gte('at', since).limit(1).maybeSingle();
    if (error) console.error('[booking-link] lookup failed:', error.message);
    if (!data?.actor || !data.detail) return null;   // a deleted login earns nothing
    return { ...(data.detail as Omit<BookingLink, 'staffId' | 'at'>), staffId: data.actor, at: data.at };
}

// The website booking that came from a link. Tried twice: without this row the staff member is not credited.
export async function recordLinkUse(supabase: Db, bookingId: string, link: BookingLink) {
    const row = { actor: null, booking_id: bookingId, action: 'booking_link_used', detail: { code: link.code, staffId: link.staffId } };
    for (let i = 0; i < 2; i++) {
        const { error } = await supabase.from('audit_log').insert(row);
        if (!error) return true;
        console.error('[booking-link] could not record the use of', link.code, error.message);
    }
    return false;
}

// The guest has paid: the booking becomes the staff member's. Only ever fills an empty created_by, so a
// booking an admin already gave to someone is left alone.
export async function creditLink(supabase: Db, booking: { id: string; created_by?: string | null }): Promise<string | null> {
    if (booking.created_by) return null;
    const { data, error } = await supabase.from('audit_log').select('detail')
        .eq('booking_id', booking.id).eq('action', 'booking_link_used').limit(1).maybeSingle();
    if (error) throw new Error(`Booking link lookup failed: ${error.message}`);   // Paystack retries
    const staffId = (data?.detail as { staffId?: string } | null)?.staffId;
    if (!staffId) return null;
    const { error: upErr } = await supabase.from('bookings').update({ created_by: staffId }).eq('id', booking.id).is('created_by', null);
    if (upErr) { console.error('[booking-link] could not credit', booking.id, upErr.message); return null; }   // e.g. the login was deleted: the guest's booking still stands
    return staffId;
}

const lagosTime = (isoTime: string) => new Date(isoTime).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

export type RoomState = { free: boolean; why?: 'booked' | 'paying' | 'blocked' | 'inside'; text?: string; until?: string };

// What each room is doing on the guest's nights. Every reason a room could be taken is checked here:
// nights in the calendar, a live booking that lost its nights, and a guest who has not left yet.
export async function roomStates(supabase: Db, roomIds: string[], checkIn: string, checkOut: string): Promise<Map<string, RoomState>> {
    const out = new Map<string, RoomState>(roomIds.map(id => [id, { free: true }]));
    const dates = stayDates(checkIn, checkOut);
    if (!roomIds.length || !dates.length) return out;
    // every row, page by page: 20 rooms over a long stay is more than the 1,000 rows one read returns
    const slots = await readAll((from, to) => supabase.from('availability')
        .select('room_id, date, status, booking:bookings(status, expires_at)')
        .in('room_id', roomIds).in('date', dates).order('date').order('room_id').range(from, to));
    const now = new Date();
    for (const s of slots as unknown as { room_id: string; date: string; status: string; booking?: { status: string; expires_at: string | null } | null }[]) {
        if (!isBlockedSlot(s, now)) continue;
        const had = out.get(s.room_id);
        const paying = s.status === 'held';
        // a confirmed booking matters more than a checkout that may still be abandoned
        if (had && !had.free && !(had.why === 'paying' && !paying)) continue;
        if (paying) {
            const until = s.booking?.expires_at || undefined;
            out.set(s.room_id, { free: false, why: 'paying', until, text: `being paid for right now${until ? `. If that guest does not pay, it opens again at ${lagosTime(until)}` : ''}` });
        } else if (s.status === 'booked') out.set(s.room_id, { free: false, why: 'booked', text: `already booked on ${day(s.date)}` });
        else out.set(s.room_id, { free: false, why: 'blocked', text: `blocked for ${s.status} on ${day(s.date)}` });
    }
    for (const id of await bookedStays(supabase, roomIds, checkIn, checkOut)) {
        if (out.get(id)?.free) out.set(id, { free: false, why: 'booked', text: 'already booked for those dates' });
    }
    if (dates.includes(lagosToday())) for (const id of await overstayRooms(supabase, roomIds)) {
        if (out.get(id)?.free) out.set(id, { free: false, why: 'inside', text: 'not empty yet: the last guest has not been checked out in the app' });
    }
    return out;
}

export interface LinkRoom {
    id: string; label: string; propertyId: string; propertyName: string; area: string;
    roomTypeId: string; typeName: string; price: number;
    problem: string | null;      // why nobody can pay for it online at all (no address, not on the website)
}

// The website rooms, with anything that stops a guest paying for them.
export async function linkRooms(supabase: Db): Promise<LinkRoom[]> {
    const only = await websiteRoomIds(supabase);
    if (!only?.size) return [];
    const { data, error } = await supabase.from('rooms')
        .select('id, unit_code, name, is_active, property_id, room_type_id, type:room_types(id, name, price_per_night, is_active), property:properties(id, name, area, address, is_active, is_deleted)')
        .in('id', [...only]).eq('is_active', true);
    if (error) throw new Error(`Could not read the rooms: ${error.message}`);
    type Row = { id: string; unit_code: string | null; name: string; property_id: string; room_type_id: string | null;
        type: { name: string; price_per_night: number; is_active: boolean | null } | null;
        property: { name: string; area: string | null; address: string | null; is_active: boolean; is_deleted: boolean | null } | null };
    const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
    return ((data || []) as unknown as Row[]).filter(r => r.room_type_id && r.type && r.property && !r.property.is_deleted).map(r => ({
        id: r.id, label: r.unit_code || r.name, propertyId: r.property_id, propertyName: r.property!.name, area: r.property!.area || '',
        roomTypeId: r.room_type_id!, typeName: r.type!.name, price: Number(r.type!.price_per_night || 0),
        problem: !String(r.property!.address || '').trim() ? `${r.property!.name} has no address saved yet, so guests cannot pay for it online. Ask an admin to add it (Properties → Edit).`
            : !r.property!.is_active || r.type!.is_active === false ? `${r.property!.name} is switched off on the website. Ask an admin to switch it on.` : null,
    })).sort((a, b) => natural(a.area + a.propertyName, b.area + b.propertyName) || natural(a.label, b.label));
}

// Price of a stay in a website room: the same sum the booking API charges.
export async function linkPrice(supabase: Db, room: LinkRoom, checkIn: string, checkOut: string) {
    const dates = stayDates(checkIn, checkOut);
    const { data: p } = await supabase.from('properties').select('discount_rules, minimum_stay').eq('id', room.propertyId).maybeSingle();
    const price = await priceRoomTypeStay(supabase, { id: room.roomTypeId, price_per_night: room.price }, dates);
    return { nights: dates.length, total: applyDiscount(price.total, dates.length, p?.discount_rules, room.roomTypeId), minimumStay: Number(p?.minimum_stay || 0) };
}

// Other free website rooms of the same kind, to offer when the chosen one is taken.
export async function otherFreeRooms(supabase: Db, room: LinkRoom, checkIn: string, checkOut: string): Promise<{ id: string; label: string }[]> {
    const free = await findFreeUnits(supabase, room.roomTypeId, stayDates(checkIn, checkOut), await websiteRoomIds(supabase));
    return free.filter(u => u.id !== room.id).map(u => ({ id: u.id, label: u.unit_code || u.name }));
}
