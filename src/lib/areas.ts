// Where our areas are, for the search page and the room pages (14 Dec 2026).
// The map shows the NEIGHBOURHOOD (a circle around the area), never the building: the exact address
// is still sent only once the guest has paid.
//
// Points: OpenStreetMap (Nominatim), rounded to the neighbourhood. Drive distance and time: OpenStreetMap
// routing (OSRM) on 14 Dec 2026, no traffic; the minutes shown add half again for normal Abuja traffic,
// rounded to 5. Approximate on purpose: say "about".

export type LatLng = [number, number];

export interface AreaInfo {
    name: string;
    at: LatLng;            // the middle of the neighbourhood
    radius: number;        // metres: the circle drawn on the map
    toCentral: { km: number; min: number };
    toWuse2: { km: number; min: number };
}

export const LANDMARKS: { name: string; short: string; at: LatLng }[] = [
    { name: 'Central Area (CBD)', short: 'Central Area', at: [9.057, 7.491] },
    { name: 'Wuse 2', short: 'Wuse 2', at: [9.0765, 7.473] },
];

// no traffic minutes x 1.5, rounded up to the next 5
const mins = (raw: number) => Math.max(5, Math.ceil((raw * 1.5) / 5) * 5);

export const AREAS: Record<string, AreaInfo> = {
    garki: { name: 'Garki', at: [9.032, 7.478], radius: 1100, toCentral: { km: 4.2, min: mins(6) }, toWuse2: { km: 8.5, min: mins(9) } },
    kaura: { name: 'Kaura', at: [9.006, 7.442], radius: 1000, toCentral: { km: 10.7, min: mins(14) }, toWuse2: { km: 13, min: mins(14) } },
    wuye: { name: 'Wuye', at: [9.0498, 7.4425], radius: 900, toCentral: { km: 6.3, min: mins(9) }, toWuse2: { km: 6.4, min: mins(8) } },
    'wuse 2': { name: 'Wuse 2', at: [9.0765, 7.473], radius: 900, toCentral: { km: 4.3, min: mins(6) }, toWuse2: { km: 0, min: 0 } },
};

export const areaInfo = (area: string | null | undefined): AreaInfo | null => {
    const k = (area || '').trim().toLowerCase();
    if (AREAS[k]) return AREAS[k];
    // "Area 2 Garki" and "Area 3 Garki" are inside Garki: show the Garki neighbourhood
    const part = Object.keys(AREAS).find(x => new RegExp(`(^|\\s)${x}($|\\s)`).test(k));
    return part ? AREAS[part] : null;   // an area we have no point for gets no circle (never a guess)
};

// "About 10 min (4 km) to the Central Area"
export const distanceLine = (a: AreaInfo, to: 'central' | 'wuse2' = 'central') => {
    const d = to === 'central' ? a.toCentral : a.toWuse2;
    return d.km ? `about ${d.min} min (${Math.round(d.km)} km) to ${to === 'central' ? 'the Central Area' : 'Wuse 2'}` : null;
};
