import { websiteRoomIds } from '@/lib/booking/website-rooms';
import { createAdminClient as createAdminClientForWeb } from '@/lib/supabase/admin';
import { safeJsonLd } from '@/lib/safe-json';
import { createServerClient } from '@/lib/supabase/server';
import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import Header from '@/components/Header';
import PropertyDetailClient from './PropertyDetailClient';
import { groupDuplexes } from '@/lib/booking/options';
import { readAllIn } from '@/lib/supabase/read-all';
import { lagosToday } from '@/lib/booking/hold';
import { addDays, CALENDAR_DAYS } from '@/lib/booking/limits';
import { onlineBookingOpen } from '@/lib/booking/quote';
import { publicPropertyName, publicDescription } from '@/lib/public-names';

interface Props {
    params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    const { id } = await params;
    const { createAdminClient: admin } = await import('@/lib/supabase/server');
    const { data: p } = await admin()
        .from('properties')
        .select('name, description, area, city, price_per_night, thumbnail, images, type')
        .eq('id', id)
        .eq('is_active', true)
        .single();

    if (!p) return {};

    // guests see the area ("Area 2 Garki"), never the building or street, and never the team's own notes
    const name = publicPropertyName(p);
    const about = publicDescription(p.description);
    const title = name.toLowerCase().includes(String(p.area || '').toLowerCase()) ? `${name}, ${p.city}` : `${name} in ${p.area}, ${p.city}`;
    const description = about
        ? about.slice(0, 160)
        : `Book a ${p.type?.toLowerCase() || 'shortlet'} in ${p.area}, Abuja. From ₦${p.price_per_night?.toLocaleString()} per night.`;
    const image = p.thumbnail || p.images?.[0];

    return {
        title,
        description,
        openGraph: {
            title,
            description,
            type: 'website',
            images: image ? [{ url: image, alt: name }] : [],
        },
        twitter: {
            card: 'summary_large_image',
            title,
            description,
            images: image ? [image] : [],
        },
        alternates: {
            canonical: `/property/${id}`,
        },
    };
}

