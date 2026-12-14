import { NextRequest, NextResponse } from 'next/server';
import { stayDates } from '@/lib/booking/hold';
import { createServerClient, createAdminClient } from '@/lib/supabase/server';
import { isBlockedSlot } from '@/lib/booking/room-types';
import type { RoomLite } from '@/lib/booking/options';
import { getRoomTypeAvailability } from '@/lib/booking/room-types';
import { websiteRoomIds } from '@/lib/booking/website-rooms';
import { checkStayDates, MAX_RANGE_NIGHTS } from '@/lib/booking/limits';

// A date range is checked before any list of nights is built: no huge ranges (audit 9 Dec, A1-02).
function badRange(from: string | null, to: string | null) {
    const r = checkStayDates(from, to, MAX_RANGE_NIGHTS, `Ask for at most ${MAX_RANGE_NIGHTS} nights at a time`);
    return 'error' in r ? NextResponse.json({ error: r.error }, { status: 400 }) : null;
}

// Get availability for a room
export async function GET(request: NextRequest) {
    const { searchParams } = new URL(request.url);

    // Room-type mode: pooled availability for properties that sell room
    // types backed by multiple physical units (e.g. Kaura). A date is
    // available for a type while at least one unit is free.
    if (searchParams.get('propertyId') && searchParams.get('mode') === 'roomTypes') {
        return getRoomTypesAvailability(searchParams);
    }

    // Apartment-availability mode: when propertyId is present, return the bookable
    // map (active rooms + unavailable cells) for the option chooser.
    if (searchParams.get('propertyId')) {
        return getApartmentAvailability(searchParams);
    }

    try {
        const supabase = await createServerClient();

        const roomId = searchParams.get('roomId');
        const startDate = searchParams.get('startDate');
        const endDate = searchParams.get('endDate');

        if (!roomId) {
            return NextResponse.json({ error: 'roomId is required' }, { status: 400 });
        }

        let query = supabase
            .from('availability')
            .select('room_id, date, status')   // never booking ids: they lead to guest details
            .eq('room_id', roomId)
            .order('date', { ascending: true });

        if ((startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) || (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate))) {
            return NextResponse.json({ error: 'Dates must be YYYY-MM-DD' }, { status: 400 });
        }
        if (startDate) query = query.gte('date', startDate);
        if (endDate) query = query.lte('date', endDate);
        query = query.limit(1000);

        const { data, error } = await query;

        if (error) {
            return NextResponse.json({ error: 'Failed to fetch availability' }, { status: 500 });
        }

        return NextResponse.json({ availability: data || [] });
    } catch (error) {
        console.error('Availability fetch error:', error);
        return NextResponse.json({ error: 'Failed to fetch availability' }, { status: 500 });
    }
}

// Room-type mode: returns active room types for the property with, per type,
// the dates in [from, to) that are fully booked (zero free units). The public
// calendar blocks only those dates; unit assignment happens at booking time.
async function getRoomTypesAvailability(searchParams: URLSearchParams) {
    try {
        const propertyId = searchParams.get('propertyId')!;
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        if (!from || !to) {
            return NextResponse.json({ error: 'from and to are required' }, { status: 400 });
        }
        const bad = badRange(from, to);
        if (bad) return bad;

        const dates = stayDates(from, to);

        const supabase = createAdminClient();
        const { roomTypes, fullDatesByType } = await getRoomTypeAvailability(supabase, propertyId, dates, await websiteRoomIds(supabase));

        return NextResponse.json({
            roomTypes: roomTypes.map(t => ({
                id: t.id,
                name: t.name,
                description: t.description,
                price_per_night: t.price_per_night,
                max_guests: t.max_guests,
                images: t.images,
                fullDates: fullDatesByType[t.id] || [],
            })),
        });
    } catch (error) {
        console.error('Room-type availability fetch error:', error);
        return NextResponse.json({ error: 'Failed to fetch availability' }, { status: 500 });
    }
}

// Apartment-availability mode: returns the property's active rooms plus the set of
// `${room_id}|${date}` cells that are NOT bookable over [from, to), so the option
// chooser can compute which booking options are available.
async function getApartmentAvailability(searchParams: URLSearchParams) {
    try {
        const propertyId = searchParams.get('propertyId');
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        if (!propertyId || !from || !to) {
            return NextResponse.json(
                { error: 'propertyId, from and to are required' },
                { status: 400 }
            );
        }
        const bad = badRange(from, to);
        if (bad) return bad;

        const supabase = createAdminClient();

        const { data: roomsData, error: roomsError } = await supabase
            .from('rooms')
            .select('id, name, room_type, price_per_night')
            .eq('property_id', propertyId)
            .eq('is_active', true);

        if (roomsError) {
            return NextResponse.json({ error: 'Failed to fetch availability' }, { status: 500 });
        }

        const rooms: RoomLite[] = roomsData || [];
        const roomIds = rooms.map((r) => r.id);

        if (roomIds.length === 0) {
            return NextResponse.json({ rooms, unavailable: [] });
        }

        // Build the date range [from, to): from through the day before to.
        const dates = stayDates(from, to);
        const dateSet = new Set(dates);

        const { data: rawAvailability, error: availError } = await supabase
            .from('availability')
            .select('*, booking:bookings(expires_at, status)')
            .in('room_id', roomIds)
            .gte('date', from)
            .lt('date', to);

        if (availError) {
            return NextResponse.json({ error: 'Failed to fetch availability' }, { status: 500 });
        }

        // Mirror property page: expired holds are treated as available.
        const now = new Date();
        const unavailable: string[] = [];
        for (const slot of (rawAvailability || []) as Array<{
            room_id: string;
            date: string;
            status: string;
            booking?: { expires_at: string | null; status?: string | null } | null;
        }>) {
            if (!dateSet.has(slot.date)) continue;

            if (isBlockedSlot(slot, now)) {
                unavailable.push(`${slot.room_id}|${slot.date}`);
            }
        }

        return NextResponse.json({ rooms, unavailable });
    } catch (error) {
        console.error('Apartment availability fetch error:', error);
        return NextResponse.json({ error: 'Failed to fetch availability' }, { status: 500 });
    }
}
