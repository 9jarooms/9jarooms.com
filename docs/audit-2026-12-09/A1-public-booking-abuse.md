# A1: Public booking abuse (malicious or cheeky website guest)

Branch `room-groups` @ 1bad0ee, 9 Dec 2026. Code review plus pure-logic tests only (no live site, no DB, no Paystack).
"Proven" = the code path allows it as written. "Plausible" = depends on live data or platform behaviour; how to confirm is given.

| ID | Sev | Title | Where |
|---|---|---|---|
| A1-01 | **High** | Free inventory lock-out: unpaid 30-min holds of up to 90 nights, 6 per connection, unverified email, no phone, each one also tells caretakers on WhatsApp not to sell the unit | `src/app/api/bookings/route.ts:72-90, 296-297, 322, 978`; `src/lib/booking/notify-caretakers.ts:96-104` |
| A1-02 | **Medium** | Unauthenticated CPU/memory blow-up via huge date ranges (`/api/availability`, also the booking route before its 90-night check) | `src/app/api/availability/route.ts:71,129`; `src/lib/booking/hold.ts:31-41`; `src/lib/booking/room-types.ts:111-120`; `route.ts:296` |
| A1-03 | Low (Plausible) | Bundle (`whole`/`two_bed`) books every active room sharing a leading unit number, including units of hidden groups | `route.ts:451-455, 516-535`; `src/lib/booking/options.ts:40-55` |
| A1-04 | Low (Plausible) | Active rooms with no group are bookable by the public at their own room price, and their ids are handed out by `/api/availability?propertyId=` (even for inactive/deleted listings) | `route.ts:746, 764-766`; `availability/route.ts:108-113` |
| A1-05 | Low | Funnel analytics can be faked: any UUID accepted (comment says "a real property id only") | `src/app/api/analytics/event/route.ts:20-21` |
| A1-06 | Low | Pay an expired checkout up to 24 h later at the old price (free 24 h price option) | `src/lib/booking/payment-confirmed.ts:86-90` |
| A1-07 | Low | Full occupancy history of every room is readable by anyone (anon key + `/api/availability`) | `20261105_safety_round2.sql:12-13`; `availability/route.ts:36-41` |
| N-1 | Note | Group page and property page can show taken nights as free (unbounded reads hit the 1,000-row cap); group page shows base price × nights but checkout charges overrides/discounts | `src/lib/groups.ts:147-151`; `property/[id]/page.tsx:97-101`; `GroupClient.tsx:51` |

---

## A1-01 (High): free inventory lock-out

**Attack (proven in code):**
1. `POST /api/bookings` with `{propertyId, roomTypeId (or roomId / mode:"whole"), guestName:"Ab", guestEmail:"<fresh>@gmail.com", checkIn: today, checkOut: today+90}`. No phone needed (schema `guestPhone` optional, line 22; only the browser form requires it).
2. The server claims all 90 nights as `held` for 30 minutes (`WEBSITE_HOLD_MINUTES`, hold.ts:22) and fires a WhatsApp to the caretaker and every `TEAM_NOTIFY_PHONES` number: "Please do not give this unit to anyone else for the next 30 minutes" (notify-caretakers.ts:99-103).
3. Repeat. Limits that apply:
   - per connection: 6 open holds, at most 2 whole flats, 20 tries / 15 min (route.ts:81);
   - per guest: 2 open, keyed on email / last-10-digit phone / user id (route.ts:83-89). A fresh email per hold and no phone makes this limit never trigger. An email containing `_` is also stripped before the `ilike`, so it never matches its own stored rows (line 84).
   - in-memory 10 / 15 min per raw `x-forwarded-for` per server instance (line 170-181).
4. Re-hold at expiry (cron and `isBlockedSlot` free them on time). Choosing "Pay with transfer/USSD" on the Paystack page can add one more 15 min (expire-bookings.ts:42-45, Plausible: needs Paystack to report `ongoing`).

**Cost:** one connection holds 6 rooms (or 2 whole flats = up to 6 rooms + 4 singles) for 90 nights per 30 min. On Nigerian mobile data a new IP is an airplane-mode toggle away. For IPv6 the key is the /64 (route.ts:60-63, tested: `2c0f:f5c0:1:2::1` and `2c0f:f5c0:1:3::1` give different keys); a home /56 gives 256 keys, a VPS /48 gives 65,536. (Plausible: confirm whether Vercel serves 9jarooms.com over IPv6.) A script and roughly 1 IP per 6–10 rooms freezes the whole website calendar.

**Impact:** rooms blocked, not money lost directly. Every room shows full online for the next 90 nights. Staff and caretaker bookings also go through `claimDates`, so they hit the same held cells. Caretakers are told by WhatsApp to turn away walk-ins and WhatsApp guests too. A competitor can stop sales on every channel at no cost. Side costs: a WhatsApp template message per hold per recipient (paid if `WHATSAPP_ALERT_TEMPLATE` is set), and a stream of abandoned Paystack transactions on the merchant account.

