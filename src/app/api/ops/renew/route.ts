import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOps, canAccessProperty, type OpsAuth } from '@/lib/auth/require-ops';
import { renewalPlan, renewalPrice, renewByTransfer, MAX_RENEW_NIGHTS } from '@/lib/booking/renew';

// Renew a guest who is already inside a website room and paid the team by transfer
// (lib/booking/renew.ts has the rule). GET prices the extra nights for the form; POST saves it.

async function scoped(auth: OpsAuth, bookingId: string) {
    const { data: b } = await auth.adminClient.from('bookings').select('id, property_id').eq('id', bookingId).maybeSingle();
    if (!b) return { error: 'Booking not found', status: 404 } as const;
    if (!canAccessProperty(auth, b.property_id)) return { error: 'Forbidden: not your property', status: 403 } as const;
    return { ok: true } as const;
}

const uuid = z.string().uuid();

export async function GET(request: NextRequest) {
    const auth = await requireOps();
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const id = uuid.safeParse(request.nextUrl.searchParams.get('bookingId'));
    const nights = Math.round(Number(request.nextUrl.searchParams.get('nights') || 1));
    if (!id.success || !Number.isFinite(nights) || nights < 1 || nights > MAX_RENEW_NIGHTS) return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
    const s = await scoped(auth, id.data);
    if ('error' in s) return NextResponse.json({ error: s.error }, { status: s.status });
    const plan = await renewalPlan(auth.adminClient, id.data);
    if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: plan.status });
    return NextResponse.json(await renewalPrice(auth.adminClient, plan, nights));
}

const schema = z.object({
    bookingId: uuid,
    nights: z.number().int().min(1).max(MAX_RENEW_NIGHTS),
    totalAmount: z.number().positive().max(100_000_000).optional().nullable(),
    payment: z.object({
        amount: z.number().positive().max(100_000_000),
        method: z.string().max(40),
        reference: z.string().trim().max(80).optional().nullable(),
    }),
    force: z.boolean().optional(),
});

export async function POST(request: NextRequest) {
    const auth = await requireOps();
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Check the nights, the amount and how it was paid.' }, { status: 400 });
    const s = await scoped(auth, parsed.data.bookingId);
    if ('error' in s) return NextResponse.json({ error: s.error }, { status: s.status });
    const { bookingId, ...input } = parsed.data;
    const r = await renewByTransfer(auth.adminClient, bookingId, input, auth.user.id);
    if (!r.ok) return NextResponse.json({ error: r.error, ...(r.warning ? { warning: r.warning } : {}) }, { status: r.status });
    return NextResponse.json({ success: true, ...r });
}
