# B2: Cancellations, refunds, date changes, extensions, early check-out, no-shows, room moves

Branch `room-groups` (local). This is a code review only. No server, database or network was touched. Line numbers refer to the branch as of 9 Dec 2026.
"Plausible" means the code path is clear but the outcome depends on live data or timing that was not checked.

## Findings

| ID | Sev | Title | Where |
|---|---|---|---|
| B2-01 | High | Cancelling or no-showing a guest who is **already in the room** (or has left) deletes every night, tonight and past nights included, and lists the whole payment as "refund due" | `src/lib/booking/crm-ops.ts:278-281`, `BookingSheet.tsx:415-418`, `BookingModal.tsx:219-225`, `20261105_safety_round4.sql:2-10` |
| B2-02 | High | No status machine on the server: any staff member, caretakers included, can jump between any statuses. In the CRM it takes one click with no confirm. | `crm-ops.ts:170, 270-290`; `BookingModal.tsx:175-184, 219-225`; `require-ops.ts:36` |
| B2-03 | High | Moving a guest mid-stay re-claims the **whole stay from the check-in date** on the new room. It is refused whenever the new room had guests on earlier nights, and when it succeeds it rewrites the past. A correct "move from tonight" helper exists but is used only when a room is removed. | `crm-ops.ts:252-260`, `hold.ts:149-161`, `crm/rooms/route.ts:141, 169-196` |
| B2-04 | High | Money the business keeps cannot be recorded: there is no cancellation fee, kept first night, no-show forfeit or guest credit. Any money on a cancelled or no-show booking shows as fully refundable, and "Record a refund" pre-fills the full amount. | `20261105_safety_round4.sql:9`, `BookingSheet.tsx:292-296`, `ops/today/route.ts:159-168` |
| B2-05 | Medium | Changing dates never re-prices the stay correctly. The ops default is "Keep" the old total, and shortening keeps the full price with no alert. "Same rate" uses the pre-discount nightly price (over-charges long-stay discounts) and ignores date price overrides. The CRM auto-reprices on **every** stay save, which can turn a fully paid booking into "owing". | `BookingSheet.tsx:51,154,158,191`; `BookingModal.tsx:80,109-116`; `crm-ops.ts:301,305-308,337-339`; `api/bookings/route.ts:784-795,845,857` |
| B2-06 | Medium | Extending or shifting a stay cannot fall back to an identical free unit, and cannot cross to another building of the same group. The unit list shows every unit of every type, with no free/busy or price shown. A move across buildings means cancel and rebook: the payments stay on the dead booking and the commission moves to whoever rebooks. | `crm-ops.ts:247-251, 259`; `ops/bookings/[id]/route.ts:43-53`; `BookingSheet.tsx:325-329`; `docs/ROOM-GROUPS.md:41` |
| B2-07 | Medium | Early check-out releases the right nights but leaves `check_out`, `nights` and the total untouched. Money back is only possible *before* pressing Check out (the stay panel hides after), and a refund recorded afterwards makes the guest appear as "owing". | `crm-ops.ts:273-277`; `BookingSheet.tsx:172-176, 320`; `occupancy.ts:108-115`; `commission.ts:100-103` |
| B2-08 | Medium | No automatic no-show handling. A confirmed or paid guest who never arrives keeps every night blocked, drops off Today's "missed" list after 3 days, and stays counted as revenue and commission. | `ops/today/route.ts:79-85`; `expire-bookings.ts` (no such step); `commission.ts:20` |
| B2-09 | Medium | Guests are never told about any change (dates, room, cancel, refund). No cancellation or refund policy appears anywhere on the site, the checkout page or the confirmation email. Guests have no self-service. | `payment-confirmed.ts:259-303` (only "confirmed" mail); `user/bookings/route.ts` (GET only); `account/page.tsx:272` |
| B2-10 | Medium | Cancelling a **paid** booking or marking a no-show does not alert the owner (lowering a price does). Caretakers can do it on every property. | `crm-ops.ts:278-281` vs `321-324`; `require-ops.ts:36` |
| B2-11 | Low | A refund is not limited to the money received, so the ledger can go negative. Paystack refunds are not reconciled (the webhook ignores refund events). | `crm-ops.ts:385-388, 424`; `webhooks/paystack/route.ts:30` |
| B2-12 | Low (Plausible) | Calendar and booking writes are not atomic. Nights are released or claimed before the booking row is saved, so a failed or concurrent save leaves the two out of sync. | `crm-ops.ts:258-261, 276-279, 346-353` |
| B2-13 | Low (Plausible) | Check-out time defaults to **11:00 AM** in the schema, a code comment says 12pm / check-in 3pm, and the policy says 12pm / 2pm. No rule anywhere depends on the time of day (10am extension cut-off, late check-out). | `supabase/schema.sql:53-54`; `api/properties/route.ts:83`; `hold.ts:166-168` |