**Fix (in order of value):**
1. **Cap unpaid website holds per group/property, not just per connection**: e.g. website holds may never take more than half the free units of a room type (or more than 1 whole flat per property) at once. This bounds the damage whatever the attacker's IP supply.
2. **Cap held nights for an unverified checkout**: claim at most ~14 nights on hold; longer stays go via WhatsApp or claim the rest only on payment (`reclaim` at confirm time already exists).
3. Add Cloudflare Turnstile (or similar) on the booking POST, and require a phone number server-side (make `guestPhone` required for non-staff and include it in the guest key).
4. Key IPv6 on /48 (or /56) instead of /64 for the hold count.
5. Debounce `notifyCaretakersHold`: at most one message per property per N minutes, and say "a guest is paying" rather than "do not give this unit to anyone else". Or send it only when Paystack reports a charge attempt.
6. Shorten the website hold (e.g. 15 min) and lean on the existing late-payment path (payment-confirmed.ts reclaim/moved-to-identical-room) for slow payers.

## A1-02 (Medium): unauthenticated CPU/memory blow-up via date ranges

**Attack:** `GET /api/availability?propertyId=<any>&mode=roomTypes&from=1000-01-01&to=9999-12-31` (no auth, no rate limit). `stayDates` builds one string per night with no upper bound (hold.ts:31-41). Then `getRoomTypeAvailability` loops every type × every date and builds a per-date object (room-types.ts:111-120). The `.in('date', dates)` URL is ~42 MB; it fails, the error is ignored, and the loops run anyway.

Measured locally (pure logic): `stayDates` alone = 3,287,181 nights, **1.27 s CPU, 204 MB heap**. Add one room type: **2.5 s, 520 MB**; each extra type adds ~1.2 s / ~300 MB, and a type with 0 units returns all 3.3 M dates as JSON. The apartment mode (`propertyId` without `mode`) does the `stayDates` + `Set` part. The booking route computes `stayDates` (line 296) **before** rejecting >90 nights. It is throttled only by the in-memory 10/15 min limit there.

**Impact:** a handful of parallel requests can exhaust function memory (OOM / 500s for real guests) and burn Vercel active-CPU billing. The site has already been CPU-blocked on Vercel once.

**Fix:** validate `from`/`to` as strict `^\d{4}-\d{2}-\d{2}$` dates and cap the span (e.g. ≤ 400 nights) in `/api/availability` (both modes). In the booking route, check `checkOut` format and `checkOut <= checkIn + 90` by string/day arithmetic **before** calling `stayDates`, or give `stayDates` a hard `maxNights` argument that throws. Anchor the date regex at line 364 with `$`.

## A1-03 (Low, Plausible): bundles take every room sharing a leading unit number

**What the code does:** for `mode: "whole" | "two_bed"`, `rooms` = **every active room of the property** (route.ts:451-455), and `groupDuplexes` groups them by the leading digits of `unit_code` (options.ts:44-46). `whole` sells the whole group at `whole_apartment_price`; `two_bed` sells 2 and locks **all the rest** at `two_bed_price` (route.ts:527-533). Room types, including hidden ones (`room_types.is_active = false`, "only staff can book it"), are not checked on this path.

**Attack:** if a duplex-style property (numbered unit codes plus a bundle price) has a number group larger than 3 (e.g. `2A…2F`), or units of a hidden group, a guest gets or blocks more rooms than the bundle price assumes. With A1-01 this means 2 bundle holds per connection can lock many rooms.

**Confirm:** `select property_id, substring(unit_code from '^\d+') n, count(*) from rooms where is_active group by 1,2 having count(*) > 3;` for properties with `whole_apartment_price` or `two_bed_price` set. Also check for duplex units that contain rooms of an inactive room type.
**Fix:** only build duplex units from rooms whose room type is active (or exclude hidden-group units), and reject a bundle whose unit size does not match the product (whole = 3, two_bed = 3 with 1 locked).

## A1-04 (Low, Plausible): ungrouped rooms bookable at their own price

**What the code does:** a single booking with `roomId` of a unit whose `room_type_id` is null skips the group price (route.ts:746) and uses `room.price_per_night || property.price_per_night` (764-766). `GET /api/availability?propertyId=X` (admin client, no `is_active` check on the property) lists **every active room** of any property with id, name and price (availability/route.ts:108-113), so the ids are easy to find.

**Attack:** on a property sold only as groups, book a legacy ungrouped unit directly. The guest pays that unit's old price, or books a room the team never put on the website.
**Confirm:** `select id, property_id, unit_code, price_per_night from rooms where is_active and room_type_id is null;` New CRM rooms always get a group (crm/rooms/route.ts:73-83), so this only matters for legacy rows.
**Fix:** for the public, when the property has any active room type, require `room.room_type_id` to be set and active (404 otherwise). In `/api/availability` apartment mode, require the property to be active and not deleted.

## A1-05 (Low): fake funnel analytics

`POST /api/analytics/event {event_type:"whatsapp_click", property_id:<any uuid>}` is accepted. Only the UUID format is checked (event/route.ts:20), despite the comment promising "a real property id only". The limit is 60/min per IP per instance. This can inflate or skew the admin funnel (`/api/analytics/funnel`) that ad and pricing decisions read. If `property_events.property_id` has no FK (not in the repo; Plausible), random UUIDs fill the table.
**Fix:** check the id against active properties (or add the FK), and count per IP per property per day.

