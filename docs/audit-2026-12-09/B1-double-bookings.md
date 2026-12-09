# B1 · Double bookings and availability integrity

Audit date: 9 Dec 2026 · Branch `room-groups` (local, not deployed) · Reviewer: reliability (B1)
Method: code review and reasoning only. Offline unit tests run: `vitest run src/lib/booking` passes (15/15). Two offline logic probes were also run (pure functions, no network or database); results are quoted under B1-08 and B1-10. `scripts/test-claim-race.mjs` was **not** run because it needs the live database.

Context that changes the weighting:
- On this branch the property page still shows "Direct payment coming soon" and sends guests to WhatsApp (`src/app/property/[id]/PropertyDetailClient.tsx:881`). Today almost every booking is entered by staff (New booking, Lock, Hold & pay link, viewings), so the website and Paystack races are **dormant until online payment is switched back on**. The staff paths are live now.
- The core guard is good. `availability` has `UNIQUE(room_id, date)` (`supabase/schema.sql:115`). `claimDates` only inserts, then checks the result (`src/lib/booking/hold.ts:87-110`). Blocks never overwrite a booking's night (`src/lib/booking/crm-ops.ts:540-565`). Most double bookings that remain do not come from two requests racing for one row. They come from (a) bookings that never reach the table, (b) one physical room having two room ids, and (c) a few spots where a live booking can silently lose its rows.

## Summary table

