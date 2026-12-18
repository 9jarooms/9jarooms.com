import type { createAdminClient } from '@/lib/supabase/server';
import { readAll } from '@/lib/supabase/read-all';

type AdminClient = ReturnType<typeof createAdminClient>;

export interface RoomTypeRow {
    id: string;
    property_id: string;
    name: string;
    description: string | null;
    price_per_night: number;
    max_guests: number | null;
    images: string[] | null;
    sort_order: number | null;
    is_active: boolean | null;
}

export interface UnitRow {
    id: string;
    room_type_id: string | null;
    unit_code: string | null;
    name: string;
    is_active: boolean | null;
}

// A cell is blocked if booked/cleaning/maintenance, or held with an
// unexpired hold. Mirrors the rule used across the public site.
export function isBlockedSlot(
    slot: { status: string; booking?: { expires_at: string | null; status?: string | null } | null },
    now: Date
): boolean {
    // a night still listed under a cancelled / expired / no-show booking does not hold the room
    if (slot.booking?.status && ['cancelled', 'expired', 'no_show'].includes(slot.booking.status)) return false;
    if (slot.status === 'booked' || slot.status === 'cleaning' || slot.status === 'maintenance') {
        return true;
    }
    if (slot.status === 'held') {
        const expiresAt = slot.booking?.expires_at ? new Date(slot.booking.expires_at) : null;
        if (!expiresAt || expiresAt >= now) return true;
    }
    return false;
}

// Pooled availability for every room type of a property over [from, to).
// A date is available for a type while >= 1 of its units is free.
export async function getRoomTypeAvailability(
    supabase: AdminClient,
    propertyId: string,
    dates: string[],
    only: Set<string> | null = null      // website rooms: the public calendar counts only these
): Promise<{
    roomTypes: RoomTypeRow[];
    units: UnitRow[];
    // per type: dates with zero free units (what the public calendar blocks)
    fullDatesByType: Record<string, string[]>;
    // per type per date: number of free units (CRM occupancy)
    freeCountByTypeDate: Record<string, Record<string, number>>;
}> {
    const { data: typeRows } = await supabase
        .from('room_types')
        .select('*')
        .eq('property_id', propertyId)
        .eq('is_active', true)
        .order('sort_order');

    let roomTypes = (typeRows || []) as RoomTypeRow[];
    if (roomTypes.length === 0) {
        return { roomTypes: [], units: [], fullDatesByType: {}, freeCountByTypeDate: {} };
    }

    const typeIds = roomTypes.map(t => t.id);
    const { data: unitRows } = await supabase
        .from('rooms')
        .select('id, room_type_id, unit_code, name, is_active')
        .in('room_type_id', typeIds)
        .eq('is_active', true);

    const units = ((unitRows || []) as UnitRow[]).filter(u => !only || only.has(u.id));
    const unitIds = units.map(u => u.id);
    const unitsByType = new Map<string, UnitRow[]>();
    for (const u of units) {
        if (!u.room_type_id) continue;
        if (!unitsByType.has(u.room_type_id)) unitsByType.set(u.room_type_id, []);
        unitsByType.get(u.room_type_id)!.push(u);
    }

    // website rooms: a type with none of them ticked is not offered on the website at all
    if (only) roomTypes = roomTypes.filter(t => unitsByType.has(t.id));

    const blockedByUnit = new Map<string, Set<string>>();
    if (unitIds.length > 0 && dates.length > 0) {
        // paged: units x nights passes Supabase's 1,000-row cap quickly (audit B1-07)
        const slots = await readAll((from, to) => supabase
            .from('availability')
            .select('room_id, date, status, booking:bookings(expires_at, status)')
            .in('room_id', unitIds)
            .in('date', dates)
            .order('date').order('room_id')
            .range(from, to));

        const now = new Date();
        for (const slot of slots as unknown as Array<{
            room_id: string; date: string; status: string;
            booking?: { expires_at: string | null } | null;
        }>) {
            if (isBlockedSlot(slot, now)) {
                if (!blockedByUnit.has(slot.room_id)) blockedByUnit.set(slot.room_id, new Set());
                blockedByUnit.get(slot.room_id)!.add(slot.date);
            }
        }
    }

    const fullDatesByType: Record<string, string[]> = {};
    const freeCountByTypeDate: Record<string, Record<string, number>> = {};

    for (const type of roomTypes) {
        const typeUnits = unitsByType.get(type.id) || [];
        const counts: Record<string, number> = {};
        const full: string[] = [];
        for (const date of dates) {
            const free = typeUnits.filter(u => !blockedByUnit.get(u.id)?.has(date)).length;
            counts[date] = free;
            if (free === 0) full.push(date);
        }
        freeCountByTypeDate[type.id] = counts;
        fullDatesByType[type.id] = full;
    }

    return { roomTypes, units, fullDatesByType, freeCountByTypeDate };
}