Checked and found OK:
- `reclaim()` claims the new nights before letting old ones go (`hold.ts:126-163`), so a plain date change on the same room cannot lose the room halfway.
- Cancel releases exactly that booking's cells.
- Early check-out releases nights from today on (`crm-ops.ts:276`).
- Extending a guest who is still checked in after their check-out date works (`crm-ops.ts:253-256`).
- Commission on a cancelled line drops out, and money already paid out carries forward as a credit (`commission.ts:65-78`).
- Paying after a lock expired falls back to an identical unit (`payment-confirmed.ts:100-110`).

---

## B2-01 (High): cancel or no-show on a checked-in or finished stay wipes history and says "refund everything"

**Scenario**
1. A guest is checked in for 1–6 Dec and has paid ₦150,000. On 4 Dec they complain and leave, or staff simply press "Cancel booking".
2. `BookingSheet` shows **Cancel booking** for any non-closed status, `checked_in` included (`BookingSheet.tsx:404-418`). Only "No show" is hidden for checked-in guests, and the CRM modal shows all five buttons on every booking with no confirm (`BookingModal.tsx:219-225`).
3. The server runs:
```ts
// crm-ops.ts:278-281
if (body.status === 'cancelled' || body.status === 'no_show') {
    await supabase.from('availability').delete().eq('booking_id', id);
    await audit(supabase, actorId, id, body.status, { from: booking.status });
}
```

**What goes wrong**
- **Calendar:** all nights are deleted, including **tonight** (the guest may still be in the room, and the website can resell it) and the past nights 1–3 Dec.
- **Money:** `refunds_due` treats a cancelled booking as owing nothing, so the full ₦150,000 is listed as "refund due" even though 3 nights were used:
  ```sql
  -- 20261105_safety_round4.sql:9
  having sum(p.amount) > (case when b.status in ('cancelled','no_show','expired') then 0 else b.total_amount end) + 1
  ```
  The "Record a refund" button then pre-fills `data.paid`, the full amount (`BookingSheet.tsx:293`).
- **Commission:** the line disappears (`commission.ts:20`, `cancelled` is not in OPEN) although 3 nights were sold.
- **Reports:** the stay is gone from occupancy and revenue (LIVE lists exclude `cancelled`).
- The same applies to `completed → cancelled` (the CRM allows it): a fully enjoyed stay becomes a "full refund due".

**Fix (smallest)**
In `updateBooking`, refuse `cancelled` and `no_show` when `booking.status` is `checked_in` or `completed`. Point staff to "Check out early" (B2-07), or to the arrival-promise refund (Policy gaps), which is admin/rep only and allowed only within 60 minutes of `checked_in_at`. When it is allowed, delete only `date >= today` for a checked-in stay.

---

## B2-02 (High): any status to any status, by anyone

`bookingUpdateSchema.status` accepts all seven statuses (`crm-ops.ts:170`). The only guards are: `paid` is admin-only, and going back to `pending` is admin-only (`crm-ops.ts:201-203`). Everything else is allowed for admin, customer_rep **and caretaker**. A caretaker gets `propertyIds: null`, which means every property (`require-ops.ts:36`).

Concrete holes (all pass the server today):

| From → To | Effect |
|---|---|
| `confirmed`/`paid` (future stay) → `completed` | Nights from today are freed (`:276`), but the booking still counts as revenue (`reports LIVE`) and as commission (`commission.ts:20` OPEN has `completed`). The CRM "Check out" button has no confirm. |
| `confirmed` (check-in next week) → `no_show` | A cancellation with no time rule and no trail as a cancellation. All nights are released. |
| `checked_in` → `no_show` / `cancelled` | See B2-01. |
| `cancelled`/`no_show`/`expired` → `completed` | Allowed: the DEAD check (`:232`) only guards moves. A cancelled but still paid (not yet refunded) booking becomes "completed": its commission line comes back and revenue reports count it. |
| `completed` → `cancelled` | Full amount shows as refund due (B2-01). |