| ID | Severity | Likelihood | Title | Where |
|---|---|---|---|---|
| B1-01 | High | Likely | Walk-ins or WhatsApp deals not entered in the app, so the room still shows free | process; `src/lib/booking/hold.ts:3-6` |
| B1-02 | High | Plausible (likely during this week's building split) | The same physical room can exist twice (two listings, or phantom "A1..An" units), giving two independent calendars | `src/app/api/crm/rooms/route.ts:66`, `src/app/api/crm/room-types/route.ts:98-110`, `src/app/api/crm/properties/route.ts:125-134`, `src/app/api/crm/rooms/route.ts:172`, `src/lib/booking/crm-ops.ts:249` |
| B1-03 | Medium | Plausible (rare, silent) | Restoring a cancelled, expired or no-show booking can lose its nights to the "stranded nights" cron | `src/lib/booking/crm-ops.ts:282-286` and `:346`, `src/lib/inngest/functions/expire-bookings.ts:56-68` |
| B1-04 | Medium | Plausible | Two edits of the same booking at once (two staff, or a double tap): the booking row and its nights end up describing different rooms or dates | `src/lib/booking/crm-ops.ts:195-197`, `:258`, `:346-351`, `src/lib/booking/hold.ts:160-161` |
| B1-05 | Medium | Plausible | A whole-flat or duplex booking with no `booking_rooms` rows shrinks to one room on its next reclaim; the other rooms go back on sale | `src/app/api/bookings/route.ts:653`, `src/lib/booking/hold.ts:120-124` and `:160-161`, `src/lib/booking/crm-ops.ts:233` |
| B1-06 | Medium | Likely (as a gap) | No guard at check-in and no conflicts view; Today and the daily log show only one booking per room | `src/lib/booking/crm-ops.ts:282-289`, `src/components/ops/OpsApp.tsx:138`, `src/lib/booking/occupancy.ts:82` |
| B1-07 | Medium | Plausible to likely | Availability reads have no end date and no paging, so Supabase's 1,000-row cap cuts them and taken nights show as free | `src/lib/groups.ts:147-151`, `src/app/property/[id]/page.tsx:96-100`, `src/app/api/ops/today/route.ts:96-104`, `src/app/api/ops/availability/route.ts:61-67` |
| B1-08 | Medium | Likely in busy weeks | Group page says "bookable" when no single room is free for the whole stay, so the booking then fails | `src/app/rooms/[slug]/GroupClient.tsx:33-37`, `:47-51`, `:181`; `src/lib/groups.ts:164-166` vs `src/lib/booking/room-types.ts:142-161` |
| B1-09 | Medium | Likely | On check-out day the room is off sale for tonight until the caretaker taps Check out (false "full") | `src/lib/booking/hold.ts:172-173`, `src/lib/booking/room-types.ts:159`, `src/app/api/bookings/route.ts:754-760` |
| B1-10 | Low | Plausible | A stray numbered room code changes the duplex grouping (proven offline: room "10" becomes a 1-room "duplex"; room "1" joins duplex 1) | `src/lib/booking/options.ts:40-55`, `src/app/api/bookings/route.ts:516-534` |
| B1-11 | Low | Plausible | Removing a room skips overstaying guests and bookings made during the removal | `src/app/api/crm/rooms/route.ts:111-112`, `:150-152` |
| B1-12 | Low | Plausible | After a "move from tonight", a later extension or re-date tries to claim past nights on the new room: false "not free" | `src/app/api/crm/rooms/route.ts:175-185`, `src/lib/booking/crm-ops.ts:252-258` |
| B1-13 | Low (dormant) | Plausible | The cron extends a Paystack hold whose nights may already belong to someone else | `src/lib/inngest/functions/expire-bookings.ts:42-47`, `src/lib/booking/hold.ts:75` |
| B1-14 | Low (dormant) | Plausible | The late-payer rescue looks only in the booking's old room type; after rooms move between groups it refunds instead of moving | `src/lib/booking/payment-confirmed.ts:102-104` |
| B1-15 | Low | Plausible | Hard-deleted bookings and SQL imports: orphan "booked" rows block a room forever, and bookings without rows protect nothing | `supabase/schema.sql:115` (`ON DELETE SET NULL`) |
| B1-16 | Low | Plausible | A staff booking can be created, then a 500 error is shown; staff book again elsewhere and a ghost booking holds a room | `src/app/api/bookings/route.ts:1008-1013` |
| B1-17 | Low | Certain | The race test script runs an older copy of `claimDates`, so it no longer proves the live rule | `scripts/test-claim-race.mjs:12-27` vs `src/lib/booking/hold.ts:54-85` |

---

## Findings in detail

### B1-01 · Walk-ins and WhatsApp deals that never reach the app (High, Likely)
**Sequence.** 1) A caretaker takes a walk-in for Unit R3 tonight, collects cash and hands over the key, but does not enter it (or plans to enter it "later"). 2) A rep, or the website once payments are on, checks Find or the group page: R3 is free, because the only source of truth is the `availability` table (`hold.ts:3-6`). 3) The rep sells R3 to a WhatsApp guest. Two guests, one room.
The same happens when a rep agrees a room on WhatsApp ("it's yours, send the transfer") without tapping **Lock** first.
**Why it matters here.** 85% of stays are same-day and run on WhatsApp. This is the most likely real-world cause of a double booking, and no code can prevent it.
**Fix.** House rule: "No key, no promise, without a booking or a Lock in the app first." Lock takes 5 seconds and lasts 5–60 minutes. In the app: a big "Walk-in" button on Today that books the unit tonight in two taps. A daily 11:00 "rooms with a guest but no booking" check by the caretaker (the Rooms Now screen already lists every unit). See the runbook below.

### B1-02 · One physical room, two room ids (High, Plausible, likely during this week's restructure)
**Code.**
- Adding rooms checks for duplicate codes **only within the same listing**: `const clash = codes.filter(c => (existing || []).some(r => r.is_active && norm(r.unit_code) === c));` (`crm/rooms/route.ts:64-67`, where `existing` is this property's rooms only).
- "Add a room type with N units" creates made-up units `A1..An` with **no check** against real rooms (`crm/room-types/route.ts:98-110`; same in `crm/properties/route.ts:125-134`). It is still reachable from the CRM Edit-property modal (`src/app/crm/properties/EditPropertyModal.tsx:81-92`).
- Guests can only be moved inside the same listing (`crm/rooms/route.ts:172`, `crm-ops.ts:249`: `room.property_id !== booking.property_id` → "That unit is not in this property").
- `docs/ROOM-GROUPS.md` ("Still to build") says that moving rooms between buildings today means: "add rooms to the new building and remove them from the old listing".

**Sequence.** 1) The team splits Garki into one listing per building and re-adds R1–R9 under "Ikeja Street". 2) The old combined listing still has R1–R9 active, because they carry future bookings and removing them needs a move target *in the same listing*, which does not exist. 3) The old R3 holds guest A for 12–14 Dec, and the new R3 is empty for the same nights. The group page (`groups.ts:93`) now shows both, and Find shows the new R3 as free. 4) Guest B is sold "R3" in the new listing. Two guests, one door.
The phantom-units variant: an admin creates "Studio, 3 units" in a building that already has studios R1–R3. That creates A1–A3, and the website sells six studios for three doors.