// Rooms with a live booking over these dates, read from the bookings themselves. The calendar is the
// referee; this catches a booking whose nights went missing from it, so its room is never sold again.
export async function bookedStays(supabase: AdminClient, roomIds: string[], checkIn: string, checkOut: string): Promise<Set<string>> {
    const out = new Set<string>();
    if (!roomIds.length) return out;
    const live = ['confirmed', 'paid', 'checked_in'];
    const [direct, viaRooms] = await Promise.all([
        supabase.from('bookings').select('room_id').in('room_id', roomIds).in('status', live).lt('check_in', checkOut).gt('check_out', checkIn),
        supabase.from('booking_rooms').select('room_id, booking:bookings!inner(status, check_in, check_out)').in('room_id', roomIds)
            .in('booking.status', live).lt('booking.check_in', checkOut).gt('booking.check_out', checkIn),
    ]);
    // a read that failed must never look like "free"
    if (direct.error || viaRooms.error) throw new Error(`Could not check the bookings: ${(direct.error || viaRooms.error)!.message}`);
    for (const r of [...(direct.data || []), ...(viaRooms.data || [])]) out.add(r.room_id as string);
    return out;
}

// Units of a type that are free for EVERY date in the stay, in a stable
// order (unit_code) so assignment fills A1 before A2. The booking route
// walks this list and lets reserveAndVerify settle races per unit.
export async function findFreeUnits(
    supabase: AdminClient,
    roomTypeId: string,
    dates: string[],
    only: Set<string> | null = null      // website sales: only the ticked website rooms
): Promise<UnitRow[]> {
    const { data: unitRows } = await supabase
        .from('rooms')
        .select('id, room_type_id, unit_code, name, is_active')
        .eq('room_type_id', roomTypeId)
        .eq('is_active', true)
        .order('unit_code');

    const units = ((unitRows || []) as UnitRow[]).filter(u => !only || only.has(u.id));
    if (units.length === 0) return [];

    // the three reads do not depend on each other, so they run together (a search quotes several
    // room types at once; one after the other, each one waited three round trips longer)
    const { lagosToday, overstayRooms } = await import('@/lib/booking/hold');
    const ids = units.map(u => u.id);
    const checkOut = dates.length ? new Date(new Date(`${dates[dates.length - 1]}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10) : null;
    const [slots, stays, overstay] = await Promise.all([
        readAll((from, to) => supabase
            .from('availability')
            .select('room_id, date, status, booking:bookings(expires_at, status)')
            .in('room_id', ids)
            .in('date', dates)
            .order('date').order('room_id')
            .range(from, to)),
        checkOut ? bookedStays(supabase, ids, dates[0], checkOut) : Promise.resolve(new Set<string>()),
        // a guest still in the room past their check-out makes it unavailable tonight
        dates.includes(lagosToday()) ? overstayRooms(supabase, ids) : Promise.resolve(new Set<string>()),
    ]);

    const now = new Date();
    const blocked = new Set<string>();
    for (const slot of slots as unknown as Array<{
        room_id: string; date: string; status: string;
        booking?: { expires_at: string | null; status?: string | null } | null;
    }>) {
        if (isBlockedSlot(slot, now)) blocked.add(slot.room_id);
    }
    for (const id of stays) blocked.add(id);
    for (const id of overstay) blocked.add(id);

    return units.filter(u => !blocked.has(u.id));
}

// Nightly total for a stay: date-range price overrides win over the
// type's base rate, per night.
export async function priceRoomTypeStay(
    supabase: AdminClient,
    roomType: { id: string; price_per_night: number },
    dates: string[]
): Promise<{ total: number; perNight: number }> {
    const { data: overrides } = await supabase
        .from('price_overrides')
        .select('start_date, end_date, price_per_night')
        .eq('room_type_id', roomType.id);

    let total = 0;
    for (const date of dates) {
        const override = (overrides || []).find(
            o => date >= o.start_date && date <= o.end_date
        );
        total += Number(override ? override.price_per_night : roomType.price_per_night);
    }
    const perNight = dates.length > 0 ? Math.round(total / dates.length) : Number(roomType.price_per_night);
    return { total, perNight };
}