## A1-06 (Low, by design): the 24-hour price option

A guest opens checkout (price P), lets the hold lapse (room goes back on sale), then pays the saved Paystack link within 24 h. `confirmPaidBooking` accepts it if the room or an identical one is free. The comparison is against `link_amount`, and the refusal only kicks in after 24 h (payment-confirmed.ts:86-90). If staff raised the price or added a festive override in between, the guest still pays P. When nothing is free, it turns into a refund job for staff.
**Fix (optional):** for a lapsed hold, refuse when the current price for those dates is higher than `link_amount` (treat it as a refund), or shorten the window to a few hours.

## A1-07 (Low): occupancy scraping

`availability (id, room_id, date, status)` is granted to `anon` with `public_read_availability USING (true)` (schema.sql:216, safety_round2.sql:12-13). With the public anon key, anyone can read every room's booked/held/maintenance nights, past and future, and work out occupancy and revenue per building. No guest data is exposed.
**Fix:** expose only future nights through the server, or an RPC that returns "full" dates per listing.

## N-1 (Notes, not attacks)

- `loadGroup` reads all future availability for a group with no date limit or paging (groups.ts:147-151), and so does the property page (page.tsx:97-101). PostgREST returns at most 1,000 rows by default, so a big group with long stays can show taken nights as free. The guest then gets a 409 at checkout.
- The group page total is `nights × group.price` (GroupClient.tsx:51), but checkout charges per-date overrides and the property's discount rules (route.ts:420, 785-795). A guest can see one price and be charged another, which looks like a bait-and-switch.
- `rateLimitStore` (route.ts:155) is never pruned (slow memory growth per instance).
- Dev server = live DB. `PAYSTACK_MOCK` is off whenever `NODE_ENV=production` (paystack.ts:41; mock-pay 404s, page.tsx:13), so it is unreachable on Vercel. But a local `next dev` with `PAYSTACK_MOCK=1` on the live DB marks staff-created bookings as confirmed with ₦0 (website ones are refused by the amount check). Never expose a dev server (LAN/tunnel).

---

## Tried and properly blocked

- **Own price/total/discount/notes/source from the client**: wiped for non-staff, route.ts:251-253. Price comes from the DB (764-795) and the Paystack amount is server-side (955). Underpayment is refused for website bookings, payment-confirmed.ts:88.
- **Staff-only fields (`isManualBooking`, `hold`, `lockMinutes`, `viewing`, `requestId`)**: need a staff role, route.ts:223-247, 196, 335-337, 263.
- **Hidden group by type id**: `.eq('is_active', true)`, route.ts:402. By unit id: group must be active, 746-748.
- **Room type / room from another property**: route.ts:405, 744. Inactive room: 743. Inactive/deleted listing: 324-325.
- **Room id passed as type id / type id passed as room id**: rerouted to the type and priced by the type, route.ts:385-395, 746-751.
- **Past check-in**: route.ts:295 (Lagos date, hold.ts:166-168). **>90 nights**: 297. **>1 year ahead**: 298. **Zero/reversed nights**: 367-369. Garbage after the date fails the DB date cast (harmless, but see A1-02 fix).
- **Burst past the hold cap at the same instant**: re-check after insert, route.ts:624, 865.
- **PostgREST filter injection** in the guest key / area search: stripped, route.ts:84; properties/route.ts:14.
- **Reach mock pay in production**: paystack.ts:41 + mock-pay/page.tsx:13.
- **Forge a Paystack webhook**: HMAC-SHA512 with `timingSafeEqual`, paystack.ts:110-122.
- **Read another guest's booking**: verify needs a 64-bit random reference (paystack.ts:125-128), 60 checks/10 min, no phone in `publicView`, nothing until paid (verify/route.ts:15-32, 78-80). The pay page shows no address or phone. `/api/user/bookings` filters by the session user id. Retry shortcut (route.ts:304-319) needs the victim's email + phone + same connection + same dates, and only returns their own unpaid checkout link.
- **Address before paying**: stripped on the property page (page.tsx:86) and `/api/properties` (stripAddress), anon column grant excludes it (safety_round3.sql:6-10), group pages and JSON-LD/OG carry only the area, verify shows it only after payment.
- **RLS as a signed-in guest**: bookings/payments/etc. revoked from anon and no guest policy remains (security_db.sql:16, security_db2.sql:18). The public properties policy is `to anon` with a column grant (safety_round3.sql:5-10).
- **Stored XSS via listing text / guest name**: React escaping, `safeJsonLd` (safe-json.ts), emails use `esc()` (payment-confirmed.ts:22-24, 213-214), `tel:` links are prefixed.
- **Open redirect**: Paystack callback origin is allow-listed (route.ts:947-951). No `next=`/`redirect=` parameters exist.
- **Preview groups in production**: `loadPreview` returns null in production (groups.ts:53). Non-live listings are skipped (groups.ts:88-89).
