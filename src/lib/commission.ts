import type { createAdminClient } from '@/lib/supabase/server';
import { paidByBooking } from '@/lib/booking/crm-ops';

// Staff commission (announcement of 1 Nov 2026):
//  - 1.5% of the whole stay on every booking a staff member takes on the platform (bookings.created_by)
//  - a viewing (the rep held the room and a caretaker showed it, bookings.viewing_with): shared 50/50
//  - it counts once the booking is closed: not cancelled/expired, and paid in full
//  - only lines management has verified are paid; a rejected line never counts
//  - monthly cap ₦200,000; ₦500,000+ calculated in a month pays a special ₦300,000 instead
//  - paid on the last calendar day of the month
// The month of a booking is the Lagos month it was taken in.

type Db = ReturnType<typeof createAdminClient>;

export const COMMISSION_RATE = 0.015;
export const MONTHLY_CAP = 200_000;
export const SPECIAL_THRESHOLD = 500_000;
export const SPECIAL_PAYOUT = 300_000;
export const COMMISSION_START = '2026-11';
const OPEN = ['confirmed', 'paid', 'checked_in', 'completed'];

export type LineState = 'awaiting_payment' | 'to_verify' | 'verified' | 'rejected';
export interface CommissionLine {
    bookingId: string; guest: string; unit: string; property: string;
    checkIn: string; checkOut: string; nights: number; takenAt: string;
    total: number; paid: number; commission: number; state: LineState;
    money: { method: string | null; amount: number; by: string | null; proof: boolean }[];   // how it was paid, for the check
    shared: boolean;        // a viewing: half of the 1.5% (the other half is the partner's)
}
export interface CommissionSummary {
    userId: string; month: string;
    lines: CommissionLine[];
    bookings: number;
    calculated: number;     // 1.5% of every closed line not rejected
    verified: number;       // of which management has verified
    pending: number;        // 1.5% of lines still waiting for full payment
    payable: number;        // what the verified lines pay this month after the cap / special rule
    special: boolean;       // verified commission reached ₦500k: the special payout applies
    nearSpecial: boolean;   // calculated (not all verified yet) has reached ₦500k
    paidOut: { amount: number; paidAt: string } | null;   // everything paid for this month so far
    due: number;            // payable minus what was already paid and any overpayment carried in
    carried: number;        // paid too much in earlier months (a line later cancelled): comes off this payout
}

export const currentMonth = () => new Date(Date.now() + 60 * 60 * 1000).toISOString().slice(0, 7);   // Lagos
export const isMonth = (m: string | null | undefined): m is string => !!m && /^\d{4}-\d{2}$/.test(m);

// Lagos month → UTC range of created_at
function monthRange(month: string) {
    const [y, m] = month.split('-').map(Number);
    const from = new Date(Date.UTC(y, m - 1, 1) - 60 * 60 * 1000).toISOString();
    const to = new Date(Date.UTC(y, m, 1) - 60 * 60 * 1000).toISOString();
    return { from, to };
}

export function payableFor(amount: number) {
    if (amount >= SPECIAL_THRESHOLD) return { payable: SPECIAL_PAYOUT, special: true };
    return { payable: Math.min(amount, MONTHLY_CAP), special: false };
}

const round = (n: number) => Math.round(n);

const nextMonth = (m: string) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7); };

// Every staff member's month (or one person's when userId is given). Money paid for a line that was
// later cancelled is not lost: it runs forward as a credit and comes off the next payouts.
export async function commissionMonth(supabase: Db, month: string, userId?: string): Promise<CommissionSummary[]> {
    const credit = new Map<string, number>();
    for (let m = COMMISSION_START; m < month; m = nextMonth(m)) {
        for (const s of await monthAsPaid(supabase, m, userId)) {
            credit.set(s.userId, Math.max((credit.get(s.userId) || 0) + (s.paidOut?.amount || 0) - s.payable, 0));
        }
    }
    return (await monthAsPaid(supabase, month, userId)).map(s => {
        const carried = credit.get(s.userId) || 0;
        return { ...s, carried, due: Math.max(s.due - carried, 0) };
    });
}