**Fix.**
1. Build "Move room to another building" as `UPDATE rooms SET property_id = <new>` on the **same room id**, plus `bookings.property_id` for its future bookings. This is exactly what the Kaura consolidation did (`supabase/migrations/crm-revamp.sql:155-161`), so its calendar and history move with it.
2. Remove the "N units" field from the Edit-property and Create-property forms; rooms only come from real room numbers.
3. Warn when a code being added is active in another listing in the same area.
4. Until this ships: never re-create a room that still exists. Move its future guests first; if they cannot be moved, keep the old room and do not add the new one.

### B1-03 · A restored booking can lose its nights to the cron (Medium, Plausible)
**Code.** Restoring (`cancelled`, `expired` or `no_show` → `confirmed`, `paid` or `checked_in`) reclaims the nights first and writes the new status last:
`const conflicts = await reclaim(supabase, id, rooms.length > 1 ? rooms : [roomId], dateRange(checkIn, checkOut), 'booked');` (`crm-ops.ts:284`). Several awaited audit and push calls follow (`:315-340`), and only then `.update(update)` (`:346`).
The cron removes **all** nights, including "booked" ones, of dead bookings that have no payment row: `if (free.length) await supabase.from('availability').delete().in('booking_id', free);` (`expire-bookings.ts:60-67`). It picks the ids in one query and deletes in a later query, without re-checking the status.
**Sequence A.** The cron selects cancelled booking X (no payments, updated more than 10 minutes ago). Staff restores X: reclaim succeeds and status becomes confirmed. The cron then deletes X's rows. X is confirmed with **no nights**, so the room shows free.
**Sequence B.** Staff reclaims X's nights. While the push notifications are being sent, the cron runs, sees X still "cancelled" and deletes the rows. Staff's update then marks X confirmed.
Unlike `recordPayment` (`crm-ops.ts:468-478`) and `confirmPaidBooking` (`payment-confirmed.ts:150-157`), `updateBooking` has **no re-check after the status write**.
**Likelihood.** Rare (the window is about 0.1–3 s against a 5-minute cron), but silent. A restored booking for a guest who paid cash with no ledger row fits exactly.
**Fix.** Do the release in one SQL statement that re-checks the status: `delete from availability where booking_id in (select id from bookings where status in ('expired','cancelled','no_show') and updated_at < now()-interval '10 min' and not exists(select 1 from booking_payments p where p.booking_id = bookings.id))`, as an RPC. In `updateBooking`, write the status before reclaiming (or reclaim again after the update), as the payment paths already do.

### B1-04 · Concurrent edits of one booking (Medium, Plausible)
**Code.** `expectedStatus` is optional and only compares status (`crm-ops.ts:197`). Each edit reclaims (`:258`) and then writes the whole stay (`room_id`, `check_in`, `check_out`, `nights`) with `.eq('id', id)` and no version check (`:346-351`). `reclaim` deletes any of the booking's rows that are outside its own plan (`hold.ts:160-161`).
**Sequence.** Staff X extends guest G (room R1) to 5 Jan. At the same moment staff Y moves G to R2 (old dates). X's reclaim finishes (R1 to 5 Jan). Y's reclaim claims R2 and deletes all R1 rows as "extra". Y's row update lands. X's row update lands last, because X's request awaits `pushToAdmins` ("Stay extended…") first. The booking now says R1 to 5 Jan, while its nights sit on R2 to 3 Jan. R1 shows free while G sleeps in it.
**Fix.** Optimistic lock: read `updated_at`, then finish with `.update(update).eq('id', id).eq('updated_at', booking.updated_at)`. If 0 rows are updated, re-run reclaim for the row that won and return 409. Better: one Postgres function doing `SELECT … FOR UPDATE` on the booking, then claim, then update. Also disable the Save button while a request is in flight.

