// Tests only: a small in-memory stand-in for Supabase, with the one rule that matters for double
// bookings (one calendar row per room and night) and a random pause before every answer, so requests
// made at the same moment really do interleave the way they can on the live site.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;
const FK: Record<string, string> = { booking: 'booking_id', room: 'room_id', property: 'property_id', type: 'room_type_id', room_type: 'room_type_id', owner: 'owner_id' };
const TABLE: Record<string, string> = { booking: 'bookings', room: 'rooms', property: 'properties', type: 'room_types', room_type: 'room_types', owner: 'owners' };
const CHILD_KEY: Record<string, string> = { properties: 'property_id' };
const UNIQUE: Record<string, (r: Row) => string | null> = {
    availability: r => `${r.room_id}|${r.date}`,
    booking_payments: r => r.paystack_reference || null,
    transactions: r => r.paystack_reference || null,
    bookings: r => r.client_request_id || null,
};

export function fakeDb(seed: Record<string, Row[]>, pause = true) {
    let n = 0;
    const tables: Record<string, Row[]> = {};
    for (const [k, v] of Object.entries(seed)) tables[k] = v.map(r => ({ ...r }));
    const t = (name: string) => (tables[name] ||= []);
    const wait = () => new Promise<void>(r => pause ? setTimeout(r, Math.random() * 4) : r());
    const get = (r: Row, col: string): any => {
        if (col.includes('->>')) { const [a, b] = col.split('->>'); return r[a]?.[b]; }
        if (col.includes('.')) { const [a, b] = col.split('.'); return t(TABLE[a]).find(x => x.id === r[FK[a]])?.[b]; }
        return r[col];
    };
    const embed = (name: string, r: Row, cols: string) => {
        const out = { ...r };
        for (const m of cols.matchAll(/(\w+):(\w+)(?:!inner)?\(/g)) {
            const hit = t(m[2]).find(x => x.id === r[FK[m[1]]]);
            out[m[1]] = hit ? { ...hit } : null;
            if (m[1] === 'property' && out.property) out.property.owner = null;
        }
        // one-to-many, e.g. properties: rooms(...), room_types(...)
        const parentKey = CHILD_KEY[name];
        if (parentKey) for (const m of cols.matchAll(/(?:^|[\s,])(\w+)\(/g)) out[m[1]] = t(m[1]).filter(x => x[parentKey] === r.id).map(x => ({ ...x }));
        return out;
    };
    const from = (name: string) => {
        const filters: ((r: Row) => boolean)[] = [];
        let op: 'select' | 'insert' | 'update' | 'delete' = 'select', payload: any = null, cols = '*', head = false, one = false, max = Infinity, ignoreDup = false, skip = 0, conflict: string | null = null;
        const run = async () => {
            await wait();
            const rows = t(name);
            if (op === 'insert') {
                const added: Row[] = [];
                for (const r of Array.isArray(payload) ? payload : [payload]) {
                    const same = conflict ? rows.find(x => x[conflict!] === r[conflict!]) : null;
                    if (same) { Object.assign(same, r); added.push(same); continue; }   // upsert on conflict: update the row
                    const key = UNIQUE[name]?.(r);
                    if (key && rows.some(x => UNIQUE[name](x) === key)) { if (ignoreDup) continue; return { data: null, error: { message: 'duplicate key value violates unique constraint' } }; }
                    const row = { id: `${name}-${++n}`, created_at: new Date().toISOString(), at: new Date().toISOString(), ...r };
                    rows.push(row); added.push(row);
                }
                return { data: one ? { ...added[0] } : added, error: null };
            }
            let hit = rows.filter(r => filters.every(f => f(r)));
            if (op === 'delete') { tables[name] = rows.filter(r => !hit.includes(r)); return { data: hit, error: null }; }
            if (op === 'update') hit.forEach(r => Object.assign(r, payload));
            const count = hit.length;
            hit = hit.slice(skip, skip + max).map(r => embed(name, r, cols));
            if (head) return { data: null, count, error: null };
            return { data: one ? hit[0] ?? null : hit, count, error: null };
        };
        const q: any = {
            select: (c = '*', o?: { head?: boolean }) => { cols = c; head = !!o?.head; return q; },
            insert: (p: any) => { op = 'insert'; payload = p; return q; },
            upsert: (p: any, o?: any) => { op = 'insert'; payload = p; ignoreDup = !!o?.ignoreDuplicates; conflict = o?.onConflict && !o?.ignoreDuplicates ? o.onConflict : null; return q; },
            update: (p: any) => { op = 'update'; payload = p; return q; },
            delete: () => { op = 'delete'; return q; },
            eq: (c: string, v: any) => { filters.push(r => get(r, c) === v); return q; },
            neq: (c: string, v: any) => { filters.push(r => get(r, c) !== v); return q; },
            in: (c: string, v: any[]) => { filters.push(r => v.includes(get(r, c))); return q; },
            is: (c: string, v: any) => { filters.push(r => (get(r, c) ?? null) === v); return q; },
            not: (c: string, _o: string, v: any) => { filters.push(r => (get(r, c) ?? null) !== v); return q; },
            lt: (c: string, v: any) => { filters.push(r => get(r, c) < v); return q; },
            lte: (c: string, v: any) => { filters.push(r => get(r, c) <= v); return q; },
            gt: (c: string, v: any) => { filters.push(r => get(r, c) > v); return q; },
            gte: (c: string, v: any) => { filters.push(r => get(r, c) >= v); return q; },
            // case-blind match, % = anything (a backslash before % or _ means that character itself)
            ilike: (c: string, v: string) => {
                const re = new RegExp('^' + v.replace(/\\([%_\\])|[.*+?^${}()|[\]\\]|%|_/g, (m, lit) => lit ? lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : m === '%' ? '.*' : m === '_' ? '.' : '\\' + m) + '$', 'i');
                filters.push(r => re.test(String(get(r, c) ?? '')));
                return q;
            },
            or: (s: string) => {
                const parts = s.split(',').map(p => p.match(/^(\w+)\.(eq|ilike)\.(.*)$/)!).filter(Boolean);
                filters.push(r => parts.some(([, c, o, v]) => o === 'eq' ? String(r[c]) === v.replace(/"/g, '') : String(r[c] || '').toLowerCase().endsWith(v.replace(/%/g, '').toLowerCase())));
                return q;
            },
            order: () => q,
            limit: (x: number) => { max = x; return q; },
            range: (a: number, b: number) => { skip = a; max = b - a + 1; return q; },
            single: () => { one = true; return q; },
            maybeSingle: () => { one = true; return q; },
            then: (ok: any, bad: any) => run().then(ok, bad),
        };
        return q;
    };
    return { get tables() { return tables; }, from, auth: { admin: { getUserById: async () => ({ data: { user: null } }) } } } as any;
}