async function monthAsPaid(supabase: Db, month: string, userId?: string): Promise<CommissionSummary[]> {
    const { from, to } = monthRange(month);
    let q = supabase.from('bookings')
        .select('id, created_by, viewing_with, guest_name, check_in, check_out, nights, total_amount, status, created_at, commission_status, commission_amount, room:rooms(unit_code, name), property:properties(name)')
        .not('created_by', 'is', null).gte('created_at', from).lt('created_at', to).in('status', OPEN)
        .order('created_at', { ascending: false });
    if (userId) q = q.or(`created_by.eq.${userId},viewing_with.eq.${userId}`);
    const { data: rows } = await q;
    const list = (rows || []) as any[];
    const paid = await paidByBooking(supabase, list);
    const { data: ledger } = list.length
        ? await supabase.from('booking_payments').select('booking_id, method, amount, recorded_by, reference, receipt_path, paystack_reference').in('booking_id', list.map(b => b.id))
        : { data: [] as any[] };

    let pq = supabase.from('commission_payouts').select('user_id, amount, paid_at').eq('month', month);
    if (userId) pq = pq.eq('user_id', userId);
    const { data: payouts } = await pq;

    const byUser = new Map<string, CommissionLine[]>();
    for (const b of list) {
        const total = Number(b.total_amount || 0), p = paid[b.id] || 0;
        const state: LineState = b.commission_status === 'rejected' ? 'rejected'
            : p + 1 < total ? 'awaiting_payment'
                : b.commission_status === 'verified' ? 'verified' : 'to_verify';
        const parties = [b.created_by, ...(b.viewing_with && b.viewing_with !== b.created_by ? [b.viewing_with] : [])] as string[];
        const line: CommissionLine = {
            bookingId: b.id, guest: b.guest_name, unit: b.room?.unit_code || b.room?.name || '—', property: b.property?.name || '',
            checkIn: b.check_in, checkOut: b.check_out, nights: b.nights, takenAt: b.created_at,
            // a verified line pays the amount management checked
            total, paid: p, commission: round((b.commission_status === 'verified' && b.commission_amount != null ? Number(b.commission_amount) : total * COMMISSION_RATE) / parties.length), state, shared: parties.length > 1,
            money: (ledger || []).filter((m: any) => m.booking_id === b.id).map((m: any) => ({ method: m.method, amount: Number(m.amount), by: m.recorded_by, proof: !!(m.reference || m.receipt_path || m.paystack_reference) })),
        };
        for (const p of parties) if (!userId || p === userId) byUser.set(p, [...(byUser.get(p) || []), line]);
    }
    if (userId && !byUser.has(userId)) byUser.set(userId, []);
    // paid this month but every line since cancelled: still theirs to account for
    for (const x of payouts || []) if (!byUser.has(x.user_id)) byUser.set(x.user_id, []);

    return [...byUser.entries()].map(([uid, lines]) => {
        const sum = (s: LineState[]) => lines.filter(l => s.includes(l.state)).reduce((t, l) => t + l.commission, 0);
        const calculated = sum(['to_verify', 'verified']);
        const verified = sum(['verified']);
        const { payable, special } = payableFor(verified);
        const mine = (payouts || []).filter(x => x.user_id === uid);
        const paidAmount = mine.reduce((t, x) => t + Number(x.amount), 0);
        const lastPaid = mine.map(x => x.paid_at).sort().pop();
        return {
            userId: uid, month, lines, bookings: lines.filter(l => l.state !== 'rejected').length,
            calculated, verified, pending: sum(['awaiting_payment']), payable, special, nearSpecial: calculated >= SPECIAL_THRESHOLD,
            paidOut: mine.length ? { amount: paidAmount, paidAt: lastPaid! } : null,
            due: Math.max(payable - paidAmount, 0),
            carried: 0,
        };
    });
}