**Fix**
Add a transition table in `updateBooking` next to `LIVE_STATUSES`:
`pending→{confirmed,cancelled}`, `confirmed/paid→{checked_in,cancelled,no_show*}`, `checked_in→{completed,confirmed}`, `completed→{checked_in}` (undo only), `cancelled/no_show/expired→{confirmed}` (restore, admin or rep).
`*` means `no_show` only when `check_in <= today`.
Return 409 for anything else. Add a `confirm()` to the CRM `statusBtn`.

---

## B2-03 (High): mid-stay room move claims the past too

**Scenario**
Guest in 1A from 1–8 Dec. On 5 Dec they want 1B (noise). Staff open "Extend stay or change unit" and pick 1B.
```ts
// crm-ops.ts:236-239, 252, 258
roomId = body.roomId || booking.room_id;
checkIn = earlyCheckIn ? today : body.checkIn || booking.check_in;   // 1 Dec, not today
const dates = dateRange(checkIn, checkOut);                            // 1..7 Dec
const target = rooms.length > 1 ? rooms : [roomId];
const conflicts = await reclaim(supabase, id, target, dates, ...);
```
- If 1B had any guest on 1–4 Dec, that guest's `completed` cells are not stale (`hold.ts:72`) and the move fails with "Not free on 2026-12-01". Staff cannot do the move that real life needs.
- If 1B was empty on 1–4 Dec, the move "succeeds". Then `reclaim` deletes the old 1A cells for 1–4 Dec (`hold.ts:160-161`), `room_id` becomes 1B for the whole stay, and the history now says the guest slept in 1B all week. That breaks cleaning, the daily log and per-room revenue.
- The workaround staff will find is to set check-in to today, which drops 4 paid nights from the booking.

`crm/rooms/route.ts:169-196` already has `moveRestOfStay()`: it claims `stayDates(today, check_out)` on the new room and frees only `>= today` on the old one. It is only called when a room is removed (`:141`).

**Knock-on effect (Plausible):** after a `moveRestOfStay`, `booking_rooms` points at the new room. Any later extension then runs `reclaim([newRoom], fullStay)`, which hits the same conflict or rewrites the past again.

**Fix**
Move `moveRestOfStay` into `crm-ops.ts`. In `updateBooking`, when `roomId` changes and `booking.status === 'checked_in'` and `check_in < today`, use it. For later date changes of a split stay, claim only `stayDates(max(today, check_in), newCheckOut)` on the current room and never touch cells with `date < today`.

---

## B2-04 (High): no way to keep money or give credit

- `refunds_due` assumes every naira on a `cancelled`/`no_show`/`expired` booking goes back (`safety_round4.sql:9`). There is no field for "kept", for example 50% at 24–48h, the first night under 24h, a no-show forfeit, or an amount converted to credit.
- The only ways to clear the "refund due" list are to record a fake refund, which corrupts the ledger and cash, or to delete the payment, which pushes an alert and loses the record.
- There is no guest credit anywhere (no table and no ledger method; grep for `credit` finds nothing). Policy items "50% or credit", "early check-out becomes credit" and "moved / rebooked" all need it.
- Commission: money kept on a cancellation earns 0, because the line drops when cancelled. That is a policy decision; state it in the commission rules.

**Fix (smallest)**
1. Add `bookings.kept_amount numeric default 0` (with `kept_reason`). Change `refunds_due` to `case when status in (...) then coalesce(kept_amount,0) else total_amount end`. The cancel dialog proposes `kept_amount` from the policy (see the Policy gaps table) and lets an admin or rep override it, with an audit entry.
2. Add credit as ledger rows: allow the methods `Credit out` (negative, on the old booking) and `Credit in` (positive, on the new booking), linked by a shared reference, plus a `guest_credits` view (phone → sum) so staff can see a guest's open credit when booking. This also fixes the cancel-and-rebook money gap (B2-06).

---

## B2-05 (Medium): date changes are priced wrong or not at all

