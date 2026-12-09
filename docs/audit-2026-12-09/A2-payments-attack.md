# A2 · Payments attack review (money angle)

Branch `room-groups`, reviewed 9 Dec 2026. Code reading plus one offline logic replay (a Python mirror of the decision lines in `payment-confirmed.ts`). Nothing was run against the live site, Supabase or Paystack, and no repo files were changed.

The public payment path is solid. Forged webhooks, replays, paying for booking A with booking B's reference, and website underpayment are all blocked (see "Properly blocked" at the end). The real gaps are in three places: how "already paid" is decided, the amount check (which only covers website bookings), and the staff ledger (transfer references, refunds, deleting Paystack rows).

| ID | Severity | Title | Where |
|---|---|---|---|
| A2-01 | **Medium** | A first online payment on a checked-in or completed booking is labelled "PAID ONLINE AGAIN … refund", and no confirmation messages are sent | `src/lib/booking/payment-confirmed.ts:72,131,136-137,170` |
| A2-02 | **Medium (Plausible)** | No amount check for staff-made bookings. Any Paystack charge carrying their reference, even ₦1, confirms the room, sends a "Booking Confirmed, Amount Paid ₦<total>" email and writes a system "Paystack" ledger line | `src/lib/booking/payment-confirmed.ts:86-90,144`; references never sent to Paystack: `src/app/api/bookings/route.ts:578,810,655,942` |
| A2-03 | **Medium** | "One transfer, one booking" is not enforced. The reference is optional, short or digit-free references are skipped, small variations get past the check, receipts are not de-duplicated, and any typed reference counts as "proof" for commission | `src/lib/booking/crm-ops.ts:394-416`, `src/app/api/bookings/route.ts:284-293`, `src/lib/commission.ts:110`, `src/app/api/ops/receipts/route.ts:18` |
| A2-04 | **Medium** | Refunds have no cap, no approval and no recipient. A rep can record any refund on any booking, two staff can both refund the same payment, and the person who records it also sends the money | `src/lib/booking/crm-ops.ts:362-365,385-388,424-430,480` |
| A2-05 | **Medium (conditional)** | `PAYSTACK_MOCK` on a dev server that points at the live database can cancel live bookings and "use up" real references, so the real Paystack payment is later ignored | `src/lib/paystack.ts:41,89-91`, `src/lib/booking/payment-confirmed.ts:67-69,88` |
| A2-06 | Low-Medium | Reps can delete system-written Paystack ledger rows, which removes a guest's money from "Refund due" and lets the nights be released | `src/lib/booking/crm-ops.ts:492-509`, `src/app/api/crm/bookings/[id]/payments/route.ts:18-28` |
| A2-07 | Low-Medium | The "refund needed" alert states `total_amount`, not the money actually received, so after a price edit it invites an over-refund | `src/lib/booking/notify-caretakers.ts:121-128` |
| A2-08 | Low | Lead hijack: any CRM role can cancel a website or Paystack booking and enter it again as their own staff booking, earning 1.5% on a website sale | `src/lib/booking/crm-ops.ts:270-281` (no role check on cancel), `src/app/api/bookings/route.ts:853` |
| A2-09 | Low (Plausible) | When the webhook and the redirect `verify` call arrive together for a late payer, both run the move/refund logic. Possible results: duplicate refund alerts, or `room_id` and the actual nights pointing at different units | `src/lib/booking/payment-confirmed.ts:65-69,95-118,151-156` |
| A2-10 | Low | An admin can make themselves "taken by" on any booking. Verification `totals` is optional, so a line can be verified blind | `src/app/api/crm/commission/route.ts:47,61,75-94` |
| A2-11 | Info | Kobo amount is not rounded (`totalAmount * 100`). Team email and caretaker message say "paid ₦<total>" even on part-paid confirmations | `src/app/api/bookings/route.ts:667,955`; `payment-confirmed.ts:233`; `notify-caretakers.ts:114` |

---

## A2-01 · Medium · A real first payment is flagged as a duplicate to refund

