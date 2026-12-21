import { NextResponse } from 'next/server';
import { browserOf, capiReady, sendMetaEvent } from '@/lib/meta-capi';

// The server copy of a Lead (a WhatsApp tap on the /stay ad pages), for the Meta Conversions API.
// Takes no personal data: only the room, the nights and Meta's own browser cookies. Only Lead is
// accepted here; Purchase is sent by the server itself when Paystack confirms the money.

const recent = new Map<string, { n: number; until: number }>();

// on or off, nothing else: lets us check the live site without sending Meta a made-up lead
export async function GET() {
    return NextResponse.json({ capi: await capiReady() }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
    const ip = (req.headers.get('x-forwarded-for') || 'local').split(',')[0].trim();
    const now = Date.now();
    if (recent.size > 5000) recent.clear();
    const seen = recent.get(ip);
    if (seen && seen.until > now) { if (++seen.n > 20) return NextResponse.json({ ok: false }, { status: 429 }); }
    else recent.set(ip, { n: 1, until: now + 10 * 60 * 1000 });

    const b = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!b || b.event !== 'Lead' || typeof b.id !== 'string' || !/^lead-[A-Za-z0-9-]{8,80}$/.test(b.id)) return NextResponse.json({ ok: false }, { status: 400 });
    const url = typeof b.url === 'string' && /^https:\/\/(www\.)?9jarooms\.com\//.test(b.url) ? b.url.slice(0, 300) : null;
    const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : undefined);
    const value = typeof b.value === 'number' && b.value > 0 && b.value < 10_000_000 ? Math.round(b.value) : undefined;
    const r = await sendMetaEvent({
        name: 'Lead', id: b.id, url, browser: browserOf(req),
        data: { content_name: str(b.content_name, 80), content_category: str(b.page, 40), ...(value ? { value, currency: 'NGN' } : {}) },
    });
    return NextResponse.json({ ok: true, sent: r.sent });
}
