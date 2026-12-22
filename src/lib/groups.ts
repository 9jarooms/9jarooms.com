import 'server-only';
import { createAdminClient } from '@/lib/supabase/admin';
import { readAllIn } from '@/lib/supabase/read-all';
import { lagosToday } from '@/lib/booking/hold';
import { addDays, CALENDAR_DAYS } from '@/lib/booking/limits';
import { websiteRoomIds } from '@/lib/booking/website-rooms';
import { cleanTypeName, publicTitle } from '@/lib/public-names';
import { appliedRules, type DiscountRuleLite } from '@/lib/booking/limits';

// ROOM GROUPS — how the website sells rooms (owner decision, 9 Dec 2026).
// A guest does not pick "room R3 for ₦25k"; they pick a GROUP: "Studio in Garki, ₦35,000".
// Every room in a group is the same room type: same furniture, same finish, same price.
//
// A website group is built from the room types ("groups") the team already manages in the console
// (Rooms & prices): room types that are switched on, in a listing that is on the website, with the
// SAME area + SAME name + SAME price become ONE card. So:
//   - three Garki buildings that each have a "Studio" group at ₦35,000 show as one "Studio in Garki" card;
//   - a room at a different price is never folded in (Kaura's ₦30k and ₦40k rooms stay separate cards).
// The team fixes the data in the console; nothing here needs code changes when rooms move.
//
// When a guest books, the group page picks the building (listing) and room type that has a free room
// for every night, so the guest's confirmation carries that building's address.

export type GroupMember = {
    propertyId: string;
    roomTypeId: string;
    unitIds: string[];
    live: boolean;              // the listing is on the website (false only in local preview)
    checkIn: string | null;
    checkOut: string | null;
    deals?: DiscountRuleLite[];
};

export type RoomGroup = {
    slug: string;
    name: string;               // "Studio" (the room type's name without the area)
    area: string;               // "Area 2 Garki"
    title: string;              // "Studio in Area 2 Garki"
    rawSlug: string;            // the address this group had before 18 Dec 2026 (old links still open)
    price: number;
    images: string[];
    includes: string[];         // what every room in the group has
    summary: string | null;
    maxGuests: number | null;
    rooms: number;              // how many rooms of this type we run
    buildings: number;
    members: GroupMember[];
    live: boolean;              // at least one member can take bookings
    deals: DiscountRuleLite[];  // long-stay rules EVERY building of the group applies (none if they differ)
};

type Preview = {
    showProperties?: string[];
    properties?: Record<string, { area?: string }>;
    hideTypes?: string[];
    types?: Record<string, { name?: string }>;
    groups?: Record<string, { images?: string[]; includes?: string[]; summary?: string }>;
};

// Local preview (never in production): lets the owner see the groups before the team fixes the data.
async function loadPreview(): Promise<Preview | null> {
    if (process.env.NODE_ENV === 'production') return null;
    try {
        const fs = await import('node:fs/promises');
        const path = await import('node:path');
        return JSON.parse(await fs.readFile(path.join(process.cwd(), 'preview.local.json'), 'utf8'));
    } catch {
        return null;
    }
}

export const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export const groupSlug = (area: string, name: string, price: number) => `${slugify(area)}-${slugify(name)}-${Math.round(price)}`;


const cleanArea = (a: string | null | undefined) => {
    const v = (a || '').trim();
    return !v || v.toLowerCase() === 'abuja' ? 'Abuja' : v;
};