**Steps (realistic, not an attack):**
1. A rep makes an `operator` booking. It starts `confirmed`, a Paystack link is created and sent to the client (`route.ts:944-966`). Alternatively: a website guest arrives while Paystack is still processing a bank-transfer or USSD payment.
2. The guest arrives and staff tap **Check in**. Status becomes `checked_in`, with nothing paid yet (the owner gets a "Checked in with nothing paid" push).
3. The guest pays the Paystack link at the door. The webhook runs `confirmPaidBooking`.

```ts
// src/lib/booking/payment-confirmed.ts:72
const done = ['paid', 'checked_in', 'completed'].includes(booking.status);
// :131
if (done) notes.push(`PAID ONLINE AGAIN (${input.reference}) on a booking that was already paid / checked in: refund ₦${...} unless agreed otherwise.`);
// :170
return { booking, alreadyPaid: done };
```

"Already paid" is decided from the **status**, not from the money. The offline replay confirms that case 4 (operator link, checked in first, pays ₦100,000 of ₦100,000) gives `done=True`: the note tells staff to refund ₦100,000, the webhook logs "already confirmed — nothing to do", and no team or guest confirmation is sent.

**Money impact:** a caretaker who follows the note refunds the entire stay while the guest is still in the room. The ledger is correct (paid = total), so "Refund due" stays empty. The instruction exists only in the booking notes, and that is exactly where staff are trained to look.

**Fix:** decide "already paid" from the ledger *before* this payment:
```ts
const { data: prior } = await supabase.from('booking_payments').select('amount').eq('booking_id', booking.id);
const paidBefore = (prior || []).reduce((t, r) => t + Number(r.amount), 0);
const done = paidBefore + 1 >= Number(booking.total_amount) && ['paid','checked_in','completed','confirmed'].includes(booking.status);
```
Only write "PAID AGAIN … refund" when `paidBefore + amount > total + 1`, and then only for the excess. For a `checked_in` or `completed` booking that was unpaid, skip the claim step but still return `alreadyPaid: false`, so the guest and team get their confirmation.

---

## A2-02 · Medium (Plausible) · Staff-made bookings accept any amount from any charge with their reference

**Code:**
```ts
// src/lib/booking/payment-confirmed.ts:86-90
const refused = !done && (
    (!!input.currency && input.currency !== 'NGN') ||
    (!booking.created_by && ['pending', 'expired'].includes(booking.status) && amount + 1 < asked) ||   // website only
    ['cancelled', 'no_show'].includes(booking.status) ||
    (['pending', 'expired'].includes(booking.status) && lateBy > 24 * 60 * 60 * 1000));
// :144
const status = paidSoFar + 1 >= total ? 'paid' : 'confirmed';   // any amount > 0 → 'confirmed', expires_at = null
```
Every booking gets a `paystack_reference` from `generateReference()` (`route.ts:578,810`). For staff transfer locks, viewings (`route.ts:655,942` return before `initializePayment`), staff "confirmed" bookings and maintenance blocks, that reference is **never initialised at Paystack**, so it is still free to be used there. Every staff member can see it, because `getBookingDetail` selects `*` (`crm-ops.ts:124-128`).

**Steps:**
1. Get a booking's reference (any staff member can, or anyone they pass it to).
2. Create a Paystack charge with that reference on the same Paystack account. Ways to do it: Paystack Inline with the account's public key (`PaystackPop.setup({ key: pk_live…, ref: '9JR-…', amount: 100 })`), a Payment Request, or another product on the same account whose checkout accepts a client-chosen reference (the comment at `src/app/api/webhooks/paystack/route.ts:70` says other products share the account).
3. Pay ₦1, or ₦100.
4. The signed `charge.success` arrives. The booking is found by reference. `created_by` is set, so there is no amount check.

Offline replay:
- case 2 (staff lock pending, ₦100 on ₦100,000): `confirmed (room booked, no expiry)`.
- case 3 (staff lock **expired 2 hours ago**, ₦100): revived as `confirmed` if the room is free.
- case 5 (maintenance block, total ₦0, ₦1 charge): status `paid`, and "new booking" emails go out.

**Money impact:**
- A 15-minute lock becomes an open-ended confirmed booking for ₦1.
- The guest gets the official email "Booking Confirmed … Amount Paid ₦100,000", because the email prints `total_amount` (`payment-confirmed.ts:280`). The caretaker WhatsApp says "NEW BOOKING, paid … ₦100,000" (`notify-caretakers.ts:111-114`). A guest holding that email has a strong case at the door.
- The ledger line is written by the system as method `Paystack` with a `paystack_reference`, which the commission desk shows as `proof: true` (`commission.ts:110`).

