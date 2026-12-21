import { NextRequest, NextResponse } from 'next/server';
import { requireCrm } from '@/lib/auth/require-crm';
import { canSeeVisits, loadVisits, summarise } from '@/lib/visits';

// The numbers for /crm/visitors. The owner's sign-in only (lib/visits.ts): everyone else, staff
// included, gets "not found".

const DAY = 86_400_000;
export async function GET(request: NextRequest) {
    const auth = await requireCrm();
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!canSeeVisits(auth.user!.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const p = new URL(request.url).searchParams;
    const range = ['today', 'yesterday', '7d', '30d'].includes(p.get('range') || '') ? p.get('range')! : 'today';
    // days are Lagos days (one hour ahead of UTC, all year)
    const midnight = Math.floor((Date.now() + 3_600_000) / DAY) * DAY - 3_600_000;
    const since = range === 'today' ? midnight : range === 'yesterday' ? midnight - DAY : range === '7d' ? midnight - 6 * DAY : midnight - 29 * DAY;
    const until = range === 'yesterday' ? midnight : Date.now() + 60_000;
    try {
        const rows = await loadVisits(auth.adminClient!, new Date(since).toISOString(), new Date(until).toISOString());
        return NextResponse.json({ range, at: new Date().toISOString(), ...summarise(rows, { page: p.get('page') || undefined, staff: p.get('staff') === '1' }) }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (e) {
        return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load the visits' }, { status: 500 });
    }
}