1. **Default "Keep"** (`BookingSheet.tsx:51, 158`: `price: 'keep'`). Shortening from 5 to 3 nights keeps the 5-night total, the guest silently overpays, nothing shows as refund due, and there is no alert. The only alert is for *more* nights at the same price (`crm-ops.ts:337-339`). Shifting into a dearer period keeps the old price.
2. **"Same rate" = `price_per_night × nights`** (`BookingSheet.tsx:154`, `BookingModal.tsx:109-110`). On website bookings `price_per_night` is the **pre-discount** rate while `total_amount` is after `discount_rules` (`api/bookings/route.ts:784-795, 845`).
   Example: ₦30,000 × 7 nights with a 10% weekly rule gives ₦189,000. Extend by 1 night with "Same rate" and it becomes ₦240,000, so the guest is charged ₦51,000 for one extra night (the correct figure is 8 × 30,000 × 0.9 = ₦216,000). Plausible: this needs a property with `discount_rules`. `price_overrides` (holiday rates) are never applied on a change.
3. **CRM auto-price is on by default** (`BookingModal.tsx:80, 115`). Saving the stay (even only to move units) sends `totalAmount = price_per_night × nights`. For a discounted website booking that **raises** the total. Then `crm-ops.ts:301` flips a `paid` booking to `confirmed`, and the guest appears to owe the discount back. No alert fires, because `standard_rate` is the post-discount rate, so the new rate is under 1.5×.
4. After a "Keep" change, `price_per_night` is re-derived as total ÷ nights (`crm-ops.ts:305-308`), so the next "Same rate" works from a drifted figure.

**Fix**
Add `quoteStay(supabase, booking, roomId, checkIn, checkOut)` in `crm-ops.ts`. It reuses `priceRoomTypeStay` and the property's `discount_rules` exactly as `api/bookings/route.ts` does, and scales by the booking's agreed ratio (`total_amount ÷ standard total at booking time`) so agreed discounts carry over.
Make "Same rate" use it, make **it** the default instead of "Keep", and turn CRM `autoPrice` off unless the dates or nights changed.
Push an admin alert when nights go **down** and the total does not.

---

## B2-06 (Medium): extend or shift when the room is busy

- The room must be in the same property (`crm-ops.ts:247-249`; `ops/bookings/[id]/route.ts:43-53`). Room groups span buildings (`lib/groups.ts:107`), but "Moving rooms between buildings… is not built" (`docs/ROOM-GROUPS.md:41`).
- When the room is busy, the answer is only `Not free on <first date>` (`crm-ops.ts:259`). `findFreeUnits(room_type_id, dates)` exists and is used for payments (`payment-confirmed.ts:102-106`) but not here.
- The unit drop-down lists **every** active unit of the property, any type and any price, with no free/busy marker (`BookingSheet.tsx:325-329`, `crm-ops.ts:144-149`). Moving to a different type changes `room_type_id` but not the price (B2-05).
- There are no split stays (nights 1–3 in A, 4–5 in B). The whole stay must fit one unit, apart from the "from tonight" move in B2-03.
- **Cancel and rebook** (the only cross-building route) leaves the money on the cancelled booking. It shows as refund due there, and the new booking shows as owing. `created_by` on the new booking becomes the rebooker, so the original taker loses the 1.5% and the line moves to the current month.

**Fix**
1. On a 409 from a stay change, return `findFreeUnits(booking.room_type_id, dates)` (same type, same price) and show "1C is free for these dates: move there?".
2. Add a `moveBooking` operation that allows a target unit in another property **of the same room group** (same name and price, by `lib/groups.ts`). It updates `property_id`, `room_id`, `room_type_id` and `booking_rooms` and keeps payments, `created_by` and history on the same booking.
3. Filter the unit list to free units of the same type first, and mark the others with their price.

---

## B2-07 (Medium): early check-out

**Scenario**
A guest booked 1–6 Dec (₦150,000, paid) leaves on 3 Dec. Staff press **Check out**, and the dialog says "change it under Extend stay first if you are giving money back" (`BookingSheet.tsx:174`).
```ts
// crm-ops.ts:273-276
if (body.status === 'completed') {
    update.checked_out_at = new Date().toISOString();
    await supabase.from('availability').delete().eq('booking_id', id).gte('date', today);
}
```

**What goes wrong**
- **Calendar:** correct. The nights from 3 Dec are freed.
- **Booking record:** it still says 1–6 Dec, 5 nights. The calendar bar and reports show the guest staying to the 6th (`crm/calendar/route.ts:41` keeps `completed`).
- **Money:**
  - After checkout the stay panel is hidden (`BookingSheet.tsx:320` `!closed`), so the total can no longer be lowered from the ops app.
  - If an admin records a refund instead, `paid < total` and the guest appears in the **owing** list (`occupancy.ts:108-115` includes `completed`).
  - The commission line silently flips to `awaiting_payment` (`commission.ts:102`).
  - Under the draft policy (credit, not cash) there is nowhere to record the credit.

