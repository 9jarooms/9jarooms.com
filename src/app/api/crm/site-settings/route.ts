import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireCrm } from '@/lib/auth/require-crm';
import { audit } from '@/lib/booking/crm-ops';
import { pushToAdmins } from '@/lib/push';
import { ownImage } from '@/lib/own-image';

// The few things on the public website an admin can change here: contact numbers, the home page
// category photos, the online booking switch and the booking terms guests agree to when they pay.
// Fixed list on purpose: the bank account has its own route, nothing else is writable.
const phone = z.string().trim().regex(/^[+\d][\d\s-]{6,19}$/, 'Enter a phone number');
const photo = ownImage.or(z.literal(''));
const schema = z.discriminatedUnion('key', [
    z.object({ key: z.literal('contact_phone'), value: phone }),
    z.object({ key: z.literal('contact_whatsapp'), value: phone }),
    z.object({ key: z.literal('category_thumbnails'), value: z.object({ budget: photo, standard: photo, luxury: photo }) }),
    z.object({ key: z.literal('online_booking'), value: z.object({ enabled: z.boolean() }) }),
    z.object({ key: z.literal('booking_policies'), value: z.string().trim().max(8000) }),
]);
const KEYS = ['contact_phone', 'contact_whatsapp', 'category_thumbnails', 'online_booking', 'booking_policies'];

async function admin() {
    const auth = await requireCrm();
    if ('error' in auth) return { res: NextResponse.json({ error: auth.error }, { status: auth.status }) };
    if (auth.role !== 'admin') return { res: NextResponse.json({ error: 'Only an admin can change these' }, { status: 403 }) };
    return { auth };
}

export async function GET() {
    const { auth, res } = await admin();
    if (!auth) return res;
    const { data } = await auth.adminClient!.from('site_settings').select('key, value').in('key', KEYS);
    return NextResponse.json({ settings: Object.fromEntries((data || []).map(r => [r.key, r.value])) });
}

export async function PATCH(request: NextRequest) {
    const { auth, res } = await admin();
    if (!auth) return res;
    const parsed = schema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid input' }, { status: 400 });
    const { key, value } = parsed.data;
    const supabase = auth.adminClient!;
    const { error } = await supabase.from('site_settings').upsert({ key, value }, { onConflict: 'key' });
    if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 });
    if (key === 'category_thumbnails') {
        await audit(supabase, auth.user!.id, null, 'site_changed', { what: 'home page category photos' });
    } else if (key === 'online_booking') {
        // guests start paying on the website (or stop): never silent
        const on = (value as { enabled: boolean }).enabled;
        await audit(supabase, auth.user!.id, null, 'site_changed', { what: 'online booking', to: on ? 'on' : 'off' });
        await pushToAdmins(supabase, on ? 'Online booking switched ON' : 'Online booking switched OFF', on ? 'Guests can now book and pay on the website.' : 'Guests can no longer pay on the website.', auth.user!.id);
    } else if (key === 'booking_policies') {
        // the terms every paying guest agrees to: the old text is kept in the log
        await audit(supabase, auth.user!.id, null, 'site_changed', { what: 'booking terms', text: value });
        await pushToAdmins(supabase, 'Booking terms changed', 'The terms guests agree to when they pay were edited.', auth.user!.id);
    } else {
        // guests call this number: a changed one is never silent
        const what = key === 'contact_phone' ? 'contact phone' : 'WhatsApp number';
        await audit(supabase, auth.user!.id, null, 'site_changed', { what, to: value });
        await pushToAdmins(supabase, `Website ${what} changed`, String(value), auth.user!.id);
    }
    return NextResponse.json({ success: true });
}