export default async function PropertyPage({ params }: Props) {
    const { id } = await params;
    const supabase = await createServerClient();
    const { createAdminClient: admin } = await import('@/lib/supabase/server');

    // Fetch the listing on the server (private fields are stripped below before anything reaches the
    // browser). Only live listings are public.
    const { data: property } = await admin()
        .from('properties')
        .select('*')
        .eq('id', id)
        .eq('is_active', true)
        .single();

    if (!property) {
        // Retired listings are hidden from the public client by RLS —
        // check with the admin client whether this URL was merged into a
        // surviving property (old Kaura ad links keep working).
        const { createAdminClient } = await import('@/lib/supabase/server');
        const { data: retired } = await createAdminClient()
            .from('properties')
            .select('merged_into')
            .eq('id', id)
            .maybeSingle();
        if (retired?.merged_into) redirect(`/property/${retired.merged_into}`);
        notFound();
    }

    // Consolidated listings keep their URLs working
    if (property.merged_into) redirect(`/property/${property.merged_into}`);
    if (property.is_deleted) notFound();

    // Strip private fields before passing to the browser: the address, arrival instructions and owner
    // details are only sent to a guest privately once they have paid
    const { address: _addr, check_in_instructions: _ci, owner: _owner, owner_id: _oid, caretaker_id: _cid, ...rest } = property as any;
    // ...and what is left is named for guests: the area, not the building or street, and no team notes
    const publicName = publicPropertyName(property);
    const publicAbout = publicDescription(property.description);
    const safeProperty = { ...rest, name: publicName, description: publicAbout };

    let { data: rooms } = await supabase
        .from('rooms')
        .select('*')
        .eq('property_id', id)
        .eq('is_active', true);
    // website rooms (pilot): the website shows and sells only the ticked rooms (none ticked yet = all)
    const webOnly = await websiteRoomIds(createAdminClientForWeb());
    const trimmed = !!webOnly && (rooms || []).some((r: any) => !webOnly.has(r.id));
    if (webOnly) rooms = (rooms || []).filter((r: any) => webOnly.has(r.id));

    // Get availability for all rooms (next 90 days), joining bookings to check expiration
    const roomIds = rooms?.map((r) => r.id) || [];
    const { createAdminClient: adminClient } = await import('@/lib/supabase/server');
    // the next CALENDAR_DAYS only, read page by page (an open-ended read was cut at 1,000 rows, audit B1-07)
    const today = lagosToday();
    const db = adminClient();
    const rawAvailability = await readAllIn(roomIds, 150, (part, from, to) => db
        .from('availability')
        .select('room_id, date, status, booking:bookings(expires_at, status)')
        .in('room_id', part)
        .gte('date', today).lt('date', addDays(today, CALENDAR_DAYS))
        .order('date').order('room_id')
        .range(from, to));

    // Filter out expired holds dynamically so the UI treats them as available immediately
    const now = new Date();
    let availability = (rawAvailability || []).filter((slot: any) => {
        if (slot.status === 'held' && slot.booking?.expires_at) {
            const expiresAt = new Date(slot.booking.expires_at);
            if (expiresAt < now) {
                return false; // Ignore this expired hold
            }
        }
        return true; // Keep active holds and 'booked' slots
    }).filter((slot: any) => !(slot.booking?.status && ['cancelled', 'expired', 'no_show'].includes(slot.booking.status)))
        // only what the calendar needs (never booking ids, which lead to guest details)
        .map((slot: any) => ({ id: `${slot.room_id}:${slot.date}`, room_id: slot.room_id, date: slot.date, status: slot.status, booking_id: null }));

    // POOLED ROOM TYPES: when the property sells room types (e.g. Kaura's 3
    // types x 8 units), the guest sees one card per type. A date only blocks
    // when EVERY unit of that type is taken — so the listing stays available
    // until the 8th unit is booked. The booking API assigns a real unit.
    const { data: roomTypes } = await supabase
        .from('room_types')
        .select('*')
        .eq('property_id', id)
        .eq('is_active', true)
        .order('sort_order');

    // DUPLEX BUNDLES: a pooled property (e.g. Kaura) can also sell whole
    // duplex units (all rooms sharing a unit number). Compute this from the
    // PHYSICAL units + real availability now, before the pooled transform
    // below collapses `rooms` into type-cards. The client decides per-range
    // whether a whole unit is free.
    let duplexData: {
        units: { duplexNo: string; roomIds: string[] }[];
        unavailable: string[];
        threeBedPrice: number | null;
        twoBedPrice: number | null;
    } | null = null;
    {
        const b3 = property.whole_apartment_price ?? null;
        const b2 = property.two_bed_price ?? null;
        // a whole flat is sold only when every one of its rooms is a website room
        if ((b3 != null || b2 != null) && rooms && rooms.length > 0 && !trimmed) {
            const units = groupDuplexes(
                (rooms as any[]).map((r) => ({ id: r.id, unit_code: r.unit_code, price_per_night: r.price_per_night }))
            );
            if (units.length > 0) {
                const physUnavailable = (availability as any[])
                    .filter((slot) => slot.status !== 'available')
                    .map((slot) => `${slot.room_id}|${slot.date}`);
                duplexData = { units, unavailable: physUnavailable, threeBedPrice: b3, twoBedPrice: b2 };
            }
        }
    }

    // pooled room types: the booked nights of each room of the type (no ids), for the calendar
    const typeRoomNights: Record<string, string[][]> = {};
    if (roomTypes && roomTypes.length > 0 && rooms && rooms.length > 0) {
        const unitsByType = new Map<string, string[]>();
        for (const r of rooms as any[]) {
            if (!r.room_type_id) continue;
            unitsByType.set(r.room_type_id, [...(unitsByType.get(r.room_type_id) || []), r.id]);
        }

        const blockedByUnitDate = new Set(
            (availability as any[])
                .filter((slot) => slot.status !== 'available')
                .map((slot) => `${slot.room_id}|${slot.date}`)
        );
        const allDates = [...new Set((availability as any[]).map((slot) => slot.date))];

        const pooledAvailability: any[] = [];
        for (const type of roomTypes) {
            const unitIds = unitsByType.get(type.id) || [];
            if (unitIds.length === 0) continue;
            for (const date of allDates) {
                const fullyBooked = unitIds.every((u) => blockedByUnitDate.has(`${u}|${date}`));
                if (fullyBooked) {
                    pooledAvailability.push({ room_id: type.id, date, status: 'booked', booking_id: null });
                }
            }
            typeRoomNights[type.id] = unitIds.map((u) => allDates.filter((d) => blockedByUnitDate.has(`${u}|${d}`)).sort());
        }

        // The type IS the room, as far as the guest UI is concerned.
        rooms = roomTypes.filter((t: any) => unitsByType.has(t.id)).map((t: any) => ({
            id: t.id,
            property_id: id,
            name: t.name,
            description: t.description,
            price_per_night: t.price_per_night,
            max_guests: t.max_guests,
            images: (t.images && t.images.length > 0) ? t.images : property.images,
            videos: [],
            is_active: true,
            room_type: null,
            created_at: t.created_at,
            updated_at: t.updated_at,
        })) as typeof rooms;
        availability = pooledAvailability;
    }

    // Build the `${room_id}|${date}` set of unavailable cells for the apartment
    // booking engine, applying the SAME expired-hold filter used above.
    const unavailable: string[] = (availability as { room_id: string; date: string; status: string }[])
        .filter((slot) => slot.status !== 'available')
        .map((slot) => `${slot.room_id}|${slot.date}`);

    // Fetch similar properties (same area, exclude current)
    const { data: similarProperties } = await admin()
        .from('properties')
        .select('id, name, description, city, state, area, price_per_night, amenities, images, max_guests, type, thumbnail, category, minimum_stay, is_active, rooms(id, price_per_night, max_guests)')
        .eq('area', property.area)
        .eq('is_active', true)
        .neq('id', id)
        .limit(4);

    // Fetch site settings (contact numbers)
    const { data: settingsData } = await supabase
        .from('site_settings')
        .select('key, value')
        .in('key', ['contact_phone', 'contact_whatsapp']);

    const settings: Record<string, string> = {};
    for (const row of settingsData || []) {
        settings[row.key] = row.value as string;
    }

    const baseUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://9jarooms.com';

    // Online booking: on for everyone once an admin switches it on; until then only admins see the
    // form (to make one real test payment first). A listing with no address never takes money.
    const onlineOpen = await onlineBookingOpen(db);
    let viewerIsAdmin = false;
    if (!onlineOpen) {
        const { data: { user: viewer } } = await supabase.auth.getUser();
        if (viewer) viewerIsAdmin = !!(await db.from('user_roles').select('role').eq('user_id', viewer.id).eq('role', 'admin').maybeSingle()).data;
    }
    const hasAddress = !!String(property.address || '').trim();

    return (
        <>
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{
                    __html: safeJsonLd({
                        "@context": "https://schema.org",
                        "@type": "LodgingBusiness",
                        "name": publicName,
                        "description": publicAbout || `Shortlet in ${property.area}, Abuja`,
                        "image": property.thumbnail || property.images?.[0],
                        "url": `${baseUrl}/property/${property.id}`,
                        "address": {
                            "@type": "PostalAddress",
                            "addressLocality": property.area,
                            "addressRegion": "Abuja, FCT",
                            "addressCountry": "NG",
                        },
                        "priceRange": property.price_per_night
                            ? `From ₦${property.price_per_night.toLocaleString()} per night`
                            : undefined,
                    }),
                }}
            />
            <Header />
            <main className="pt-20 page-enter">
                <PropertyDetailClient
                    property={safeProperty as typeof property}
                    rooms={rooms || []}
                    availability={availability || []}
                    unavailable={unavailable}
                    typeRoomNights={typeRoomNights}
                    isApartment={!!property.is_apartment}
                    wholeApartmentPrice={property.whole_apartment_price ?? null}
                    twoBedPrice={property.two_bed_price ?? null}
                    duplexData={duplexData}
                    contactPhone={settings.contact_phone || '09067779344'}
                    contactWhatsapp={settings.contact_whatsapp || '09067779344'}
                    similarProperties={(similarProperties || []).map((s: any) => ({ ...s, name: publicPropertyName(s), ...('description' in s ? { description: publicDescription(s.description) } : {}) }))}
                    canBook={(onlineOpen || viewerIsAdmin) && hasAddress}
                    onlineOpen={onlineOpen}
                />
            </main>
        </>
    );
}