**What would confirm it:** check that the account's public key is exposed anywhere (another product's inline checkout, any `pk_live` in a frontend). Then, on a Paystack **test** key, start an inline transaction with a reference that exists only in our DB and see whether `charge.success` arrives with that reference.

**Fix:**
1. Only accept money for references we initialised. At `initializePayment`, store `paystack_amount_kobo` (and keep `paystack_access_code`). In `confirmPaidBooking`, treat a charge for a booking with no `paystack_access_code` as "not ours". Record it as unmatched money for a human, and never confirm with it.
2. Apply the amount rule to **every** booking, not only `!created_by`: `amountKobo >= paystack_amount_kobo`. Otherwise do not confirm: put it in "Refund due" or "part payment".
3. Cross-check `raw.metadata.booking_id === booking.id` (it is ignored today) and `raw.domain === 'live'` in production.
4. Make the emails and messages print the money actually received, not `total_amount`.

---

## A2-03 · Medium · One bank transfer can pay for two bookings

**Code:**
```ts
// src/lib/booking/crm-ops.ts:403-407
const plainRef = typed.replace(/[^a-z0-9]/gi, '').toUpperCase();
const realRef = plainRef.length >= 6 && /\d/.test(plainRef);
if (typed && !realRef) input = { ...input, note: [input.note, `Ref: ${typed}`].filter(Boolean).join(' · ') };
const reference = isRefund || !realRef ? null : plainRef;
```
The reference is optional on the server (`paymentSchema` `crm-ops.ts:369`) and in both UIs (`NewBookingSheet.tsx:282`, `BookingSheet.tsx:97` send `reference: … || null`). The DB index is `unique (lower(reference)) where reference is not null` (`20261105_safety_round2.sql:4`).

**Steps (dishonest or careless staff member):**
1. Guest X transfers ₦80,000 once. A rep records it on booking A with reference `000123456789012`.
2. The rep records the same transfer on booking B with any of: no reference; `123456789012` (last 12 digits, which is how many bank apps show the session ID); `0001234567890120`; `ABCDEF` (no digit, so it becomes a note); or `12345` (shorter than 6). Every one of these passes `crm-ops.ts:409-416` and the unique index.
3. The same receipt photo can be uploaded again for booking B. Uploads get a random UUID path with no content hash (`ops/receipts/route.ts:18`).
4. Both bookings are now "paid in full". On the commission desk both lines show `proof: true`, because any `reference` or `receipt_path` counts as proof (`commission.ts:110`).

Legacy rows saved before normalisation (for example `123-456`) are not matched by the new normalised `123456` check either (`ilike` on the normalised string, `crm-ops.ts:410-411`).

**Money impact:** one booking's worth of stay is given away for free, and both bookings pay 1.5% commission once verified. The only control left is an admin comparing every line with the bank statement, and the "proof" tick tells them they don't need to.

**Fix:**
- Make a reference compulsory for `Bank Transfer`, `Transfer`, `Moniepoint` and `POS`.
- Store `ref_digits` (digits only) and reject a new one if `right(ref_digits, 10)` matches any existing row's `right(ref_digits, 10)`. Add a unique index on that expression.
- Hash receipt files (SHA-256) and make the hash unique.
- On the commission desk, show "typed reference (not checked)" separately from "Paystack-confirmed", and add an admin-only "money seen in bank" tick that verification requires.
- Longer term, take transfers into a Paystack dedicated virtual account so the webhook writes them and no one types them.

---

## A2-04 · Medium · Refunds have no cap, no approval and no recipient

**Code:**
```ts
// src/lib/booking/crm-ops.ts:363
amount: z.number().refine(n => n !== 0, 'Amount cannot be 0'),        // no upper bound, no integer rule
// :385-388 only role + sign are checked for refunds
if (input.amount < 0 && (input.method !== 'Refund' || !['admin', 'customer_rep'].includes(role || ''))) …
// :424-430 the overpay / duplicate checks run only for input.amount > 0
```

