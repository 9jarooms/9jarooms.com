import type { createAdminClient } from '@/lib/supabase/server';
import { findFreeUnits, priceRoomTypeStay } from '@/lib/booking/room-types';
import { websiteRoomIds } from '@/lib/booking/website-rooms';
import { stayDates } from '@/lib/booking/hold';

// ONE price for a stay, used by the booking API (what Paystack charges) and by the group and room
// pages (what the guest is shown), so the two can never differ (audit 9 Dec, B3-06).

type Db = ReturnType<typeof createAdminClient>;

import { applyDiscount } from '@/lib/booking/limits';
export { applyDiscount };

export interface StayQuote {
    available: boolean;
    reason?: 'full' | 'min_stay' | 'not_online' | 'no_address';
    message?: string;
    propertyId: string;
    roomTypeId: string;
    nights: number;
    perNight: number;      // the average a night, after price changes for special dates
    subtotal: number;      // before the long-stay discount
    total: number;         // what the guest pays
    freeRooms: number;     // rooms of this type free for EVERY night of the stay
    live: boolean;         // the listing is on the website
}

// Quote a room type (one building's group) for a stay. "available" means one room of the type is
// free for every night: the same test the booking API uses before it takes the guest's money.
export async function quoteRoomType(supabase: Db, roomTypeId: string, checkIn: string, checkOut: string,
    web?: Set<string> | null): Promise<StayQuote | null> {
    const { data: type } = await supabase.from('room_types').select('id, property_id, price_per_night, is_active').eq('id', roomTypeId).maybeSingle();
    if (!type || type.is_active === false) return null;
    const dates = stayDates(checkIn, checkOut);
    const nights = dates.length;
    // the listing, the price and the free rooms are read together, not one after the other
    const [{ data: p }, price, free] = await Promise.all([
        supabase.from('properties').select('id, is_active, is_deleted, discount_rules, minimum_stay, address').eq('id', type.property_id).maybeSingle(),
        priceRoomTypeStay(supabase, type, dates),
        (async () => findFreeUnits(supabase, type.id, dates, web !== undefined ? web : await websiteRoomIds(supabase)))(),
    ]);
    if (!p || p.is_deleted) return null;
    const total = applyDiscount(price.total, nights, p.discount_rules, type.id);
    const base = { propertyId: p.id, roomTypeId: type.id, nights, perNight: price.perNight, subtotal: price.total, total, freeRooms: free.length, live: !!p.is_active };

    if (p.minimum_stay && nights < p.minimum_stay) return { ...base, available: false, reason: 'min_stay', message: `The minimum stay here is ${p.minimum_stay} nights.` };
    if (!free.length) return { ...base, available: false, reason: 'full', message: 'No single room of this type is free for all of those nights.' };
    // a guest who pays must get an address straight away (audit B3-12)
    if (!String(p.address || '').trim()) return { ...base, available: false, reason: 'no_address', message: 'This room cannot be booked online yet. Message us and we will book you in.' };
    return { ...base, available: true };
}

// Website switches an admin controls in the console (site_settings).
export async function onlineBookingOpen(supabase: Db): Promise<boolean> {
    const { data } = await supabase.from('site_settings').select('value').eq('key', 'online_booking').maybeSingle();
    const v = data?.value as { enabled?: boolean } | boolean | null | undefined;
    return typeof v === 'boolean' ? v : !!v?.enabled;
}

export async function bookingPolicies(supabase: Db): Promise<string> {
    const { data } = await supabase.from('site_settings').select('value').eq('key', 'booking_policies').maybeSingle();
    return typeof data?.value === 'string' ? data.value : '';
}