// allRooms: every room the business runs, not only the website rooms (the /stay ad page shows them all;
// the ones that are not website rooms are asked for on WhatsApp, never sold online)
export async function loadGroups(opts: { allRooms?: boolean } = {}): Promise<RoomGroup[]> {
    const supabase = createAdminClient();
    const preview = await loadPreview();
    const show = new Set(preview?.showProperties || []);
    // the pilot: only the rooms ticked as website rooms are sold here (none ticked yet = all)
    const only = opts.allRooms ? null : await websiteRoomIds(supabase);
    const hide = new Set(preview?.hideTypes || []);

    const { data: props } = await supabase
        .from('properties')
        .select('id, name, area, is_active, is_deleted, merged_into, amenities, images, thumbnail, check_in_time, check_out_time, description, discount_rules, room_types(id, name, price_per_night, images, is_active, max_guests, description, sort_order), rooms(id, room_type_id, is_active)')
        .neq('is_deleted', true);

    const map = new Map<string, RoomGroup & { _amen: string[][]; _imgs: string[] }>();
    for (const p of (props || []) as any[]) {
        if (p.merged_into) continue;
        const live = !!p.is_active;
        if (!live && !show.has(p.id)) continue;
        const area = cleanArea(preview?.properties?.[p.id]?.area || p.area);
        for (const t of (p.room_types || []) as any[]) {
            if (!t.is_active || hide.has(t.id)) continue;
            const unitIds = ((p.rooms || []) as any[]).filter(r => r.is_active && r.room_type_id === t.id && (!only || only.has(r.id))).map(r => r.id);
            if (unitIds.length === 0) continue;
            const rawName = (preview?.types?.[t.id]?.name || t.name || '').trim();
            const price = Number(t.price_per_night);
            if (!rawName || !(price > 0)) continue;
            // guests see "Studio in Area 2 Garki": the type's name without the area, then the area
            const name = cleanTypeName(rawName, area);
            const slug = groupSlug(area, name, price);
            let g = map.get(slug);
            if (!g) {
                g = {
                    slug, name, area, title: publicTitle(rawName, area), rawSlug: `${slugify(rawName)}-${Math.round(price)}`, price, images: [], includes: [], summary: null,
                    maxGuests: null, rooms: 0, buildings: 0, members: [], live: false, deals: [], _amen: [], _imgs: [],
                };
                map.set(slug, g);
            }
            g.members.push({ propertyId: p.id, roomTypeId: t.id, unitIds, live, checkIn: p.check_in_time, checkOut: p.check_out_time, deals: appliedRules(p.discount_rules, t.id) });
            g.rooms += unitIds.length;
            g.live = g.live || live;
            g.maxGuests = Math.max(g.maxGuests || 0, Number(t.max_guests) || 0) || null;
            g.summary = g.summary || t.description || null;
            g._imgs.push(...(t.images || []));
            if (Array.isArray(p.amenities)) g._amen.push(p.amenities.map(String));
            if (!(t.images || []).length) g._imgs.push(...(p.thumbnail ? [p.thumbnail] : []), ...(p.images || []));
        }
    }

    const groups: RoomGroup[] = [];
    for (const g of map.values()) {
        const extra = preview?.groups?.[g.slug];
        g.buildings = new Set(g.members.map(m => m.propertyId)).size;
        // a long-stay price is shown only when every building a guest could be given charges it
        const sold = g.members.filter(m => m.live), rules = sold.map(m => JSON.stringify(m.deals || []));
        g.deals = sold.length && rules.every(r => r === rules[0]) ? (sold[0].deals || []) : [];
        g.images = extra?.images?.length ? extra.images : [...new Set(g._imgs.filter(Boolean))];
        // "What every room has" = only what EVERY building in the group lists (never promise what one lacks)
        const amen = g._amen.length ? g._amen.reduce((a, b) => a.filter(x => b.includes(x))) : [];
        g.includes = extra?.includes?.length ? extra.includes : amen;
        g.summary = extra?.summary || g.summary;
        const { _amen, _imgs, ...clean } = g;
        void _amen; void _imgs;
        groups.push(clean);
    }
    // areas in a fixed, familiar order, then cheapest first inside an area
    const areaOrder = ['Area 2 Garki', 'Area 3 Garki', 'Garki', 'Kaura', 'Wuye', 'Wuse 2', 'Wuse'];
    const rank = (a: string) => { const i = areaOrder.indexOf(a); return i === -1 ? 99 : i; };
    return groups.sort((a, b) => rank(a.area) - rank(b.area) || a.area.localeCompare(b.area) || b.price - a.price);
}

// A link made before the names changed ("garki-studio-garki-35000", "garki-studio-room-wuye-40000"):
// the group whose old name and price it ends with, the one on the website first.
export function findOldGroup(groups: RoomGroup[], slug: string): RoomGroup | null {
    const ends = (tail: string) => slug === tail || slug.endsWith(`-${tail}`);
    const hits = groups.filter(g => ends(g.rawSlug) || ends(`${slugify(g.name)}-${Math.round(g.price)}`));
    return hits.find(g => g.live) || hits[0] || null;
}

export async function loadGroup(slug: string) {
    const groups = await loadGroups();
    const group = groups.find(g => g.slug === slug);
    if (!group) return null;

    // Which nights each member (building + room type) is FULL: every one of its rooms is taken.
    // The group is full on a night only when every member is full.
    const supabase = createAdminClient();
    const unitIds = group.members.flatMap(m => m.unitIds);
    // the next CALENDAR_DAYS only, read page by page: an open-ended read was silently cut at 1,000
    // rows, showing booked nights as free (audit 9 Dec, B1-07)
    const today = lagosToday();
    const until = addDays(today, CALENDAR_DAYS);
    const raw = await readAllIn(unitIds, 150, (part, from, to) => supabase
        .from('availability')
        .select('room_id, date, status, booking:bookings(expires_at, status)')
        .in('room_id', part)
        .gte('date', today).lt('date', until)
        .order('date').order('room_id')
        .range(from, to));

    const now = Date.now();
    const taken = new Set(
        ((raw || []) as any[])
            .filter(s => s.status !== 'available')
            .filter(s => !(s.status === 'held' && s.booking?.expires_at && new Date(s.booking.expires_at).getTime() < now))
            .filter(s => !(s.booking?.status && ['cancelled', 'expired', 'no_show'].includes(s.booking.status)))
            .map(s => `${s.room_id}|${s.date}`)
    );
    const dates = [...new Set(((raw || []) as any[]).map(s => s.date as string))];

    const fullNights: Record<string, string[]> = {};
    for (const m of group.members) {
        fullNights[m.roomTypeId] = dates.filter(d => m.unitIds.every(u => taken.has(`${u}|${d}`))).sort();
    }
    // the booked nights of each room (no ids): the calendar greys partly booked nights and stops a stay
    // where no single room stays free
    const roomNights = unitIds.map(u => dates.filter(d => taken.has(`${u}|${d}`)).sort());
    return { group, others: groups.filter(g => g.slug !== slug), fullNights, roomNights };
}
