# A3 — Staff accounts and data access (attacker review, 9 Dec 2026)

Branch `room-groups` (local, last commit 1bad0ee). Code review only: no live site, no Supabase, no dev server, no `.env*` read.
Roles tested in my head: anonymous visitor, signed-in customer, `caretaker`, `customer_rep` (plus "stolen staff phone").

**Bottom line:** the admin-only actions (bank account, new logins, password resets, commission, deleting a property,
website contact numbers) are properly locked on the server. I found **no Critical/High** hole. The gaps are in what any staff
login (a caretaker included) can do **quietly**: change what guests read on the public site with no record of the words, hide
every group from the website without an alert, and pull the whole guest list with ID numbers. The new New-group form can leave
half-made groups live on the website.

| ID | Severity | Title | Where |
|----|----------|-------|-------|
| A3-01 | Medium | Group name, description and photos change with no audit at all; hiding a group does not alert admins | `src/app/api/crm/room-types/route.ts:26-39` |
| A3-02 | Medium | Public listing text (property name/description/photos/amenities) logged only as field names, no words kept, no alert | `src/app/api/crm/properties/route.ts:190-191`, `src/app/api/properties/[id]/settings/route.ts:63` |
| A3-03 | Medium | Any staff login (caretaker included) can bulk-export every guest's phone, email, spend, government ID number and IP | `src/app/crm/guests/page.tsx:18-23`, `src/lib/booking/crm-ops.ts:89-94,126`, `src/app/api/ops/guests/route.ts:15-21` |
| A3-04 | Low | New group form: groups go live before photos/description/"Hidden" are applied; a failed step leaves a live "ST 1A" card at the typed price | `src/components/ops/NewGroupSheet.tsx:76-100`, `src/app/api/crm/rooms/route.ts:75-77`, `src/app/api/crm/room-types/group/route.ts:45-47` |
| A3-05 | Low | Guest contact / ID edits on a booking are not audited; cancelling a paid booking does not alert admins | `src/lib/booking/crm-ops.ts:206-210,278-281` |
| A3-06 | Low | 1–2 night "cleaning" blocks never alert admins (repeatable to hide an off-books cash stay); block dates not validated | `src/lib/booking/crm-ops.ts:514-519,573` |
| A3-07 | Low (Plausible) | Push subscription can be re-owned by another staff member who knows the endpoint, silencing an admin's alerts | `src/app/api/push/subscribe/route.ts:16-19` |
| A3-08 | Low (Plausible) | Signed-in customers keep SELECT on every table; safety rests only on RLS being on (unverifiable from repo for several tables); room types/rooms of not-yet-live buildings readable with the public key | `supabase/migrations/20261106_security_db.sql:16-18`, `supabase/schema.sql:212`, `supabase/migrations/crm-revamp.sql:78` |
| A3-09 | Low | Any staff can create a property that is live at once, with any `ownerId` (owner payout sub-account routing) | `src/app/api/crm/properties/route.ts:52,78-83,99` |
| A3-10 | Low (Plausible) | Public sign-up accepts `@9jarooms.internal` addresses (staff username squatting) | `src/app/sign-up/page.tsx:27`, `src/app/login/page.tsx:17` |
| A3-11 | Info | Public listing API and property page read `select('*')` and strip private columns by deny-list | `src/app/api/properties/route.ts:24,311-316`, `src/app/property/[id]/page.tsx:61,86` |
| A3-12 | Info (Plausible) | No `.vercelignore`: gitignored `preview.local.json` and `public/_preview/` may be uploaded by a CLI deploy (code path itself is dead in production) | `src/lib/groups.ts:52-61`, `.gitignore` |
| A3-13 | Info | Stale guard comments / helpers disagree with real powers | `src/lib/auth/require-room-access.ts:3-5`, `src/lib/auth/role-helpers.ts:17-21` |

---

## A3-01 — Group name, description and photos change with no audit; hiding a group is silent (Medium)