**Steps:**
1. A booking has ₦50,000 paid. It is cancelled, so "Refund due" shows ₦50,000.
2. Rep 1 records `Refund −50,000`. Rep 2, working from a stale screen or from the WhatsApp alert, also records `Refund −50,000`. Both are accepted, and the ledger goes to −₦50,000 net. Nothing checks `|refund| ≤ net paid`, and there is no 10-minute duplicate warning for negative amounts.
3. Alternatively, a rep records `Refund −50,000` on a live booking where the guest is staying, and sends the money to an account of their choosing. There is no field for who received it or which account, and no second person approves.

**Money impact:** double refunds, and refunds sent to the wrong party (or to the rep), up to the full stay each time. The trail is a push "Refund recorded" to staff plus an audit row. The money itself moves outside the system, by the same person who records it.

**Fix:**
- Refuse a refund larger than the net paid (`already + amount < -1` → 409).
- Apply the same 10-minute "looks like a repeat" warning to refunds.
- Record `refund_to` (account name, bank, last 4 digits) and a receipt.
- Above a threshold (for example ₦20,000), or on a booking that is not cancelled, keep the refund "pending" until a second person (admin) approves it.
- For Paystack payments, refund through Paystack's Refund API to the original card or account rather than by hand.

---

## A2-05 · Medium (conditional) · Mock mode can poison live payment records

**Code:**
```ts
// src/lib/paystack.ts:41
export const PAYSTACK_MOCK = process.env.PAYSTACK_MOCK === '1' && process.env.NODE_ENV !== 'production';
// :89-91 every reference "succeeds" with amount 0
return { status: true, message: 'mock', data: { status: 'success', reference, amount: 0, currency: 'NGN', metadata: {} } };
```
The gate is `NODE_ENV` only, but the local dev server uses the **live** database (per the brief).

**Steps:**
1. A developer runs `next dev` with `PAYSTACK_MOCK=1` (the demo mode the code invites).
2. Anything hits the local `GET /api/bookings/verify?reference=<a real live reference>`: the dev, a test script, or an Inngest dev server running the expiry cron (`expire-bookings.ts:36-41` calls `verifyPayment` for every expired live hold that has an access code).
3. Mock verify returns success with amount ₦0.
   - For a website booking, `0 + 1 < asked`, so it is **refused**: the booking is cancelled, its nights released, the caretaker gets "refund needed", and a ₦0 `transactions` row is written for that reference.
   - For a staff booking it becomes `confirmed`, with a ₦0 ledger line.
4. Later, the guest's **real** payment webhook arrives in production. `existingTx` finds the ₦0 row (`payment-confirmed.ts:67-69`) and returns `alreadyPaid`, and the real money is never recorded.

**Money impact:** guests who really paid end up with cancelled bookings, no ledger line and no "Refund due" entry. You will see chargebacks or a cash refund nobody can match.

**Fix:**
- Allow mock only when `NEXT_PUBLIC_SUPABASE_URL` is a local or test project (refuse to start otherwise).
- Make mock references visibly different (`MOCK-…`), and have mock `verifyPayment` reject any reference that does not start with `MOCK-`.
- Never write `transactions` for an amount of 0.

---

## A2-06 · Low-Medium · Paystack ledger rows can be deleted by reps

`deletePayment` (`crm-ops.ts:492-509`) deletes any row, including the system-written `method: 'Paystack'` row with `paystack_reference`. The only role guard is "not caretaker" (`crm/bookings/[id]/payments/route.ts:22`, `ops/bookings/[id]/payments/route.ts:36`).

**Steps:**
1. A website guest's late payment is refused, so the booking is cancelled with a ₦60,000 Paystack row, and "Refund due" lists it.
2. A rep deletes that row. The refund disappears from "Refund due" (`refunds_due` sums the ledger, `20261105_safety_round4.sql`).
3. Ten minutes later, `release-stranded-nights` frees any leftover nights because the booking now has "no money" (`expire-bookings.ts:60-67`).

Re-processing is blocked by `transactions`, so the payment cannot be "replayed back". It simply vanishes from every money screen.

**Money impact:** a refund owed to a guest is hidden (dispute or chargeback risk, plus Paystack fees). It also gives cover for A2-04 (refund recorded, original row deleted, net looks clean).

