import { NextRequest, NextResponse } from 'next/server';
import { requireCrm } from '@/lib/auth/require-crm';
import { inScope, NOT_YOURS } from '@/lib/auth/scope';
import { audit } from '@/lib/booking/crm-ops';
import { pushToAdmins } from '@/lib/push';
import { z } from 'zod';

// Edit a single physical unit (e.g. Kaura "6A") straight from the calendar:
// its code, display name, nightly price, or active state.
const patchSchema = z.object({
    unitCode: z.string().trim().min(1).max(20).optional().nullable(),
    name: z.string().trim().min(1).max(80).optional(),
    pricePerNight: z.number().positive().optional(),
    isActive: z.boolean().optional(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requireCrm({ caretakers: true });
    if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const supabase = auth.adminClient!;
    const { id } = await params;

    const parsed = patchSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: 'Invalid input', details: parsed.error.format() }, { status: 400 });
    const body = parsed.data;
    if (auth.propertyIds) {
        const { data: own } = await supabase.from('rooms').select('property_id').eq('id', id).maybeSingle();
        if (!inScope(auth.propertyIds, own?.property_id)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
    }

    const update: Record<string, unknown> = {};
    if (body.unitCode !== undefined) update.unit_code = body.unitCode || null;
    if (body.name !== undefined) update.name = body.name;
    if (body.pricePerNight !== undefined) update.price_per_night = body.pricePerNight;
    // switching a room off goes through Remove (it checks for current and upcoming bookings)
    if (body.isActive === false) return NextResponse.json({ error: 'Use Remove on the Rooms page to take a room out of use' }, { status: 400 });
    if (body.isActive !== undefined) update.is_active = body.isActive;

    if (body.unitCode) {
        // a room name is unique within its property (bookings, the daily log and staff go by it)
        const { data: me } = await supabase.from('rooms').select('property_id').eq('id', id).single();
        const { data: clash } = await supabase.from('rooms').select('id').eq('property_id', me?.property_id).eq('is_active', true)
            .ilike('unit_code', body.unitCode.replace(/[%_\\]/g, c => '\\' + c)).neq('id', id).limit(1);
        if (clash?.length) return NextResponse.json({ error: `This property already has a room called ${body.unitCode}` }, { status: 409 });
    }
    if (Object.keys(update).length === 0) return NextResponse.json({ success: true, unchanged: true });

    const { data: before } = await supabase.from('rooms').select('unit_code, name, price_per_night, is_active').eq('id', id).single();
    const { data, error } = await supabase.from('rooms').update(update).eq('id', id).select('id, unit_code, name, price_per_night, is_active').single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (before && body.pricePerNight !== undefined && Number(before.price_per_night) !== body.pricePerNight) {
        await audit(supabase, auth.user!.id, null, 'price_changed', { what: before.unit_code || before.name, from: Number(before.price_per_night), to: body.pricePerNight });
        await pushToAdmins(supabase, 'Price changed', `${before.unit_code || before.name}: ₦${Math.round(Number(before.price_per_night)).toLocaleString('en-NG')} → ₦${Math.round(body.pricePerNight).toLocaleString('en-NG')} a night`, auth.user!.id);
    }
    if (before && body.isActive === true && before.is_active === false) {
        await audit(supabase, auth.user!.id, null, 'rooms_added', { rooms: before.unit_code || before.name, property: 'use again' });
        await pushToAdmins(supabase, 'Room back in use', `${before.unit_code || before.name} at ₦${Math.round(Number(before.price_per_night)).toLocaleString('en-NG')} a night`, auth.user!.id);
    }
    if (before && body.unitCode && before.unit_code !== body.unitCode) await audit(supabase, auth.user!.id, null, 'room_renamed', { what: before.unit_code, to: body.unitCode });
    return NextResponse.json({ success: true, unit: data });
}
