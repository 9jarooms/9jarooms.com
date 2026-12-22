import { inngest } from '../client';
import { WEBSITE_HOLD_MINUTES } from '@/lib/booking/hold';
import { createAdminClient } from '@/lib/supabase/server';
import { verifyPayment } from '@/lib/paystack';
import { confirmPaidBooking, announcePayment } from '@/lib/booking/payment-confirmed';
import { findClashes, clashText } from '@/lib/booking/conflicts';
import { audit } from '@/lib/booking/crm-ops';
import { pushToAdmins } from '@/lib/push';
import { autoCheckoutWebsiteRooms } from '@/lib/booking/auto-checkout';

// Cron: Expire unpaid bookings and holds once expires_at passes (HOLD_MINUTES)
export const expirePendingBookings = (inngest as any).createFunction(
    {
        id: 'expire-pending-bookings',
        name: 'Expire Pending Bookings',
        triggers: { cron: '*/5 * * * *' }, // Run every 5 minutes
    },
    async ({ step }: any) => {
        const supabase = createAdminClient();

        // Website checkouts about to run out: ask Paystack BEFORE the hold lapses (review 22 Dec 2026).
        // From the second a hold runs out its room is on sale again, and this job only comes round every
        // 5 minutes, so a guest in the middle of a bank transfer could lose the room to someone else in
        // between. A payment that went through is confirmed now; one in progress gets its one extension
        // while the nights are still held. The window is wider than the 5 minutes between runs, so every
        // checkout is looked at at least once before its time is up.
        await step.run('protect-payers', async () => {
            const { data, error } = await supabase
                .from('bookings')
                .select('id, paystack_reference, paystack_access_code, created_at, hold_extended_at')
                .eq('status', 'pending')
                .gte('expires_at', new Date().toISOString())
                .lt('expires_at', new Date(Date.now() + 6 * 60 * 1000).toISOString())
                .is('hold_extended_at', null)
                .not('paystack_access_code', 'is', null)
                .limit(50);
            if (error) { console.warn('[expire] could not read the checkouts about to run out', error.message); return 0; }
            let helped = 0;
            for (const b of (data || []) as any[]) {
                if (!b.paystack_reference) continue;
                try {
                    const v = await verifyPayment(b.paystack_reference);
                    const st = v?.data?.status;
                    if (st === 'success') {
                        const r = await confirmPaidBooking(supabase, { reference: b.paystack_reference, amountKobo: v.data.amount, currency: v.data.currency, raw: v.data });
                        await announcePayment(supabase, r);
                        helped++;
                    } else if (['ongoing', 'pending', 'processing', 'queued'].includes(String(st)) && Date.now() - new Date(b.created_at).getTime() < 60 * 60 * 1000) {
                        // the same one extension as below, given while the room is still theirs
                        await supabase.from('bookings').update({ expires_at: new Date(Date.now() + WEBSITE_HOLD_MINUTES * 60 * 1000).toISOString(), hold_extended_at: new Date().toISOString() })
                            .eq('id', b.id).eq('status', 'pending').is('hold_extended_at', null);
                        helped++;
                    }
                } catch (e: any) {
                    console.warn('[expire] early Paystack check failed for', b.paystack_reference, e?.message);
                }
            }
            return helped;
        });

        // Step 1: Find expired pending bookings
        const expiredBookings = await step.run('find-expired', async () => {
            const { data, error } = await supabase
                .from('bookings')
                .select('id, room_id, paystack_reference, paystack_access_code, created_at, hold_extended_at')
                .eq('status', 'pending')
                .lt('expires_at', new Date().toISOString());

            if (error) throw new Error(`Failed to find expired bookings: ${error.message}`);
            return data || [];
        });

        // Website card payments: before letting the room go, ask Paystack. A payment that went through
        // (webhook missed) is confirmed now; one still in progress (bank transfer / USSD inside Paystack)
        // gets 10 more minutes, up to 45 minutes in all. Only abandoned ones are released.
        const keep = await step.run('check-paystack', async () => {
            const kept: string[] = [];
            for (const b of expiredBookings as any[]) {
                if (!b.paystack_access_code || !b.paystack_reference) continue;
                try {
                    const v = await verifyPayment(b.paystack_reference);
                    const st = v?.data?.status;
                    if (st === 'success') {
                        const r = await confirmPaidBooking(supabase, { reference: b.paystack_reference, amountKobo: v.data.amount, currency: v.data.currency, raw: v.data });
                        await announcePayment(supabase, r);   // same messages as the webhook (it will find this already done)
                        kept.push(b.id);
                    } else if (['ongoing', 'pending', 'processing', 'queued'].includes(String(st)) && !b.hold_extended_at &&
                        Date.now() - new Date(b.created_at).getTime() < 60 * 60 * 1000) {
                        // once only: a checkout left open cannot keep a room locked
                        await supabase.from('bookings').update({ expires_at: new Date(Date.now() + WEBSITE_HOLD_MINUTES * 60 * 1000).toISOString(), hold_extended_at: new Date().toISOString() })
                            .eq('id', b.id).eq('status', 'pending');
                        kept.push(b.id);
                    }
                } catch (e: any) {
                    console.warn('[expire] Paystack check failed for', b.paystack_reference, e?.message);
                }
            }
            return kept;
        });

        await step.run('release-stranded-nights', async () => {
            // dead bookings (expired / cancelled / no-show) untouched for 10+ minutes with nights still
            // attached and no money on them: those nights go back on sale
            const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
            const { data: dead } = await supabase.from('bookings').select('id')
                .in('status', ['expired', 'cancelled', 'no_show']).lt('updated_at', cutoff).gt('check_out', new Date().toISOString().slice(0, 10)).limit(200);
            const ids = (dead || []).map((b: any) => b.id);
            if (!ids.length) return 0;
            const { data: paid } = await supabase.from('booking_payments').select('booking_id').in('booking_id', ids);
            const withMoney = new Set((paid || []).map((p: any) => p.booking_id));
            const free = ids.filter((id: string) => !withMoney.has(id));
            if (free.length) await supabase.from('availability').delete().in('booking_id', free);
            return free.length;
        });

        // Double-booking watch (audit 9 Dec): two guests on one room-night, or a booking whose nights are
        // not held in the calendar. Admins are told once per problem per day; Today shows them all.
        await step.run('watch-double-bookings', async () => {
          try {
            const clashes = await findClashes(supabase);
            if (!clashes.length) return 0;
            const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
            const { data: seen } = await supabase.from('audit_log').select('detail').eq('action', 'clash_alert').gte('at', since).limit(2000);
            const told = new Set((seen || []).map((r: any) => r.detail?.key));
            const fresh = clashes.filter(c => !told.has(c.key));
            if (!fresh.length) return 0;
            // written before the push, so a retried run never sends the same alert twice
            for (const c of fresh) await audit(supabase, null, c.bookings[0].id, 'clash_alert', { key: c.key, text: clashText(c) });
            if (fresh.length <= 3) {
                for (const c of fresh) await pushToAdmins(supabase, c.kind === 'two_guests' ? 'Double booking' : 'Booking not holding its room', clashText(c));
            } else {
                await pushToAdmins(supabase, `${fresh.length} booking problems`, `${clashText(fresh[0])}, and ${fresh.length - 1} more. Open Today to see them all.`);
            }
            return fresh.length;
          } catch (e) {
            // the watch must never stop holds from expiring
            console.warn('[expire] double-booking watch failed', (e as Error)?.message);
            return 0;
          }
        });

        // website rooms check their guests out on the day, after check-out time (owner, 18 Dec 2026)
        await step.run('auto-checkout-website-rooms', async () => {
            try { return await autoCheckoutWebsiteRooms(supabase); }
            catch (e) { console.warn('[expire] auto check-out failed', (e as Error)?.message); return 0; }
        });

        if (expiredBookings.length === 0) {
            return { expired: 0 };
        }

        // Step 2: expire them, but only those still unpaid and overdue now (a payment may have
        // landed since step 1), and release the held nights of exactly those.
        const released = await step.run('mark-expired-and-release', async () => {
            const ids = expiredBookings.map((b: any) => b.id).filter((id: string) => !keep.includes(id));
            if (!ids.length) return 0;
            const { data, error } = await supabase
                .from('bookings')
                .update({ status: 'expired' })
                .in('id', ids)
                .eq('status', 'pending')
                .lt('expires_at', new Date().toISOString())
                .select('id');
            if (error) throw new Error(`Failed to expire bookings: ${error.message}`);
            const done = (data || []).map((b: any) => b.id);
            if (done.length) {
                // held nights go back on sale. "booked" nights are never touched here: a payment may be
                // confirming this booking at this very moment (a failed one puts its nights back to held)
                const { error: relErr } = await supabase.from('availability').delete().in('booking_id', done).eq('status', 'held');
                if (relErr) throw new Error(`Failed to release dates: ${relErr.message}`);
            }
            return done.length;
        });

        return { expired: released };
    }
);