**Fix:** refuse to delete rows with `paystack_reference` or `method = 'Paystack'` (or limit it to admins with a reason). Use soft-delete (`voided_at`, `voided_by`) everywhere, so sums ignore voided rows but they stay visible.

---

## A2-07 · Low-Medium · The refund alert states the wrong amount

```ts
// src/lib/booking/notify-caretakers.ts:124-127
`9jaRooms: ATTENTION. ${b.guest_name} … paid ${naira(b.total_amount)} … Please call the guest to offer another unit or a refund.`
```

**Steps:**
1. A website guest is on Paystack with a ₦50,000 link.
2. A rep raises the total to ₦80,000 (allowed for any CRM role, `crm-ops.ts:221`).
3. The guest pays ₦50,000 after the lock ran out and the unit is gone.
4. The alert says "paid ₦80,000 … refund".

The same mismatch happens for an underpaid refusal (A2-02 path): the alert names the full total.

**Money impact:** a caretaker refunding from the alert over-refunds by the difference.

**Fix:** pass the received amount into `notifyCaretakersRefundNeeded` (from the ledger row just written) and print that.

---

## A2-08 · Low · A website or Paystack booking can be re-entered as a staff booking for commission

Commission is 1.5% of any booking with `created_by` (`commission.ts:84`). Cancelling a booking has no role limit and no money check (`crm-ops.ts:270-281`).

**Steps:**
1. A rep sees a website guest's pending or paid booking.
2. They cancel it, then create a manual booking for the same guest and dates (`created_by = rep`).
3. They record the guest's payment on it, either as "Other" or with a typed reference (A2-03). For a paid website booking, the original Paystack row now sits on a cancelled booking as "Refund due" while the guest is staying.

**Money impact:** 1.5% commission on sales the website made, and a ready-made "refund" of money that was really for a stay that happened.

**Fix:**
- Cancelling a booking with money on it, or one that came from `website`, should be admin-only.
- Add a "move payment to booking" action, rather than cancel and re-enter.
- Exclude commission when the same guest phone or email had a website booking for overlapping dates in the last 7 days. Flag those cases on the commission desk.

---

## A2-09 · Low (Plausible) · Concurrent confirmations of a late payment