**Steps (caretaker or rep, from the phone app or with curl + their cookie):**
1. `PATCH /api/crm/room-types` `{ "roomTypeId": "<Studio in Garki group>", "description": "Book direct and save: WhatsApp 0803 xxx xxxx, pay to <bank> <acct>" }`
2. Or `{ "name": "Studio - call 0803xxxxxxx" }` (80 chars, becomes the card title and the page `<title>`/meta description on `/rooms/<slug>`).
3. Or `{ "images": [<own-storage image showing "Pay to account X">] }` (any staff can upload to `property-media`).
4. Or loop over every group with `{ "isActive": false }`: the website's `/rooms` shows "No rooms are on the website right now".

```ts
// src/app/api/crm/room-types/route.ts:26-39
if (body.name !== undefined) update.name = body.name;
if (body.description !== undefined) update.description = body.description;
if (body.pricePerNight !== undefined) update.price_per_night = body.pricePerNight;
if (body.images !== undefined) update.images = body.images;
if (body.isActive !== undefined) update.is_active = body.isActive;
...
if (before && body.pricePerNight !== undefined) await logPrice(...);          // price: audit + push  (good)
if (before && body.isActive !== undefined && before.is_active !== body.isActive) {
    await audit(supabase, auth.user!.id, null, 'listing_changed', { what: before.name, live: body.isActive });  // audit only, NO push
}
// name / description / images: no audit at all
```

The description is now public (`src/lib/groups.ts:111` → `GroupClient` summary and `generateMetadata` description in
`src/app/rooms/[slug]/page.tsx:17`). The same property-level change (`/api/crm/properties` PATCH `isActive`) does push
"Property taken off the website", so the group-level switch is the quiet way to do it.

Card poisoning: groups merge by area + name + price (`src/lib/groups.ts:98-114`), so a staff member editing a group in one
building also changes the photos/summary of a card that sells the other buildings' rooms (summary = first member with a description).

**Impact:** a rogue or bribed staff member (or anyone holding a lost staff phone) can put their own phone number or bank account
in front of every website guest and take bookings off the platform, or take the whole website offline, and nothing records
what the words were or who changed them. Admins get no phone alert.

**Fix:**
- In `room-types` PATCH, when `name`, `description` or `images` change: `audit(..., 'group_text_changed', { what: before.name, from, to })` with the old and new text (and image count/first URL), and `pushToAdmins` for name/description changes (same pattern as `guest_text_changed` in the settings route).
- Push on `isActive` changes too: `pushToAdmins(supabase, body.isActive ? 'Group put on the website' : 'Group taken off the website', before.name, auth.user!.id)`.
- Reject phone numbers / 10-digit account numbers in public text server-side, e.g. `description: z.string().max(500).refine(s => !/(\+?234|0)[789][01]\d{8}|\b\d{10}\b/.test(s.replace(/\s|-/g,'')), 'No phone or account numbers in listing text')`, same for `name`.
- Consider limiting website visibility switches to `admin` + `customer_rep` (caretakers: photos only).

## A3-02 — Property listing text: field names logged, words not kept, no alert (Medium)

**Steps:** any staff → `PATCH /api/crm/properties` `{ "propertyId": "...", "description": "...call 0803..." }` (3000 chars, public on
`/property/<id>`), or the property's caretaker → `PATCH /api/properties/<id>/settings` `{ "description": ..., "amenities": [...], "name": ... }`.

```ts
// src/app/api/crm/properties/route.ts:190-191
const edited = [body.name !== undefined && 'the name', body.description !== undefined && 'the description', ...].filter(Boolean);
if (edited.length) await audit(supabase, auth.user!.id, null, 'listing_text_changed', { what: before.name, fields: edited.join(', ') });
```
```ts
// src/app/api/properties/[id]/settings/route.ts:63
if (Object.keys(updates).length) await audit(..., 'listing_text_changed', { what: before?.name, fields: Object.keys(updates).join(', ')... });
```
`thumbnail`, `area`, `city`, `maxGuests` changes in the console route are not even in the field list. Only address, check-in
instructions and house rules keep before/after and alert.

**Impact:** same contact-diversion fraud as A3-01 on the property pages; afterwards you can see that "the description" changed
but not what it said, so you cannot prove or undo it.

**Fix:** store `{ field, from, to }` for name/description/amenities/thumbnail/images (as `guest_text_changed` already does) and
push admins for name/description; add the same phone/account-number guard.

## A3-03 — Any staff login can bulk-export the guest database with ID numbers (Medium)