**Fix**
When `check_out > today` on checkout, ask "Unused nights: N (₦X)". Then:
- set `check_out = today` and `nights`;
- write either the agreed refund or a `Credit out` row (B2-04), and lower `total_amount` by the same amount so the balance is 0;
- keep `standard_rate`, so commission follows the new total.

---

## B2-08 (Medium): no-shows are never closed

`missedP` shows a confirmed or paid booking only until 3 days after its check-out (`ops/today/route.ts:79-85`). Nothing in Inngest closes it: `expire-bookings.ts` only handles `pending` holds and stranded nights.

The result:
- every night of a long booking stays blocked for a guest who never came;
- the booking counts in revenue (`reports LIVE`) and, if paid, in commission;
- an unpaid one sits forever in "owing".

**Fix**
Add a step to the existing 5-minute cron. At 14:00 Lagos on `check_in + 1`, push "X has not checked in". For bookings still `confirmed`/`paid` with `check_in < today - 1`, push again daily. Do not auto-mark them: a guest may have arrived without being checked in.
Optionally release the nights from `today + 1` on with an admin confirm.

---

## B2-09 (Medium): what the guest is told

- The only guest email is "Booking Confirmed" (`payment-confirmed.ts:259-303`), sent once and only for Paystack bookings. Staff bookings get no message at all.
- A date change, room move, cancel or refund sends the guest nothing. The `stay_changed` audit entry is internal.
- There is no cancellation, refund or date-change text on the website, the pay page or the email. The only promise on the site is the room-group "move or refund within 1 hour" (`rooms/[slug]/GroupClient.tsx:134-141,197`).
- `GET /api/user/bookings` is read-only and `/account` only links to the listing (`account/page.tsx:272`). Guests cannot cancel or change online.

**Recommendation**
Keep changes staff-only for now (bank-transfer refunds need a person). Add:
1. a "Request a change / cancel" WhatsApp button on `/account` and in the confirmation email, prefilled with the booking reference;
2. the written policy on the checkout page and in the email, with `bookings.policy_version` saved at booking time so the rule that applies is provable;
3. after a stay change, cancel or refund, a "Send update to guest" WhatsApp link in the BookingSheet with the new dates, room, total and balance. There is already a `ContactButtons` message builder (`BookingSheet.tsx:242-246`).

---

## B2-10 (Medium): cancelling paid bookings is silent

Lowering a price pushes the owner (`crm-ops.ts:321-324`), and so do removing a payment and "Confirmed with nothing paid". Cancelling or no-showing a booking with money on it only writes `audit_log` (`:280`).

Caretakers can do this on every property (`require-ops.ts:36`), and the freed room can then be resold by hand. This is Plausible as a fraud path.

**Fix**
In the cancel/no-show branch, if `ledgerSum > 0` or `booking.status === 'paid'`, call `pushToAdmins('Paid booking cancelled', ...)`. Consider limiting the cancellation of paid bookings to admin and customer_rep, as refunds already are (`crm-ops.ts:385`).

---

## B2-11 (Low): refund limits and Paystack refunds

- The over-payment guard only runs for `amount > 0` (`crm-ops.ts:424`). A refund of ₦1,500,000 on a ₦150,000 booking (an extra zero) is accepted, and the ledger goes negative. Fix: refuse refunds larger than `already` unless `force` is set.
- Refunds of Paystack payments are done in the Paystack dashboard and typed in by hand as method `Refund`. `refund.processed` events are dropped (`webhooks/paystack/route.ts:30`). Fix (later): handle `refund.processed` by writing the negative ledger row with `paystack_reference`.

---

## B2-12 (Low, Plausible): non-atomic writes

- `updateBooking` claims or releases availability (`:258-260`, `:276`, `:279`) and only then updates `bookings` (`:346`). If that update errors, the calendar has moved but the booking has not. For a cancel, the nights are gone while the booking is still live.
- Two staff editing the same stay at once are only stopped if the **status** differs (`expectedStatus`). The date check is client-side only (`BookingSheet.tsx:179-185`), and the CRM modal has none.
- **Fix:** send `expectedCheckIn/expectedCheckOut/expectedRoomId` and check them on the server. On a failed `bookings` update after a claim, put the old cells back with `reclaim` on the old dates. The long-term fix is a single Postgres function.

---