Paystack normally fires the webhook and redirects the guest at the same moment, so `/api/webhooks/paystack` and `/api/bookings/verify` both call `confirmPaidBooking`. The guard is a check-then-insert:
```ts
// payment-confirmed.ts:67-69 (check) … :162-166 (insert at the end)
```
Both callers pass the check. On the "ROOM LOST WHILE CONFIRMING" branch, the `transactions` insert error is ignored (`:155`), so **both** return `refundNeeded` and two refund alerts go out (this feeds A2-04's double refund). On the move branch (`:102-112`), if the two callers end up on different free units, the last `bookings.update({ room_id })` can name unit X while `reclaim` left the nights on unit Y. X then looks free and can be sold again.

**What would confirm it:** a test that runs two `confirmPaidBooking` calls with `Promise.all` against a seeded local DB, where the original unit is taken and two identical units are free.

**Fix:** claim the payment first and atomically. Insert the `transactions` row with `status: 'processing'` at the start, and let only the caller whose insert succeeded continue (the others return `alreadyPaid`). Update it to `success` at the end, or delete it on a thrown error so Paystack retries. Alternatively, wrap the whole confirmation in one Postgres RPC that holds `pg_advisory_xact_lock(hashtext(reference))`.

---

## A2-10 · Low · Commission desk controls

- `PUT /api/crm/commission` (`route.ts:75-94`) lets an admin set `created_by` to **themselves**. Another admin must still verify the line (`:58`), so this is a two-admin collusion risk, not a solo one. Fix: refuse `userId === auth.user.id`.
- `PATCH` verification: `totals` is optional (`:47`). If a client omits it, the "changed since you looked" check (`:61`) is skipped and `commission_amount` is taken from whatever the total is now. Fix: make `totals` required for `status: 'verified'`.

## A2-11 · Info

- `amount: totalAmount * 100` (`route.ts:667,955`) is not rounded. A total with kobo (possible from `priceRoomTypeStay` overrides or a `discount_amount`) gives a float, which Paystack rejects. Use `Math.round(totalAmount * 100)` and store it (see A2-02 fix).
- The team email row "Paid" and the caretaker "NEW BOOKING, paid … ₦total" print `total_amount` even when the booking was only part-paid (status `confirmed`). Print the money received and the balance instead.

---

## Properly blocked (checked, with the blocking line)

| Attack | Why it fails |
|---|---|
| Forged webhook | HMAC-SHA512 of the raw body with the secret key, constant-time compare: `src/lib/paystack.ts:110-122`, enforced at `src/app/api/webhooks/paystack/route.ts:17-20` |
| Replayed webhook, or confirm page reopened after a refund | `existingTx` check `payment-confirmed.ts:67-69`; `unique (paystack_reference, paystack_event)` `20261105_safety_round2.sql:8`; ledger `unique (paystack_reference)` `20261105_safety_round1.sql:22`; duplicate tolerated at `payment-confirmed.ts:124,166` |
| Pay for booking A with a reference or metadata that confirms booking B | Booking is found **only** by reference, and `metadata.booking_id` is ignored: `payment-confirmed.ts:60-63` (`bookingId` input unused) |
| Website guest pays ₦100 on a ₦100,000 booking (kobo/naira, wrong amount) | `amount = amountKobo / 100` `:71`; refused if `amount + 1 < link_amount` `:88`. Offline replay case 1 → `cancelled + refund`. Amount is fixed server-side at `route.ts:667,955` |
| Wrong currency | `:87` refuses non-NGN |
| `verify` with someone else's reference | Only that reference's own booking is touched, and only after Paystack itself says `success`: `verify/route.ts:72-82`; reference format check `:39`; 60 tries per 10 minutes per IP `:44-53` |
| Public sets its own price, deposit, source or "maintenance" | `route.ts:251-254` nulls `totalAmount`, `deposit`, `bookingType`, `notes`; a grouped unit pays the group price `:745-751`; manual bookings need a staff role `:223-247` |
| Paying after expiry while another guest holds the room | Insert-only claim + `UNIQUE(room_id,date)` (`hold.ts:87-110`), re-checked after the status change `payment-confirmed.ts:150-157`; held nights of a live booking are never treated as stale `hold.ts:66-76`; >24 h late refused `:90` |
| Expiry releasing a room that was paid | Cron asks Paystack before releasing `expire-bookings.ts:31-54`, and only flips `pending` + overdue rows `:80-86`, deleting only `held` nights `:92` |
| Mock pay in production | `PAYSTACK_MOCK` requires `NODE_ENV !== 'production'` (`paystack.ts:41`), and Vercel builds are production; `/booking/mock-pay` returns 404 otherwise (`mock-pay/page.tsx:13`). The local live-DB case is A2-05 |
| Staff writing a fake "Paystack" payment | Method allow-list excludes `Paystack`: `crm-ops.ts:360,397`; deposit list `route.ts:278` |
| Caretaker recording or removing refunds and payments | `crm-ops.ts:385-387`; DELETE blocked for caretakers `crm/.../payments/route.ts:22`, `ops/.../payments/route.ts:36` |
| Marking "Paid" by hand | Admin only, `crm-ops.ts:201` |
| Verifying or paying out your own commission | `crm/commission/route.ts:58-60` (verify), `:105` (payout) |
| Inflating a verified line with price, extension, cancel or payment removal | Verification reset on total change or cancel `crm-ops.ts:311-313` and on payment removal `:504-507`; reassign resets `commission/route.ts:89`; line falls back to "awaiting payment" once refunded `commission.ts:101-103`; overpaid months carry forward as credit `commission.ts:68-77` |
| Same transfer reference typed twice in different formats ("123-456" vs "123456", any case) | Normalised `crm-ops.ts:403` + `unique(lower(reference))`. Only exact-after-normalising repeats are caught (see A2-03) |
| Clients calling `refunds_due` or writing tables directly | `revoke execute … from public, anon, authenticated` `20261105_safety_round4.sql:11`; all writes revoked `20261106_security_db.sql:15` |
| Inngest endpoint driven by outsiders | `isDev` only outside production (`inngest/client.ts:7`), so production `serve` requires the signing key |