### B1-05 · Whole-flat bookings losing their other rooms (Medium, Plausible)
**Code.** The bundle path claims all rooms (`bookings/route.ts:632`) but writes `booking_rooms` without checking the error: `await supabase.from('booking_rooms').insert(bookingRoomRows);` (`:653`). `roomsOfBooking` falls back to the single `room_id` when that table has no rows (`hold.ts:120-124`). `reclaim` then deletes every row not in the plan: `const extra = (after || []).filter(c => !want.has(...))…delete()` (`hold.ts:160-161`).
**Sequence.** The `booking_rooms` insert fails (network blip), or this is an old bundle from before the table was filled. The guest pays: `confirmPaidBooking` calls `reclaim(roomsOfBooking(...)=[1A])` (`payment-confirmed.ts:96-98`). 1B and 1C lose their nights and become sellable singles while the family has the whole duplex. The same happens on any date change or restore, and `crm-ops.ts:233` (`rooms.length > 1`) then also allows moving the "bundle" into one room.
**Fix.** Check the insert error and roll back. Make `roomsOfBooking` return the union of `booking_rooms` and the rooms that currently hold rows for this booking. Never let `reclaim` delete rows on rooms it was not asked about. Back-fill `booking_rooms` for old bundles (SQL 2 below finds them).

### B1-06 · Nothing stops two guests being checked into one room; double bookings are invisible (Medium, gap)
**Code.** Check-in from `confirmed` or `paid` only flips held rows to booked: `await supabase.from('availability').update({ status: 'booked' }).eq('booking_id', id).eq('status', 'held');` (`crm-ops.ts:287-289`). It does not check that tonight's row belongs to this booking or that no other guest is checked in. On screens, `bs.find(b => b.room_id === u.id && b.status === 'checked_in')` (`OpsApp.tsx:138`) and `if (!byUnit.has(b.room_id) || …) byUnit.set(...)` (`occupancy.ts:82`) keep one booking per room and silently drop the second.
**Fix.** On check-in: (1) verify that every remaining night row is owned by this booking (`reclaim(..., 'booked')` from today), and (2) refuse when another booking is `checked_in` on the same room and not past its check-out, telling staff who it is. Add a **Conflicts** card at the top of Today (two live bookings on one room or night, a live booking missing nights, rows owned by dead bookings) and a push to admins when one appears.

### B1-07 · Truncated availability reads (Medium, Plausible to likely)
**Code.** These queries have no end date and no `.range()` paging, and the repo has no Supabase `max_rows` override, so the hosted default of 1,000 rows applies:
- Group page: `.in('room_id', unitIds).gte('date', today)` (`groups.ts:147-151`), across every unit in every building of the group.
- Property page: `.in('room_id', roomIds).gte('date', …)` (`property/[id]/page.tsx:96-100`). The comment says "next 90 days", but there is no upper bound.
- Today, "All properties": all units × 30 days of held or booked rows (`ops/today/route.ts:96-104`).
- Find, "all": all units × the stay (`ops/availability/route.ts:61-67`).

**Sequence.** Garki has 3 buildings and about 30 studios. Ten monthly guests (₦650k statics) booked 3 months ahead make about 900 future rows, plus normal bookings, which passes 1,000. PostgREST returns an arbitrary 1,000 (there is no `order`), so some fully booked nights show as free.
**Impact.** The server re-checks with bounded queries (`findFreeUnits`, `claimDates`), so **no double booking**. But guests and staff are told "free" and then refused, and the Units grid can miscount duplex extra rooms.
**Fix.** Bound every read to the visible window (for example, today to today+120) and page with `.range()`. Or better, use a small RPC that returns only the full nights per member or type (`group by date having count(*) = units`).

