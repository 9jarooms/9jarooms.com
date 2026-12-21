import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { BOT, cleanVisit, saveVisit } from '@/lib/visits';

// Takes a visit from the landing pages' tracker (app/stay/VisitTracker.tsx) and keeps it for the
// owner's Visitors screen. Public, so it is strict: our own pages only, a cap per network, a size cap,
// and lib/visits.ts cuts everything down to a fixed shape. Always answers ok: a guest's page never
// waits on, or fails because of, tracking.

const recent = new Map<string, { n: number; until: number }>();
const ok = () => NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });

export async function POST(req: Request) {
    try {
        const ua = req.headers.get('user-agent') || '';
        if (!ua || BOT.test(ua)) return ok();
        // sent by our own page, not from another site
        const origin = req.headers.get('origin');
        if (origin) { try { if (new URL(origin).host !== req.headers.get('host')) return ok(); } catch { return ok(); } }

        const ip = (req.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();
        const now = Date.now();
        if (recent.size > 5000) recent.clear();
        const seen = recent.get(ip);
        if (seen && seen.until > now) { if (++seen.n > 400) return ok(); }
        else recent.set(ip, { n: 1, until: now + 10 * 60 * 1000 });

        const text = await req.text();
        if (text.length > 40_000) return ok();
        const visit = cleanVisit(JSON.parse(text), req.headers);
        if (visit) await saveVisit(createAdminClient(), visit.sid, visit.detail);
    } catch (e) { console.error('[visit]', e instanceof Error ? e.message : e); }
    return ok();
}
