// Paystack's fee is paid by the guest (owner decision, 17 Dec 2026): the room price stays the room
// price (commission, the daily log and the ledger all count room money), and the card/transfer fee is
// added on top of what the guest pays online.
//
// Paystack Nigeria, local payments: 1.5% + ₦100, the ₦100 waived under ₦2,500, at most ₦2,000 per
// payment. The fee is worked out on what the guest pays (fee included), so we still receive the full
// room price after Paystack takes its share. Check paystack.com/pricing if Paystack changes its prices.
export const FEE_RATE = 0.015;
export const FEE_FLAT = 100;
export const FEE_CAP = 2000;
const FLAT_WAIVED_UNDER = 2500;

// the fee to add to a room price, in whole naira
export function paystackFee(price: number): number {
    if (!(price > 0)) return 0;
    const flat = price + FEE_CAP < FLAT_WAIVED_UNDER ? 0 : FEE_FLAT;
    const gross = Math.ceil((price + flat) / (1 - FEE_RATE));
    return Math.min(gross - price, FEE_CAP);
}

// what the guest is charged online for a room price
export const withFee = (price: number) => price + paystackFee(price);

// Room money in a Paystack payment: a link made for `asked` charged asked + fee, so the fee comes off
// again. A payment of only `asked` (a link made before the fee existed) is room money in full.
export function roomMoney(paid: number, asked: number): { room: number; fee: number } {
    const fee = paystackFee(asked);
    if (fee > 0 && paid + 1 >= asked + fee) return { room: paid - fee, fee };
    return { room: paid, fee: 0 };
}