### B1-08 · Group page: free per night is not free for the stay (Medium, Likely in busy weeks)
**Code.** A member counts as full on a night only when every unit is taken (`groups.ts:164-166`). The calendar greys a night only when every member is full (`GroupClient.tsx:33-37`). `pick` accepts a member that is not full on any night (`:47-51`). Booking needs **one unit free for every night** (`room-types.ts:142-161`; `bookings/route.ts:409-415` → 409 "This room is fully booked").
**Offline probe (pure logic).** Two units: U1 taken on night 1, U2 taken on night 2. The result was `{ fullNights: [], pickable: true, singleUnitFree: false }`. The group page sends the guest on to a booking that must fail.
Second shape: building A is free only on 10 Dec and building B only on 11 Dec. The calendar shows both nights open, `pick` is null, and the message says "every room of this type is taken on at least one of those nights" (`:181`), which is untrue and confusing.
Also: `revalidate = 60` (`rooms/[slug]/page.tsx:8`) serves data up to 60 s old, and overstays are not counted on the group page.
**Fix.** When dates are chosen, call a small API that runs `findFreeUnits` for each member and returns the first member with a whole-stay free unit. Grey out check-out dates that cannot be reached. If none exists, say "No single room is free for all those nights; message us and we'll split your stay", and send that to WhatsApp.

### B1-09 · Check-out day counts as an overstay (Medium, Likely; false "full")
**Code.** `overstayRooms` uses `.eq('status', 'checked_in').lte('check_out', lagosToday())` (`hold.ts:173`). A guest whose check-out is **today** and who has not yet been checked out makes the room unbookable tonight: in `findFreeUnits` (`room-types.ts:159`), on the website (`bookings/route.ts:755-759`, "this room is not free tonight") and in Find (`ops/availability/route.ts:74`).
**Impact.** In a same-day business, every room being vacated today is off sale until the caretaker taps Check out, which they often do late or not at all. The rule is safe, but it costs sales. Separately, a guest who really overstays into a room someone else booked earlier gets no alert (see the runbook).
**Fix.** Treat a checked-in guest as an overstay only after the property's check-out time (Lagos time), or show the room as "free after check-out" and let staff book it with a warning. Send a 12:30 push "R3: Ada was due out at 12:00, check her out or extend". Also treat a forgotten "cleaning" block, which takes the whole night off sale (`crm-ops.ts:561-565`), the same way: show "blocked since …" on Today.

### B1-10 · Duplex grouping depends on loose unit codes (Low, Plausible)
**Code.** `const m = (r.unit_code || '').match(/^(\d+)/)` (`options.ts:43`). Any active room whose code starts with a digit joins a "duplex".
**Offline probe.** Rooms 1A, 1B, 1C, 10 and 1 gave `[{"duplexNo":"1","roomIds":["y","a","b","c"]},{"duplexNo":"10","roomIds":["x"]}]`. When 1A was taken, the only free "duplex" was the single room 10. The bundle path would sell it as a "1-Bed Flat" at the whole-duplex price (`bookings/route.ts:518-525`). A room coded "1" makes duplex 1 a 4-room unit (a 3-bed booking takes 4 rooms; a 2-bed locks the wrong rooms).
**Fix.** A duplex is exactly `^\d+[A-C]$` with 3 rooms. Anything else is ignored and reported to admins.

### B1-11 · Room removal edge cases (Low, Plausible)
- Live bookings are found with `.gte('check_out', today)` (`crm/rooms/route.ts:111-112`), so a checked-in guest **past** check-out is not offered a move. The room is switched off with a guest still inside, and their extension then fails ("not in this property").
- A booking placed between the `live` query and `is_active = false` (`:150`) keeps its nights on a switched-off room, so the guest is booked into a room that no longer exists.
**Fix.** Include `status = 'checked_in'` regardless of date. Re-run the live check after deactivating, and roll back if anything new appeared.

### B1-12 · Moved-from-tonight stays break later edits (Low, Plausible)
`moveRestOfStay` leaves the slept nights on the old room and sets `bookings.room_id` to the new one (`crm/rooms/route.ts:175-185`). A later date change reclaims `check_in → check_out` on the **new** room (`crm-ops.ts:252-258`), including past nights that belong to whoever slept there. Result: "Not free on <past date>", or, when free, the history rows are rewritten. Staff then often work around it with a second booking.
**Fix.** In `updateBooking`, reclaim only nights from today onwards when the stay has started, and keep past rows untouched.

