# 9jaRooms system check, 9 Dec 2026: summary for the owner

Six reviewers read the whole booking system. They only read the code: they did not touch the live website, the database or Paystack, and they changed nothing.

- Three tried to **attack** it:
  - A1: guests cheating the website
  - A2: payment tricks
  - A3: staff and data access
- Three looked for **problems**:
  - B1: double bookings
  - B2: cancel, extend and date change
  - B3: payments and confirmations

I re-checked the most serious findings in the code myself, and they are real. The full reports, with exact lines and fixes, are the other files in this folder.

## The good news (attacks that failed)
- A guest **cannot** change the price, pay less than the booking costs, book a hidden room, see another guest's booking, or get the address before paying.
- Fake Paystack messages are rejected.
- Two people trying to grab the same room and night at the same moment **cannot both win**. The core double-booking guard holds.
- Junior staff **cannot** change the bank account, create logins, reset passwords, run commission or delete buildings.

## The real problems, most serious first

### 1. Can hurt you today (staff app is live)
| # | Problem | What it means in real life |
|---|---|---|
| B1-01 | Walk-ins and WhatsApp deals that are not put in the app | The app still shows the room as free, so it can be sold twice. This is the most likely real cause of double bookings. |
| B1-02 | One physical room can exist twice in the system | When we split Garki into Ikeja St / Oyo St / Area 3 buildings, re-adding a room in the new building gives one door **two calendars**. **The split must be done with a "move room" tool, not by re-adding rooms.** |
| B2-01 | Cancelling or no-showing a guest who already checked in wipes **all** their nights, past nights included | History is lost, and the full payment shows as "refund due". |
| B2-02 | Any staff member can set any status | For example, marking a future booking "checked out" frees the room while it still counts as revenue. In the console this is one click with no confirmation. |
| B2-03 | Moving a guest to another room in the middle of their stay tries to move the nights they already slept too | The move fails, or the history is rewritten. |
| A2-03 | One bank transfer can be used to "pay" two bookings | The transfer reference is optional and loosely checked, and the same receipt photo can be reused. |
| A2-04 | Refunds have no limit and no approval | Two staff can refund the same payment, and the person who records the refund also sends it. |
| B1-06 | Nothing stops two guests being checked into one room | The screens show only one of them, so a double booking is invisible. |
| A3-03 | Any staff login can copy the whole guest list | This includes phone numbers, emails and ID numbers. |

### 2. Must be fixed BEFORE online payment is switched back on
| # | Problem |
|---|---|
| B3-04 | The guest form (name, phone, email) and the Pay button are no longer on the property page. Online payment cannot simply be switched on; the form must be built back. |
| A1-01 | One person can hold every room for free with fake emails: unpaid holds of up to 90 nights, 6 per connection, and each hold sends WhatsApp alerts to caretakers. |
| A1-02 | One request for availability over a huge date range can crash the server and run up the Vercel bill. |
| A2-01 / B3-01 | A real first payment can be wrongly flagged "PAID AGAIN, refund", so nobody gets the confirmation. |
| A2-02 | Bookings made by staff have no amount check: a ₦1 Paystack payment with their reference confirms the room. |
| B3-02 / B3-03 | If the room is lost or the email is mistyped, the paying guest may never get the address. There is no WhatsApp or on-screen fallback. |
| B1-07 / B1-08 | The group page can show rooms as free when they are not. Database reads are cut at 1,000 rows, and a night counts as "free" even when no single room is free for the **whole** stay. |
| B3-06 | The price shown can differ from the price charged (holiday prices and discounts). |
| B3-12 / B3-13 | No policies are shown or sent anywhere, the `/terms` link is broken, and there is no marketing consent (needed under Nigeria's data law). |

### 3. Needed for the new guest policies
| # | Problem |
|---|---|
| B2-04 | The app cannot record "money we keep" (cancellation fee, first night) or "credit for next stay". Every naira on a cancelled booking shows as refundable. |
| B2-05 | Date changes are not re-priced properly: a shortened stay stays overpaid, and long-stay discounts are ignored. |
| B2-06 | An extension cannot move the guest to an identical room in another building of the same group. |
| B2-08 | No-shows are never closed automatically, so the room stays blocked. |
| B2-09 | Guests are never told about a date change, room move, cancellation or refund. |
| B1-09 | On check-out day, the room stays off sale until the caretaker taps "Check out". This costs same-day sales. |

### 4. Housekeeping (lower risk)
- Changes to group or property text and photos are not recorded, so nobody can see who changed what (A3-01, A3-02).
- Cancelling a paid booking sends no alert to the owner (B2-10).
- Anyone can sign up with a staff-style username (A3-10).
- The "New group" form could leave a half-made group showing on the website if a save failed (A3-04). **Already fixed** (commit 46b311d).

## When a double booking happens anyway: what staff do
1. **Who keeps the room:**
   - The guest already inside never moves at night.
   - Otherwise, whoever confirmed **and paid first** keeps it.
   - If that is a tie, the longer stay keeps it.
2. **Tell the other guest before they travel.** Call them, don't text.
3. **Re-house them, best option first:**
   - (a) an identical room in the same building: Find → change the room on the same booking;
   - (b) an identical room in another Garki building;
   - (c) an upgrade at the same price;
   - (d) a full refund the same day, and help them find a nearby room.
4. **Goodwill:**
   - moved within the building: a small extra (late check-out, water or snacks);
   - moved to another building: free ride plus one night discounted;
   - refunded: full refund plus a discount on the next stay.
5. **Record everything in the app.** Never just hand over another key. Write a note starting "DOUBLE BOOKING:" on both bookings.
6. **Find the cause** (walk-in not entered, duplicate room, two people editing at once) so it is fixed once.

Moving a guest to **another building** today needs a workaround: a new booking, a matching payment and refund line, then cancelling the old booking. The exact steps are in B1, section 3. The app should get a proper "move to another building" button.

**What the app should do automatically (to build):**
- a check every 5 minutes that alerts admins to any clash;
- a "Conflicts" card on the Today screen;
- a check-in guard;
- a "Walk-in" button so caretakers enter same-day guests in two taps.

## Suggested fix order
1. **Batch 1, protect today:**
   - cancel/no-show keeps past nights;
   - allowed status changes only;
   - transfer reference compulsory and unique;
   - refund cap and admin-only refunds;
   - check-in guard, plus the 5-minute clash check with alerts;
   - "move room to another building" tool (needed before the Garki split);
   - Walk-in button.
2. **Batch 2, before online payment:**
   - hold limits (max ~14 nights unpaid, never more than half the free rooms, phone required);
   - date-range cap;
   - "already paid" decided from the payments ledger;
   - amount check on every booking;
   - guest form back on the property page, with consent and policies;
   - address fallback (WhatsApp button on the confirmation page, staff push);
   - accurate group page;
   - one shared price quote.
3. **Batch 3, policies:**
   - kept-money and credit lines;
   - re-priced date changes;
   - extend into another building;
   - auto no-show;
   - messages to guests about changes.
4. **Batch 4, housekeeping:**
   - record text and photo changes;
   - guest list export for admins only;
   - alerts on paid cancellations.