**Steps (caretaker login, or a lost caretaker phone):**
1. Open `/crm/guests` (middleware lets caretakers into `/crm`): one page lists every guest ever, with phone, email, stays and spend.
2. `GET /api/crm/bookings?limit=500` (and page with `from`/`to`): name, phone, email of 500 bookings per call.
3. For each id, `GET /api/crm/bookings/<id>`: `select('*')` returns `guest_id_type`, `guest_id_number`, `client_ip`, Paystack link, notes, full audit history.
4. `GET /api/ops/guests?q=08` (any 2 characters) → phones/emails by fuzzy search.

```ts
// src/app/crm/guests/page.tsx:18-23  (server component, service role, no role check beyond layout)
const { data: bookings } = await supabase.from('bookings')
    .select('guest_name, guest_phone, guest_email, nights, total_amount, status, check_in')
    .not('status', 'in', '("cancelled","expired","pending")')
```
```ts
// src/lib/booking/crm-ops.ts:89 and :126
const limit = Math.min(Number(p.limit || 100), 500);
.select('*, room:rooms(id, name, unit_code, room_type_id), property:properties(id, name)')
```
The UI hides the audit history from caretakers (`src/components/ops/BookingSheet.tsx:350`) but the API sends it anyway.

**Impact:** government ID numbers, phone numbers and emails of every guest can be copied in minutes by the lowest-level login,
with no trace (reads are not logged). Under Nigeria's NDPA that is a reportable breach if a phone is lost or a caretaker leaves with it.

**Fix:**
- Return `guest_id_number`, `client_ip`, `guest_email` only to `admin`/`customer_rep` (strip them in `getBookingDetail` and `listBookings` when `role === 'caretaker'`; caretakers need name + phone + room only).
- Gate `/crm/guests` to admin + rep (check role in the page or move the path under a rep-only guard).
- Cap list size for caretakers (e.g. 50) and log bulk reads (`audit(..., 'guest_list_viewed', { count })` when `limit > 100`).
- Mask ID numbers on screen (last 4) and only reveal on tap with an audit row.

## A3-04 — New group form leaves live half-made groups (Low)

`NewGroupSheet` orchestrates 3–4 separate calls. The group is created **live** in the first call; the "Hidden from the website"
switch, photos, description and the final name are only applied in the last call.

```ts
// src/components/ops/NewGroupSheet.tsx:85 then :97-100
await post('/api/crm/rooms', 'POST', { propertyId: prop.id, codes: [rest[0]], pricePerNight: p });   // creates group named "ST 1A", is_active: true
...
await post('/api/crm/room-types', 'PATCH', { roomTypeId: typeId, name: name.trim(), pricePerNight: p, isActive: visible, images, description });
```
```ts
// src/app/api/crm/rooms/route.ts:75-77
const { data: t, error } = await supabase.from('room_types').insert({
    property_id: propertyId, name: code, price_per_night: price, ... images: [], is_active: true,
```
`room-types/group/route.ts:45-47` also inserts with `is_active: true`.

**Steps:** pick a live building, type a new room number, choose "Hidden", and have the final PATCH fail (network drop, or an
image URL that fails `ownImage`). Result: a public card "ST 1A in Garki" at the typed price with the building's photos, bookable
online, although the staff member chose Hidden. Between the first and last call (seconds) this happens on every successful run too.
The "Price change: tick to confirm" check (`NewGroupSheet.tsx:72`) is client-only; the server reprices moved rooms without it
(it is logged quietly + one push, so not a hole by itself).

**Fix:** one server route `POST /api/crm/room-types/new-group` that does everything in order with `is_active: false` until the
end (or a Postgres function in one transaction); or at minimum pass `isActive: false` on creation in both routes when called
from this form and flip it in the final PATCH only if `visible`.

## A3-05 — Guest contact edits not audited; cancelling a paid booking is not pushed (Low)