### B1-13 · The cron extends a Paystack hold without re-claiming (Low, dormant)
`expire-bookings.ts:42-47` pushes `expires_at` out by 15 minutes for "payment in progress". Between expiry and the cron run, another guest's `claimDates` may already have deleted the held rows (`hold.ts:75`) and taken the room. The guest keeps paying for a room they no longer hold. The payment code then moves them or flags a refund, so this is safe but bad for the guest. **Fix:** before extending, `reclaim(..., 'held')`; if that fails, do not extend, and show "this room was just taken" on the payment page.

### B1-14 · The late-payer rescue uses the old room type (Low, dormant)
`for (const u of await findFreeUnits(supabase, booking.room_type_id, dates))` (`payment-confirmed.ts:103`). After NewGroupSheet moves rooms into another group, the old type may have no units, or be hidden. The rescue then finds nothing and refunds, even though an identical room exists in the new group or in another building of the same website group. **Fix:** search the booking's *website group* (same area, name and price; `groups.ts:98`) across buildings.

### B1-15 · Orphan rows, deleted bookings and imports (Low, Plausible)
`booking_id UUID REFERENCES bookings(id) ON DELETE SET NULL` (`schema.sql:115`). If a booking row is ever hard-deleted (SQL clean-up), its "booked" rows stay with no booking and block the room forever. They are never treated as stale (`hold.ts:68`) and only an "available" block clears them. There is no in-app import, but any SQL backfill of bookings (for example from the occupancy sheet) creates bookings with **no rows**, and those protect nothing, because no database rule links a live booking to its nights. **Fix:** run SQL 2 and SQL 3 below after any import, and add them to the nightly integrity job.

### B1-16 · Ghost staff booking after a 500 error (Low, Plausible)
Any exception after the claim (for example in `pushBooking` or `logMaintenance`) lands in `catch` → "Failed to create booking" (`bookings/route.ts:1008-1013`), while the confirmed booking and its nights already exist. `requestId` and `/api/ops/request/[id]` cover a retry with the same id. A staff member who instead starts a new form books the guest elsewhere, and the first room stays falsely full. **Fix:** wrap the push and notification calls so they never throw after the claim, and make the phone always check `/api/ops/request/<id>` on any error.

### B1-17 · The race test no longer tests the live rule (Low, Certain)
`scripts/test-claim-race.mjs:12-27` copies an older `claimDates`. It never deletes non-held rows, and it has no `.eq('status','held')` or `.neq('status','booked')` re-check at delete time. Its pass result therefore says nothing about `hold.ts:54-85`. **Fix:** import the real function (compile `hold.ts`), or move the race test to a disposable branch database.

---

## Scenarios checked and blocked (one line each)

- Two guests or staff claim the same unit and nights: the `UNIQUE(room_id, date)` (`schema.sql:115`) plus insert-only upsert `ignoreDuplicates: true` (`hold.ts:89-91`) plus the verify (`hold.ts:95-110`) leave exactly one owner.
- Pooled type, two guests at once: random pick (`bookings/route.ts:417`), then fallback to other units through the same claim (`:889-903`).
- Duplex versus single rooms: both claim per-room rows (`bookings/route.ts:556`, `:632`), so the unique constraint referees them.
- Extension versus a new booking on the same night: both go through `claimDates` or `reclaim` (`crm-ops.ts:258`).
- Blocks overwriting a booking: refused (`crm-ops.ts:542-544`), insert-only (`:562-565`); the old per-night endpoint now uses the same rule (`availability/update/route.ts:31`).
- Holds overwritten by another claim: impossible, because the claim is insert-only. Only overdue *held* rows of pending bookings are cleared, re-checked at delete time (`hold.ts:75`, `:81`).
- Expiry job releasing a night a late payer just paid for: it only expires still-pending, overdue bookings (`expire-bookings.ts:80-86`) and deletes only `held` rows (`:92`). Payment flips the rows to booked first and re-checks after the status write (`payment-confirmed.ts:98`, `:150-157`).
- Staff records a transfer after the Lock ran out: reclaim before the money is written (`crm-ops.ts:434-440`) and again after (`:468-478`), with a "lost room" warning.
- Double tap on New booking: unique `client_request_id` (`20261105_safety_round1.sql:17`) plus the lookup at `bookings/route.ts:263-277`.
- Double tap on Record payment: unique `client_request_id` plus `crm-ops.ts:389-392`; the same transfer reference cannot be recorded twice (`:409-416`).
- Paystack webhook and the guest's redirect confirming together: `transactions` is unique per reference (`payment-confirmed.ts:67-69`, `:162-166`).
- Moving rooms between groups (NewGroupSheet): availability is stored per room and is untouched (`crm/room-types/group/route.ts:53-54`). Capacity follows the physical room.
- Removing a room with guests: a plan is required for each booking (`crm/rooms/route.ts:128-129`); whole-flat rooms are refused (`:116-117`).
- The check-out day is never a night: `stayDates` stops at the night before (`hold.ts:30-41`); "today" is Lagos time on the server (`hold.ts:166-168`), not the phone.
- Overstaying guest versus a new booking tonight: blocked on every new-booking and move path (`bookings/route.ts:755`, `room-types.ts:159`, `crm-ops.ts:253-256`, `crm/rooms/route.ts:174`). This does not cover bookings made earlier (see the runbook).
- Cancel or no-show frees the nights immediately (`crm-ops.ts:278-279`); leaving early frees from tonight (`:273-277`).

