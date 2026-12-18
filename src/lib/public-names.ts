// What a guest sees (owner decision, 18 Dec 2026): places are named by AREA, never by building or
// street: "Area 2 Garki", "Area 3 Garki", "Kaura", "Wuse 2", "Wuye". The staff app keeps the team's
// own names ("Area 2 - Oyo Street", "Area 2 - Ikeja Close") so two buildings can be told apart.
// The street address reaches a guest only in the confirmation, once they have paid.

const STREET = /\b(street|str|close|crescent|cres|road|rd|avenue|ave|plot|lane|drive|way|block|flat)\b/i;

// The parts of an area a room-type name may repeat: "Area 2 Garki" -> "Area 2 Garki", "Garki", "Area 2"
function areaWords(area: string): string[] {
    const a = area.trim();
    if (!a) return [];
    const out = [a];
    const m = a.match(/^(area\s+\d+)\s+(.+)$/i);
    if (m) out.push(m[2], m[1]);
    else if (/\s\d+$/.test(a)) out.push(a.replace(/\s\d+$/, ''));   // "Wuse 2" -> "Wuse"
    return out;
}
const rx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');

// "Studio Garki" in "Area 2 Garki" -> "Studio"; "Studio Room (Wuye)" -> "Studio Room";
// "Single Room Wuse 2" -> "Single Room". A name that says nothing about the area is left alone.
export function cleanTypeName(name: string | null | undefined, area: string | null | undefined): string {
    const raw = (name || '').trim();
    let v = raw;
    for (const w of areaWords(area || '')) {
        v = v.replace(new RegExp(`\\(\\s*${rx(w)}\\s*\\)`, 'ig'), ' ')
            .replace(new RegExp(`(^|[\\s,\\-])(in\\s+)?${rx(w)}(?=$|[\\s,\\-])`, 'ig'), '$1');
    }
    v = v.replace(/\s+/g, ' ').replace(/^[\s,\-]+|[\s,\-]+$/g, '').replace(/\s+(in|at)$/i, '').trim();
    return v || raw;
}

// "Studio" + "Area 2 Garki" -> "Studio in Area 2 Garki"
export const publicTitle = (name: string | null | undefined, area: string | null | undefined) => {
    const a = (area || '').trim();
    const n = cleanTypeName(name, a);
    return a ? `${n} in ${a}` : n;
};

// An area as a guest reads it. Old imported listings have other things in the field (a list of
// amenities): anything that is not a short place name counts as no area.
export const publicArea = (area: string | null | undefined) => {
    const a = (area || '').trim();
    return a.length > 30 || a.includes(',') ? '' : a;
};

// A listing's name on the website. Names the team wrote for guests ("Studio in Wuye") stay; a
// building label ("Area 2 - Oyo Street", "Area 3", "Wuse 2 Rooms") becomes its area.
export function publicPropertyName(p: { name?: string | null; area?: string | null } | null | undefined): string {
    const name = (p?.name || '').trim();
    const area = publicArea(p?.area);
    if (!area) return STREET.test(name) ? 'Our rooms' : name;
    const forGuests = /\sin\s/i.test(name) && !STREET.test(name);
    return forGuests ? name : area;
}

// Notes the team left for themselves never reach a guest.
export function publicDescription(d: string | null | undefined): string | null {
    const v = (d || '').trim();
    if (!v || /^placeholder\b/i.test(v) || /\b(occupancy log|before making it live|rename, add photos)\b/i.test(v)) return null;
    return v;
}
