import type { SupabaseClient } from '@supabase/supabase-js';

// WEBSITE ROOMS (owner decision, 14 Dec 2026): online booking starts with a pilot of ~20 rooms the owner
// ticks in the console. Those rooms are sold ONLY on the website: staff send the guest a booking link
// instead of booking them on WhatsApp. Every other room stays with the sales team, in the staff app.
// The list lives in site_settings ('website_rooms'), so no database change is needed.
//
// No list saved yet = the website works as before (every room of a live listing). Once a list is saved
// (even an empty one), the website sells only the rooms on it.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export const WEBSITE_ROOMS_KEY = 'website_rooms';

export async function websiteRoomIds(supabase: Db): Promise<Set<string> | null> {
    const { data, error } = await supabase.from('site_settings').select('value').eq('key', WEBSITE_ROOMS_KEY).maybeSingle();
    // a failed read must never mean "sell everything online": fail closed (the website sells nothing
    // for that moment; staff are not blocked)
    if (error) { console.error('[website-rooms] could not read the list:', error.message); return new Set(); }
    const v = data?.value as { roomIds?: unknown } | unknown[] | null | undefined;
    const ids = Array.isArray(v) ? v : Array.isArray((v as { roomIds?: unknown })?.roomIds) ? (v as { roomIds: unknown[] }).roomIds : null;
    return ids ? new Set(ids.map(String)) : null;
}

// a unit the website may sell (null list = all of them)
export const sellsOnline = (only: Set<string> | null, roomId: string) => !only || only.has(roomId);

export async function isAdminUser(supabase: Db, userId: string | null | undefined): Promise<boolean> {
    if (!userId) return false;
    const { data } = await supabase.from('user_roles').select('role').eq('user_id', userId).eq('role', 'admin').maybeSingle();
    return !!data;
}

export const siteUrl = () => (process.env.NEXT_PUBLIC_SITE_URL || 'https://www.9jarooms.com').replace(/\/$/, '');

// The link a guest opens to pay for one room type on set dates: the booking form, dates filled in.
export const bookingLink = (propertyId: string, roomTypeId: string, checkIn?: string | null, checkOut?: string | null) =>
    `${siteUrl()}/property/${propertyId}?type=${roomTypeId}${checkIn && checkOut ? `&in=${checkIn}&out=${checkOut}` : ''}`;

// What staff see when they try to book a website room (the app also offers the link as a button).
export async function websiteOnlyRefusal(supabase: Db, roomId: string, checkIn: string, checkOut: string) {
    const { data: room } = await supabase.from('rooms').select('unit_code, name, property_id, room_type_id').eq('id', roomId).maybeSingle();
    const label = room?.unit_code || room?.name || 'This room';
    const link = room?.room_type_id ? bookingLink(room.property_id, room.room_type_id, checkIn, checkOut) : siteUrl() + '/rooms';
    return {
        error: `${label} is a website-only room. Send the guest this link to book and pay: ${link}`,
        websiteOnly: true,
        link,
    };
}