---

## When a double booking happens: runbook

### 1. Detect (what exists today, and what to run)
- **Signals today.** The phone shows "Not free on <date>: another booking has that night" or "The lock ran out and another guest has booked this room". A guest at the door says someone is in the room. A caretaker sees two arrivals on one unit in Arrivals. The "PAID AFTER HOLD EXPIRED" or "ROOM LOST WHILE CONFIRMING" notes and the caretaker SMS (`notify-caretakers.ts:121-128`) appear once online payment is on.
- **Gap.** No screen shows two bookings on one room. Today and the daily log show only one of them (B1-06).
- **Check by hand (read-only SQL, owner or developer, Supabase SQL editor).** Run daily until the Conflicts card exists:

```sql
-- SQL 1: two live bookings on the same room on the same night (overstays count until tomorrow)
with today as (select (now() at time zone 'Africa/Lagos')::date d),
live as (
  select b.id, b.guest_name, b.status, coalesce(r.room_id, b.room_id) room_id, b.check_in,
         case when b.status = 'checked_in' then greatest(b.check_out, (select d from today) + 1) else b.check_out end check_out
  from bookings b left join booking_rooms r on r.booking_id = b.id
  where b.status in ('pending','confirmed','paid','checked_in')
    and not (b.status = 'pending' and b.expires_at < now())
)
select x.room_id, x.id a, x.guest_name, y.id b, y.guest_name,
       greatest(x.check_in, y.check_in) first_clash, least(x.check_out, y.check_out) until
from live x join live y on x.room_id = y.room_id and x.id < y.id
 and x.check_in < y.check_out and y.check_in < x.check_out
 and least(x.check_out, y.check_out) > (select d from today);

-- SQL 2: live bookings with a future night that is NOT held by them (room shows free while sold)
select b.id, b.guest_name, b.status, coalesce(r.room_id, b.room_id) room_id, n::date night
from bookings b left join booking_rooms r on r.booking_id = b.id
cross join lateral generate_series(b.check_in, b.check_out - 1, interval '1 day') n
where b.status in ('confirmed','paid','checked_in')
  and n::date >= (now() at time zone 'Africa/Lagos')::date
  and not exists (select 1 from availability a where a.room_id = coalesce(r.room_id, b.room_id)
                  and a.date = n::date and a.booking_id = b.id);

-- SQL 3: future nights blocked by nobody (orphans) or by dead bookings (room shows full while free)
select a.room_id, a.date, a.status, a.booking_id, b.status booking_status
from availability a left join bookings b on b.id = a.booking_id
where a.date >= (now() at time zone 'Africa/Lagos')::date and a.status in ('booked','held')
  and (a.booking_id is null or b.status in ('cancelled','expired','no_show','completed'));
```