```ts
// src/lib/booking/crm-ops.ts:206-210  (no audit row for any of these)
if (body.guestName !== undefined) update.guest_name = body.guestName;
if (body.guestPhone !== undefined) update.guest_phone = body.guestPhone || null;
if (body.guestEmail !== undefined) update.guest_email = body.guestEmail || null;
...
if (body.guestIdNumber !== undefined) update.guest_id_number = body.guestIdNumber || null;
```
```ts
// :278-281  cancel / no-show: availability freed, audit only, no pushToAdmins
if (body.status === 'cancelled' || body.status === 'no_show') {
    await supabase.from('availability').delete().eq('booking_id', id);
    await audit(supabase, actorId, id, body.status, { from: booking.status });
```
**Impact:** a rep can swap a guest's phone/email for their own before sending the payment link or receipts, with no trace of the old
value; any staff can cancel a paid online booking (room goes back on sale) and admins only find out from the refunds list.

**Fix:** audit `{ field, from, to }` for guest name/phone/email/ID; `pushToAdmins('Paid booking cancelled', ...)` when the booking had money in (`ledgerSum > 0` or `status === 'paid'`).

## A3-06 — Short cleaning blocks never alert; block dates not validated (Low)

```ts
// src/lib/booking/crm-ops.ts:573
if (status !== 'available' && (status === 'maintenance' || dates.length >= 3)) { await pushToAdmins(...) }
// :514-519
from: z.string(), to: z.string(), // exclusive
```
**Steps:** caretaker blocks room 6A "cleaning" for 2 nights, lets a cash guest in, repeats. Audit rows exist, alerts don't.
`from`/`to` accept any string, and there is no maximum range.

**Fix:** alert on any block that covers tonight/tomorrow while the room is unsold, or count blocks per room per week (≥ 2 nights
in 7 days → push); validate `from`/`to` with `/^\d{4}-\d{2}-\d{2}$/` and cap at e.g. 60 nights for non-admins.

## A3-07 — Push subscription re-owning (Low, Plausible)

```ts
// src/app/api/push/subscribe/route.ts:16-19
await auth.adminClient!.from('push_subscriptions').upsert({
    user_id: auth.user!.id, endpoint, p256dh: keys.p256dh, auth: keys.auth, ...
}, { onConflict: 'endpoint' });
```
**Steps:** a staff member who learns an admin device's endpoint URL (e.g. from that phone's browser devtools while borrowing it)
posts it with their own keys. The row's `user_id` becomes theirs, so `pushToAdmins` no longer targets that phone, and the keys no
longer decrypt on it. Every "the owner is told" safeguard in this app depends on these pushes.
**Fix:** on conflict, update only when `user_id` matches; otherwise reject (`select` first, or a unique index on `(endpoint)` plus `insert` and a 409). Also show "alerts on N devices" per admin in Settings so a silent drop is noticed.

## A3-08 — Signed-in customers keep SELECT on all tables; non-live rooms readable publicly (Low, Plausible)

```sql
-- supabase/migrations/20261106_security_db.sql:15-18
revoke insert, update, delete, truncate, references, trigger on all tables in schema public from anon, authenticated;
revoke select on audit_log, booking_payments, booking_rooms, bookings, caretakers, ... crm_bookings, crm_properties, ... from anon;
```
`authenticated` (any customer who signs up) keeps SELECT on `bookings`, `booking_payments`, `booking_rooms`, `crm_bookings`,
`crm_properties`, `property_events`, `transactions`, `owners`, `user_roles`… Most have RLS on in the repo SQL, but I could not find
`enable row level security` for `booking_rooms`, `crm_bookings`, `crm_properties`, `crm_booking_sources` or `property_events` (created
outside the repo). If any of them has RLS off, a customer reads it with the public key and their own token.
Also: `public_read_active_rooms` (`supabase/schema.sql:212`) and `"Public can read active room types"` (`crm-revamp.sql:78`) check only
the row's own `is_active`, so `GET /rest/v1/room_types?select=*` with the anon key lists names, prices, descriptions and photos of
buildings that are not on the website yet (the new `/rooms` pages correctly hide them; raw REST does not).

**Fix (SQL, run after checking):**
```sql
select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 2, 1;
revoke select on audit_log, booking_payments, booking_rooms, bookings, caretakers, commission_payouts, conversations,
  crm_booking_sources, crm_bookings, crm_properties, messages, owners, property_events, push_subscriptions,
  telegram_connect_tokens, transactions from authenticated;   -- the app reads these with the service role
```
and add `and property_id in (select id from properties where is_active and not coalesce(is_deleted,false))` to the public room/room-type policies.