## B2-13 (Low, Plausible): times

- The schema defaults are `check_in_time '2:00 PM'` and `check_out_time '11:00 AM'` (`schema.sql:53-54`). The comment at `api/properties/route.ts:83` says 12pm/3pm, and the draft policy says 12pm/2pm. The live values per property are not known (DB not read).
- All logic is date-only (`lagosToday()`). Nothing knows about 10am (extension cut-off), noon (check-out) or late check-out.
- **Fix:** set every property to 2:00 PM / 12:00 PM and change the default. Add `lagosHour()` next to `lagosToday()` for the extension rule below.

---

## Policy gaps

| Draft policy rule | App today | Smallest change |
|---|---|---|
| Full refund if cancelled 48h+ before check-in | Cancel releases nights. All money goes to "refund due" whatever the timing. No time check. | Work out the hours to `check_in` + property `check_in_time` (Lagos). The cancel dialog shows the "Full refund" tier and sets `kept_amount = 0` (B2-04). Save `cancel_tier` in the audit detail. |
| 24–48h: 50% back or credit | No way to keep 50%, no credit | `kept_amount = 50%`, or `Credit out` for 100% (B2-04). The dialog offers both and the guest's choice is logged. |
| Under 24h: first night charged | Same as above | `kept_amount = ` first night's price (`price_per_night`, or that date's override). The rest is refund due. |
| No-show (not in draft; recommend adding) | Marked by hand only, and all money shows as refund due. The never-arrived reminder lasts 3 days. | Add a rule, e.g. first night kept and the rest per the under-24h tier, then apply it in the no-show action. Add the reminder push (B2-08). |
| One free date change | Unlimited changes, no fee, and price defaults to "Keep" | Count `stay_changed` audit rows where the dates changed (not the room) on non-pending bookings. Once one exists, the panel says "Free change used" and needs an admin/rep, or a fee typed into the total. Default price = re-quote (B2-05). |
| Extensions must be asked by 10am | No time logic. Extending works any time, even after the guest is past check-out. | In `updateBooking`, when `checkOut` grows and `booking.check_out <= today` and Lagos hour >= 10, still allow it but push "Late extension" to admins and tag it in the audit. The UI shows a warning after 10am. |
| Extension when the same room is busy | Only "Not free on <date>". No suggestion and no cross-building move. | Return `findFreeUnits` in the 409 response and offer a one-tap move. Add a same-group cross-property `moveBooking` (B2-06). |
| Extension at an agreed price | Works ("Agreed / discount" sets the whole new total) and alerts if under 70% of the listed rate | OK. Only the "Same rate" figure must be fixed (B2-05). |
| Early check-out becomes credit, not cash | Nights freed. Total, dates and nights unchanged. No credit concept. The UI hints at lowering the total, which means cash. | Checkout flow for early leavers: set `check_out = today`, write `Credit out` for the unused nights, lower the total by the same amount (B2-07). |
| Check-in 2pm, check-out 12pm | Schema default 11:00 AM, comment says 12/3. Per-property free text. | Set all properties and the default to 2:00 PM / 12:00 PM. These already show on the listing, the pay page and the email. |
| Arrival promise: look at the room, within 1 hour moved or fully refunded | No dedicated action. "Cancel" on a checked-in guest wipes history (B2-01). Moves fail or rewrite the past (B2-03), and cross-building moves are impossible (B2-06). | Two buttons on a checked-in booking, shown only while `now - checked_in_at <= 60 min`: **Promise: move** (move from tonight, same group, any building) and **Promise: refund** (admin/rep; status `cancelled`, `kept_amount = 0`, reason `promise`, nights from today freed, admin push). After 60 minutes the buttons disappear and the normal rules apply. |
| Guests know the rules | No policy text anywhere a guest sees it. No change or cancel messages. | Policy block on the checkout page, the confirmation email and the lock WhatsApp text. Save `policy_version` on the booking. Add a "Send update to guest" link after any change (B2-09). |
| Guest self-cancel or change online | Not possible (read-only). | Keep it staff-only. Add a "Request change / cancel" WhatsApp link with the booking reference. Do not build self-cancel until the refund tiers and credit exist. |
| Commission when money is kept or credited | Cancelled means 0 commission even if 50% or the first night is kept. Credit has no effect. | Decide the rule. Smallest version: commission on `kept_amount` for cancelled bookings (add `kept_amount > 0` lines to OPEN with commission = 1.5% of kept). |
