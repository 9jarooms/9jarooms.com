// Supabase returns at most 1,000 rows per request: a longer list is cut silently (audit 9 Dec, B1-07).
// readAll asks page by page until a short page comes back. The query MUST be ordered on columns
// that are unique together (for availability: date, room_id), or rows can repeat or go missing
// between pages.

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

export async function readAll<T>(page: (from: number, to: number) => Page<T>, size = 1000, max = 50_000): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; from < max; from += size) {
        const { data, error } = await page(from, from + size - 1);
        if (error) throw new Error(`Read failed: ${error.message}`);
        out.push(...(data || []));
        if (!data || data.length < size) break;
    }
    return out;
}

// Same, for a filter list too long for one URL (hundreds of ids): asks in chunks, then pages each chunk.
export async function readAllIn<T, K>(keys: K[], chunk: number, page: (part: K[], from: number, to: number) => Page<T>): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; i < keys.length; i += chunk) {
        const part = keys.slice(i, i + chunk);
        out.push(...await readAll<T>((from, to) => page(part, from, to)));
    }
    return out;
}