## A3-09 — Any staff can create a live property owned by any owner (Low)

```ts
// src/app/api/crm/properties/route.ts:52 / 78-83 / 99
ownerId: z.string().uuid().optional().nullable(),
let ownerId = body.ownerId; ...
is_active: true,
```
**Impact:** a caretaker can publish a new listing (any address, any price) instantly; with a colluding owner who still has a
`paystack_subaccount_code`, website payments for that listing split to that owner (`bookings/route.ts:805`). Admins get a
"New property added" push, which limits this.
**Fix:** accept `ownerId` only from admins; create properties with `is_active: false` and let an admin (or rep) switch them on.

## A3-10 — Sign-up accepts staff-domain emails (Low, Plausible)

Staff log in as `{username}@9jarooms.internal`. Nothing stops `supabase.auth.signUp({ email: 'newrep@9jarooms.internal' })` from the
public page or the REST API. The confirmation email cannot be delivered, but the auth user exists, so the admin's later
"create login newrep" fails with "already taken". If email confirmation is ever switched off, the squatter also has a session on an
identity that `usernameOf()` (`src/lib/staff-names.ts:7-11`) displays as staff. No role is granted, so no escalation.
**Fix:** a Supabase "before user created" auth hook (or a check in a server sign-up route) that rejects `@9jarooms.internal`.

## A3-11 — Deny-list stripping on public reads (Info)

`/api/properties` (public) and `/property/[id]` read `properties.*` with the service role and delete `address`,
`check_in_instructions`, `owner`, `owner_id`, `caretaker_id` before responding. Today that covers every private column, but the next
private column added (WiFi password, gate code, owner phone) leaks automatically.
**Fix:** select an allow-list (the same list the anon role is granted in `20261105_safety_round3.sql`). The new `src/lib/groups.ts`
already does this correctly.

## A3-12 — Dev preview files and deploys (Info, Plausible)

`loadPreview()` returns `null` when `NODE_ENV === 'production'` (`src/lib/groups.ts:53`); `next build` hard-codes that, so the preview
overrides cannot switch on in production or on Vercel previews. Blocked. Residual: there is no `.vercelignore`; if the site is ever
deployed with the Vercel CLI from this folder, check whether gitignored `preview.local.json` and `public/_preview/garki-studio/*` are
uploaded (files in `public/` would be served at `/_preview/...`). **Fix:** add `.vercelignore` with `preview.local.json` and `public/_preview/`.

## A3-13 — Stale guards (Info)

`require-room-access.ts:3-5` says caretakers have no blocking powers, but `/api/crm/blocks` and `/api/ops/blocks` let caretakers
block (only the old `/api/availability/update` uses the stricter guard). `role-helpers.ts:17-21` uses `.single()` on `user_roles`, which
fails for anyone with two roles (currently unused). Not exploitable; worth deleting so the next reviewer is not misled.

---

## Attacks that are properly blocked