### 2. Decide who keeps the room (house rule)
1. **The guest who is already inside never moves at night.** A checked-in guest keeps the room.
2. Otherwise, **the booking that was confirmed and paid first keeps it.** Check the booking's History (`audit_log`) and the payments list for times.
3. If both are equal, the longer stay keeps it (it is harder to re-house).
4. The guest who moves is told **before they travel**, never at the door if it can be avoided. Call, don't text.

### 3. Re-house the other guest (best first)
1. **An identical room in the same building:** Find (`/api/ops/availability`) → same group → free unit → open the booking → change the room. This keeps the money, commission and history on the same booking. It works today.
2. **An identical room in another building of the same website group** (for example "Studio in Garki" at Oyo Street instead of Ikeja Street). **Gap:** the app cannot move a booking to another listing (`crm-ops.ts:249`). Do it like this today:
   - Lock or book the new room for the guest in the other building (the person who took the original booking should create it, so the 1.5% commission stays with them; otherwise note it in the Commission desk).
   - On the new booking, record a payment equal to what was already paid, method **Other**, note "Moved from booking <id> (double booking)". Leave the reference empty, so the duplicate-reference check does not refuse it.
   - On the old booking, record a **Refund** for the same amount (negative; admin or rep only, `crm-ops.ts:385-388`) with note "Moved to booking <id>, no money returned", then **Cancel** it. Cancelling frees its nights (`crm-ops.ts:278-279`) and resets any verified commission (`:311-313`).
   - Check that **Refunds due** on Today does not list the old booking (paid minus total must be 0).
3. **Upgrade:** a better room at the same price. Move the room as in 1 or 2 and keep the total unchanged. Admins get a "price lowered" or "much lower nightly price" push. That is expected, and the note should say "upgrade: double booking".
4. **No room at all:** full refund (record a Refund on the booking, then pay it out), and help them find a nearby room.

### 4. Goodwill (keep it simple and consistent)
- Moved within the same building: apologise and give a small extra (late check-out, water or snacks).
- Moved to another building: free transport (the team pays the ride) plus one night discounted. Record the discount by lowering the total, with note "goodwill: double booking".
- Refused at the door or refunded: full refund the same day plus a credit or discount for the next stay. Write the promise in the booking notes so anyone can honour it.
- This matches the website promise "we move you or refund you" (`GroupClient.tsx:134`).

### 5. Record it so availability, commission and money stay right
- Always change the booking in the app (move, re-date, cancel). **Never** just hand over a different key, or the calendar keeps showing the wrong room as taken or free.
- Add a note starting with **"DOUBLE BOOKING:"** on both bookings (who, why, what was promised).
- Money: refunds as negative **Refund** lines; transfers between bookings as the pair described above; goodwill as a lower total, never as an unexplained cash payout.
- Afterwards, run SQL 1–3 again: all three should return nothing for those rooms.
- Find the cause (walk-in not entered, a duplicate room, an edit race) and tell the owner, so it is fixed once.

### 6. What the app should do automatically (to build)
1. **Integrity job** (add a step to the 5-minute Inngest cron, `expire-bookings.ts`): run SQL 1–3 and push admins "Double booking: R3 tonight, Ada and Bayo".
2. **Conflicts card** at the top of Today, with "Open both" and "Find an identical room" buttons.
3. **Check-in guard** (B1-06): refuse check-in when another guest is checked in to the room or tonight's row belongs to someone else, and show who.
4. **Arrival-into-occupied alert:** at check-out time plus 30 minutes, for any room whose checked-in guest is past check-out *and* another booking arrives today, push the caretaker and reps.
5. **Move to another building** that keeps the same booking (money, commission and history move with it), limited to the same website group, so a moved guest always gets an identical room.
6. **"Walk-in" quick action** on Today, so caretakers enter same-day guests in two taps (B1-01).
7. **A "double booking" incident tag** on bookings (audit action), so the owner can count incidents per month and per cause.

---

### Fix order (suggested)
1. B1-02 (before the building split goes live), B1-01 house rule plus Walk-in button, B1-06 check-in guard plus Conflicts card, and the SQL checks above.
2. B1-03, B1-04, B1-05 (small server changes, silent failures).
3. B1-08, B1-07, B1-09 (guest-facing "free versus full" accuracy, mainly once online payment returns).
4. The rest.