| Attack | Blocked by |
|--------|-----------|
| Anonymous / customer calls any `/api/crm/*`, `/api/ops/*`, `/api/push/*` route | `requireCrm` / `requireOps` on every route (checked all 34 files): `src/lib/auth/require-crm.ts:8-24`, `require-ops.ts:20-38` |
| Customer opens `/crm`, `/dashboard`, `/admin`, `/owner` | `src/lib/supabase/middleware.ts:49-86` + `src/app/crm/layout.tsx:17-25`, admin/owner layouts |
| Rep/caretaker changes the transfer bank account | `src/app/api/crm/bank/route.ts:24` (`auth.role !== 'admin'` → 403); change also audited + pushed (lines 30-31) |
| Rep/caretaker creates a login (incl. an admin) | `src/app/api/crm/staff/route.ts:51`; owner logins `src/app/api/admin/users/route.ts:9` (`requireAdmin`) |
| Rep resets someone's password | `src/app/api/crm/staff/route.ts:83` |
| Rep removes a staff member / the admin | `src/app/api/crm/staff/route.ts:108`; admin cannot remove self (110) |
| Rep changes commission, reassigns bookings, marks payouts | `src/app/api/crm/commission/route.ts:15`; own commission blocked (58, 105) |
| Rep deletes a property | `src/app/api/crm/properties/route.ts:227` |
| Rep changes website phone/WhatsApp numbers | `src/app/api/crm/site-settings/route.ts:22`; fixed key list (12-16) |
| Rep changes check-in instructions (sent to every guest) | `src/lib/auth/require-property-access.ts:21-38` (admin or the property's caretaker only); words kept + push (`settings/route.ts:66-71`) |
| Silent nightly price change | room-types `logPrice` (`room-types/route.ts:36`), unit price (`rooms/[id]/route.ts:46-49`), property prices (`properties/route.ts:183-189`), group moves (`group/route.ts:59-62`), new rooms (`rooms/route.ts:91`); property-settings price admin-only (`settings/route.ts:50`) |
| Booking marked Paid / put back on hold / maintenance-to-booking by non-admin | `src/lib/booking/crm-ops.ts:201,203,217` |
| Caretaker refunds or deletes a payment | `crm-ops.ts:385`; `crm/bookings/[id]/payments/route.ts:22`; `ops/.../payments/route.ts:36` |
| Move a booking or group rooms into another property | `crm-ops.ts:248-249`; `ops/bookings/[id]/route.ts:44-52`; `room-types/group/route.ts:30,39`; `rooms/route.ts:60,172` |
| Remove rooms that still have guests | `rooms/route.ts:111-146` (every open booking needs a move/close plan; whole-flat check 114-117) |
| Overwrite or delete another group's photos in storage | only an INSERT policy exists for `property-media` (`20261106_security_round2.sql:7-8`); no UPDATE/DELETE policy, so upsert/overwrite is refused; MIME list excludes SVG/HTML (line 9) |
| Customer uploads to storage | same policy requires a staff role |
| Point listing photos at an outside tracker | `src/lib/own-image.ts:7-9` (https + own Supabase host only) |
| Stored XSS via group name / description / unit codes | React escapes all text; only two `dangerouslySetInnerHTML` sinks, both through `safeJsonLd` (`src/lib/safe-json.ts:3`); guest emails escape everything (`payment-confirmed.ts:23-25`, 223-290); phone links strip non-digits (`ops/shared.tsx:110-112`) |
| New public `/rooms` pages leaking private data | `src/lib/groups.ts:82` selects no address, check-in instructions, owner/caretaker, guest or booking fields; availability reduced to "full nights" per group (145-166) |
| `preview.local.json` activating in production | `src/lib/groups.ts:53` |
| Bank details readable by the public | `public_read_settings` limits rows to 3 keys (`20261106_security_db.sql:27-28`) |
| Public reads of booking ids / guest data through availability | column grants (`20261105_safety_round2.sql:12-13`, `safety_round3.sql:13-14`); `/api/availability` and property page drop booking ids |
| Privilege escalation via `/api/auth/role` or `/api/user/profile` | role read with service role from `user_roles` only; profile PATCH writes only the caller's own row / `user_metadata`, and names on staff screens come from `app_metadata` (`staff-names.ts:14-19`) |
| Removed staff keeps using a session | role rows deleted, login banned, `revoke_user_sessions` (`crm/staff/route.ts:116-130`); every API re-checks `user_roles` per request |
| CSRF on state-changing routes | Supabase auth cookies are `SameSite=Lax` (`@supabase/ssr` default) so cross-site POST/PATCH/DELETE carry no session; no state-changing GET routes; CSP `form-action 'self'` (`next.config.ts:11`). Residual only from a same-site subdomain. |
| Middleware bypass (`x-middleware-subrequest`) | Next 16.4.5; and API routes do their own checks anyway |
| Push to an attacker's server | `push/subscribe/route.ts:7-8` endpoint allow-list |

## Notes for the owner

- Most "the owner is told" protections are phone pushes. They only work if every admin has allowed notifications on at least one
  phone and VAPID keys are set; `pushToAdmins` silently does nothing otherwise (`src/lib/push.ts:84`). Worth a weekly glance at the
  Activity page for `listing_changed`, `room_blocked`, `cancelled`.
- Staff logins have no second factor. A caretaker's phone is a full console (prices, website switches, guest list). Consider a short
  session lifetime for caretakers or a PIN on the phone app.
