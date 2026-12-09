# B3: Payments and confirmations (honest-mistake reliability review)

Branch `room-groups` (local, not deployed), read on 9 Dec 2026. Code review and reasoning only. Nothing was run against the live site, Supabase, Paystack or Resend, and no repo file was edited. Line numbers refer to this branch.

"Plausible" means the reasoning holds, but it depends on live settings or timing that could not be checked offline.

## Findings

| ID | Severity | Title | Where |
|---|---|---|---|
| B3-01 | **High** (Plausible, traced) | Webhook and verify race: no confirmation emails, push or WhatsApp at all, plus a false "PAID ONLINE AGAIN: refund" note on a good booking | `src/lib/booking/payment-confirmed.ts:67-72, 131, 136-137, 162-170` |
| B3-02 | **High** | "Paid but room gone" (refund needed) alert goes only to caretaker WhatsApp, which is usually not delivered. No push and no email. The guest is promised a WhatsApp call "today" | `src/app/api/bookings/verify/route.ts:84-88`, `src/app/api/webhooks/paystack/route.ts:45-47`, `src/lib/booking/notify-caretakers.ts:53-57,121-129`, `src/app/booking/confirm/page.tsx:183-188` |
| B3-03 | **High** | The address reaches the guest only by email or in the one browser tab. An email typo or a closed tab leaves a paid guest without the address. Nobody can see that the email failed, and nothing can resend it | `payment-confirmed.ts:259-303`, `verify/route.ts:97`, `confirm/page.tsx:31-35,131` |
| B3-04 | **High** | There is no website payment UI. `handleBooking` is dead code, there are no guest form fields, and the group page promises "Book online and get your confirmation straight away" | `src/app/property/[id]/PropertyDetailClient.tsx:307-348, 853-885`, `src/app/rooms/[slug]/GroupClient.tsx:172,185-188` |
| B3-05 | **High** (Plausible) | The WhatsApp buttons on the property page (today's only booking path) build `wa.me/0906…`, which is invalid, whenever the contact number is the default or was saved with a leading 0 | `PropertyDetailClient.tsx:352,401,449,907`, `src/app/property/[id]/page.tsx:262-263` |
| B3-06 | Medium | The price shown can differ from the price charged: date price overrides are ignored on both pages, discounts are ignored on the group page, and the API never returns the total to compare | `GroupClient.tsx:53`, `PropertyDetailClient.tsx:168-186`, `src/lib/booking/room-types.ts:166-185`, `src/app/api/bookings/route.ts:780-795, 981-989` |
| B3-07 | Medium | Group to property handoff holes: preset dates are not re-checked for this building, changed dates only see one building, and minimum stay, overstays and per-building times are ignored. Dead ends end in a 409 with no way back to the other buildings | `PropertyDetailClient.tsx:107-123`, `GroupClient.tsx:47-58,174`, `src/lib/groups.ts:147-166` |
| B3-08 | Medium | Late payment where the unit is taken: the guest is refunded even when another building in the same group has a free identical room | `payment-confirmed.ts:99-116` |
| B3-09 | Medium (Plausible) | If the webhook is missed and the tab is closed, the only backstop is the Inngest cron. There is no Vercel cron, and Inngest production status is unverified | `src/lib/inngest/functions/expire-bookings.ts:31-54`, `vercel.json` |
| B3-10 | Medium | The confirm page gives up after 20 s and shows "Payment Failed" while a Paystack transfer or USSD payment is still processing. It has no retry link and no contact | `confirm/page.tsx:55,72-77,189-201` |
| B3-11 | Medium | The confirm page says "We've sent a confirmation email" whether or not it was sent. The address has no area or map, and the arrival fallback has no phone number | `confirm/page.tsx:131,136,150` |
| B3-12 | Medium | The confirmation has no policies (cancellation, the 1-hour move-or-refund promise, check-out time). Policies are stored nowhere, `/terms` is a 404, the schema's check-out default is 11 AM and not 12 PM, and nothing stops a listing going live without an address | `payment-confirmed.ts:259-303`, `src/components/Footer.tsx:68`, `supabase/schema.sql:53-54` |
| B3-13 | Medium | No marketing consent anywhere. The privacy page says data is used only to run bookings (NDPA) | `PropertyDetailClient.tsx:97-99`, `src/app/privacy/page.tsx:29-34` |
| B3-14 | Medium | The phone is not required, validated or normalised on the server. It is stored raw, so guest lists split one person into several | `route.ts:22,840`, `src/app/crm/guests/page.tsx:31`, `src/app/api/ops/guests/route.ts:26` |
| B3-15 | Low | Verify runs its notifications in `Promise.all` with no catch. One failure gives a paying guest "Could not check this payment right now" | `verify/route.ts:91-96` |
| B3-16 | Low | The Inngest guest WhatsApp uses the unapproved template `booking_confirmed` (fails every time, null address and times). The caretaker gets two alerts. The cron path sends no event | `src/lib/inngest/functions/payment-confirmed.ts:54-85,132` |
| B3-17 | Low | Kobo amount `totalAmount * 100` is not rounded | `route.ts:667,955` |
| B3-18 | Low | The pay page shows `total_amount` but the link charges `link_amount`, and it always says "30 minutes" | `src/app/booking/pay/[id]/page.tsx:70,76,91` |
| B3-19 | Low/Info | Paystack fees are not recorded: the ledger books the gross amount, a full refund loses the fee, and the guest gets no 9jaRooms receipt | `payment-confirmed.ts:121-123` |
| B3-20 | Low (Plausible) | The verify rate limit (60 per 10 min per IP) can hit guests behind one carrier IP (Nigerian CGNAT) | `verify/route.ts:44-53` |
| B3-21 | Low | No booking source or UTM is captured: every website booking is just `website` | `route.ts:814-819` |
| B3-22 | Low | A guest abroad (behind Lagos time) can pick "today" on the calendar, and the server rejects it as "in the past" | `PropertyDetailClient.tsx:114`, `route.ts:295` |

---

## B3-01: webhook and verify race leaves no confirmation and a false refund note (High, Plausible)

**Scenario.** The guest pays. Paystack redirects the browser to `/booking/confirm`, which calls verify (A), and fires the webhook (B) within a second or two. A is part-way through `confirmPaidBooking`: it has already set `status = 'paid'` (line 145) but has not yet written the `transactions` row (line 162). Between those two lines there are about 7 database round trips: `reclaim` at line 151 does several selects, an upsert and an update. B arrives in that window.

```ts
// payment-confirmed.ts:67-72
const { data: existingTx } = await supabase.from('transactions').select('id')
    .eq('paystack_reference', input.reference).eq('paystack_event', 'charge.success').maybeSingle();
if (existingTx) return { booking, alreadyPaid: true };
...
const done = ['paid', 'checked_in', 'completed'].includes(booking.status);
// :131
if (done) notes.push(`PAID ONLINE AGAIN (${input.reference}) on a booking that was already paid / checked in: refund ₦... unless agreed otherwise.`);
// :162-170
const { error: txErr } = await supabase.from('transactions').insert({...});
if (txErr && /duplicate|unique/i.test(txErr.message)) return { booking, alreadyPaid: true };
...
return { booking, alreadyPaid: done };
```

What B does: there is no tx row yet, so `done = true`. Its ledger insert is a silent duplicate. It writes the "PAID ONLINE AGAIN … refund" note onto the booking. Then:
- If B inserts the tx row first, B returns `alreadyPaid: done = true`, so it sends nothing. A then hits the duplicate, returns `alreadyPaid: true`, and sends nothing either. Result: **no guest email, no team email, no push and no caretaker WhatsApp**, while the guest's screen says "Booking Confirmed".
- If A inserts first, the messages go out, but the false refund note stays on the booking.

Verify itself does not trigger this, because it returns early on a paid status (`verify/route.ts:68`). The trigger is the webhook, or the cron, overlapping with an in-flight verify.

**Impact.** A paid guest gets no address and staff are not told. Separately, staff may refund a legitimate payment because of the note.

**Fix (small).** In `confirmPaidBooking`, before the `done` branch: if `done` and a `booking_payments` row with this `paystack_reference` already exists, return `{ booking, alreadyPaid: true }` with no note and no tx insert. A then inserts the tx row and sends the messages. Better still, claim the reference first: insert the `transactions` row as `status:'processing'` at the start, so whoever wins the unique insert does all the work.

## B3-02: the refund-needed alert probably reaches nobody (High)

**Scenario.** The guest pays after the 30-minute hold (plus one 15-minute extension), and both the unit and every same-type unit are gone. `confirmPaidBooking` cancels the booking and returns `refundNeeded`.

```ts
// verify/route.ts:84-87 (same in webhook:45-47)
if (refundNeeded) {
    console.error(`[Verify] ${reference} paid after the hold expired ...`);
    await notifyCaretakersRefundNeeded(supabase, confirmed.id);
```
```ts
// notify-caretakers.ts:53-57
if (!process.env.WHATSAPP_ACCESS_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID) return { sent: 0, reason: 'WhatsApp not configured' };
// :61-66 free-form text unless WHATSAPP_ALERT_TEMPLATE is set; Meta drops free-form text outside the 24h window
```

There is no `pushToAdmins` and no team email on this path. The booking simply becomes `cancelled`, with a note.

Meanwhile the guest is told (`confirm/page.tsx:186`): "Our team has been alerted and will contact you on WhatsApp today … You do not need to do anything." The server never required a phone (`route.ts:22`), so there may be no number to call.

**Impact.** Money is taken and nobody acts on it. The guest waits for a call that never comes.

**Fix.** On `refundNeeded`, add `pushToAdmins(…'Refund needed'…)` and a team email ("PAID, NO ROOM") alongside the WhatsApp alert. Add a CRM "Needs refund" list filtered on that note or a new flag. Change the guest text to give a WhatsApp link with the reference (see B3-03).

## B3-03: the address reaches the guest by email or the one tab only (High)

The scenarios:
- The guest types `amaka@gmial.com`, which passes `z.string().email()` (`route.ts:21`).
- The guest closes the tab before the redirect.
- The guest pays on a friend's phone.

The address is sent only by:
1. **Resend email** (`payment-confirmed.ts:259-303`). It is skipped silently when the email is missing, and a bounce is never noticed. The outcome is only logged:
   ```ts
   // verify/route.ts:97
   console.log(`[Verify] ${reference} confirmed · team email: ... · guest email: ${guest.sent ? 'sent' : guest.reason}`);
   ```
2. **The confirm page.** Its reference lives only in `sessionStorage` (`confirm/page.tsx:31-35`), so it is gone once the tab is closed.

WhatsApp to the guest is not working (B3-16), there is no SMS, and the CRM has no "Resend confirmation" action. The team email does carry the guest's phone and a "WhatsApp the guest" button (`payment-confirmed.ts:246`), but nothing prompts staff to send the address.

**Impact.** A paid guest arrives in Abuja without the address. With roughly 16% of guests giving a phone and almost none an email, this will be common once website payment is on.

**Fixes (smallest first):**
1. On the confirm page, add "Get your address on WhatsApp": a `wa.me/<business number>` link prefilled with "Hi, I just paid, ref 9JR-…, <name>, <dates>". The guest's own message also opens Meta's 24h window, so the reply needs no template.
2. Save `confirmation_email_status` on the booking (sent / failed / no email) and show a red badge in the CRM: "Guest has not received the address".
3. Add a staff "Resend confirmation" button (edit the email, then call `notifyGuestBookingConfirmed`).
4. Before Pay, show "We will send your address to **x@y.com** and WhatsApp **0803…**. Correct?" and catch common domain typos (gmial, yahooo, gmail.co).

## B3-04: website payment is not built in the UI (High)

```tsx
// PropertyDetailClient.tsx:307-311 — never called anywhere in the file
const handleBooking = async () => {
    ...
    if ((!bookingRoomId && !selectedDuplex) || !checkIn || !checkOut || !guestName || !guestEmail || !guestPhone) {
```
```tsx
// :853-861 the only CTA
<button onClick={handleWhatsAppEnquiry} ...>Enquire on WhatsApp</button>
// :877-883
<p ...>Direct payment <span>coming soon</span></p>
```

There are no inputs for name, phone or email. `guestName`, `guestEmail` and `guestPhone` are only filled from a signed-in session (lines 126-145). `showBookingForm`, `bookingSuccess` and `copied` are unused.

The group page promises "Book online and get your confirmation straight away." (`GroupClient.tsx:172`, and the metadata in `rooms/[slug]/page.tsx:17`), then sends the guest to this WhatsApp-only page.

**Impact.** Today the copy promises something the site cannot do. Switching payment on means building the form (see the checklist below).

## B3-05: WhatsApp links may be invalid (High, Plausible)

```tsx
// page.tsx:263
contactWhatsapp={settings.contact_whatsapp || '09067779344'}
// PropertyDetailClient.tsx:401
const waNumber = contactWhatsapp?.replace(/\D/g, '') || '';           // "09067779344", no 0 -> 234
// :352 the enquiry button: the '234…' fallback never applies because a value is always passed
const whatsappNumber = (contactWhatsapp || '2349067779344').replace(/\D/g, '');
```

The admin form accepts `0906…` (`api/crm/site-settings/route.ts:10`). `wa.me/09067779344` opens WhatsApp's "invalid number" page. `GroupClient.tsx:20` already does `.replace(/^0/, '234')`, but the property page does not.

**Impact.** If the live setting is unset or starts with 0, every WhatsApp button on every property page is broken, and that is the only booking channel today.

**Fix.** Use the group page's `waLink` helper (0 → 234) in all four places, and store the setting normalised as `234…`.

## B3-06: price shown can differ from price charged (Medium)

The three places compute the price differently:
- **Group page:** `const total = nights * group.price;` (`GroupClient.tsx:53`). Base type price only: no overrides, and no discount rules for the building it picks.
- **Property page:** `pricePerNight = selectedRoom?.price_per_night || property.price_per_night` × nights, minus `discount_rules` (`PropertyDetailClient.tsx:168-186`). No overrides.
- **Server:** `priceRoomTypeStay` (per-date `price_overrides`, `room-types.ts:166-185`), then the property's `discount_rules` (`route.ts:785-795`).

The API response for website bookings carries no `total` (`route.ts:981-989`), so the client cannot spot a mismatch before redirecting.

**Examples:**
- A Christmas override of ₦45k on a ₦35k Studio: both pages show ₦105k for 3 nights, Paystack asks ₦135k.
- One Garki building has a 10%-off-7-nights rule: the group page shows ₦245k, the property page and Paystack ₦220.5k. The other way round, a rule removed from one building makes the totals rise.

Overrides currently have no editing UI (only read in `api/ops/availability/route.ts:59`), so the first case is less likely today.

**Fix.** Return `total` from POST /api/bookings. In `handleBooking`, if it differs from the displayed total, show "The price for these dates is ₦X" and ask again. Better: one small `GET /api/quote` used by both pages.

## B3-07: group to property handoff holes (Medium)

The address is correct in the happy path:
- `route.ts:405` rejects a room type not in `propertyId`.
- The fallback in `confirmPaidBooking` stays within the same `room_type_id` (`payment-confirmed.ts:102-105`).
- Stay moves stay within the property (`crm-ops.ts:249`).

So `booking.property` is always the building the guest was sent to, and the email and confirm page carry that building's address.

The holes:
1. **Preset dates are not re-checked.** `PropertyDetailClient.tsx:107-123` sets `checkIn` and `checkOut` from `?in=&out=` without checking this building's availability. If the building filled up after the group page rendered (ISR `revalidate = 60`, `rooms/[slug]/page.tsx:8`), the dates stay selected and enquiring or paying works until the API returns 409 "This room is fully booked for the selected dates." That is a dead end: nothing offers the other building.
2. **Changing dates on the property page only sees this building.** It greys nights where this building is full, even though another building in the group is free. There is no link back to `/rooms/<group>`. These are lost bookings rather than wrong information.
3. **Minimum stay is ignored on the group page** (`GroupClient.tsx:174`, no `minimumStay`). It can pick a building with `minimum_stay = 2` for a 1-night stay, and the server then says "Minimum stay is 2 nights".
4. **`loadGroup` ignores overstays** (`groups.ts:147-166`), but the server checks them (`route.ts:755-759`, `room-types.ts:159`). The result is a 409 for tonight.
5. **Check-in and check-out times on the group page come from `members[0]`** (`GroupClient.tsx:57-58`), not from the building it picks.
6. **Guest picks a different type on the same property page.** The price changes and the dates reset (`:612-617`). This is fine, but the guest has left the group they chose.

**Fix.**
- Pass the group slug in the link (`&g=<slug>`).
- On the property page, if the preset or chosen dates are full here, show "Full in this building. See other buildings for these dates" linking to `/rooms/<slug>?in&out`.
- On a 409 from the API, show the same link.
- Give the group calendar the strictest member's minimum stay, or filter `pick` by `minimum_stay`.
- Show the picked building's check-in and check-out times.

## B3-08: refund where a sibling building could have taken the guest (Medium)

```ts
// payment-confirmed.ts:102-105
if (booking.room_type_id && roomIds.length === 1) {
    for (const u of await findFreeUnits(supabase, booking.room_type_id, dates)) {
```

The search covers the same `room_type_id` only, so the same building. With room groups, the promise "you book the type" (`GroupClient.tsx:124`) covers every building in the group.

**Impact.** The guest gets an avoidable refund and we lose a sale.

**Fix (later).** Do not auto-move across buildings, because the address changes. Instead, when `refundNeeded`, include "a free room of the same group exists at <building>" in the staff alert, so staff can offer it and resend the confirmation with the new address (needs the resend button from B3-03).

## B3-09: the missed-webhook backstop depends on Inngest (Medium, Plausible)

If Paystack's webhook URL is wrong for the environment (test vs live URLs are separate in Paystack; apex vs `www` redirect on POST) and the guest closes the tab, only the cron confirms the payment:

```ts
// expire-bookings.ts:31-41: runs only for pending bookings past expires_at
const v = await verifyPayment(b.paystack_reference);
if (st === 'success') { const r = await confirmPaidBooking(...); await announcePayment(supabase, r); ... }
```

This runs through Inngest (`api/inngest/route.ts`). `vercel.json` has no crons. Whether Inngest is synced in production is not visible from code.

**Impact.** If Inngest is not live, the guest is never confirmed and staff are never told. If it is live, there is still up to 30 minutes of silence first.

**Fix.**
- Before go-live, confirm in the Inngest dashboard that `expire-pending-bookings` has recent runs.
- Set the Paystack *Live* webhook URL to the exact host, with no redirect.
- Optional backstop: a Vercel cron every 5 minutes hitting the same check.

## B3-10: confirm page shows "Payment Failed" too early (Medium)

```ts
// confirm/page.tsx:55, 72-77
const maxPolls = 10;            // x 2 s = 20 s
...
setStatus('failed');
setErrorMsg('Payment verification is taking too long. If you were charged, please contact support.');
```

The heading says "Payment Failed" (line 195). Verify returns `pending` for any Paystack status other than success: `ongoing`, `pending`, `abandoned` and `failed` (`verify/route.ts:73-75`). A bank-transfer payer whose money is still in flight sees "Payment Failed" with only a "Return to Properties" button. They may pay again or book elsewhere, then get a "Booking Confirmed" email minutes later.

**Fix.**
- Poll for about 2 minutes with a "Still confirming…" state.
- Pass Paystack's status through and say "Not completed. Try again" only for `failed` or `abandoned`.
- Add a "Pay again" link (`/booking/pay/<id>`; verify can return the id) and a WhatsApp link with the reference.

## B3-11: the success page overpromises and under-informs (Medium)

```tsx
// confirm/page.tsx:131
We've sent a confirmation email{booking.guest_email ? <> to <strong>{booking.guest_email}</strong></> : null} ...
// :136
{booking.property?.check_in_instructions || (booking.guest_email ? 'Please contact the caretaker on arrival to get your keys.' : 'This stay has ended.')}
// :150
<p ...>{booking.property?.address}</p>
```

What goes wrong:
- The page claims the email was sent even when it failed or was skipped.
- The fallback asks the guest to contact the caretaker but gives no number.
- The address shows without area, city or a map link.
- There are no policies and no unit or room type.
- It says nothing like "save or screenshot this page".

**Fix.**
- Make the email line conditional on the real send result (verify knows `guest.sent`).
- Add the office WhatsApp and phone, area and city, and a Google Maps link (a `maps_url` on the property).
- Add a short policies block (B3-12) and a "Screenshot this page" hint.

## B3-12: policies stored and sent nowhere (Medium)

The guest email (`payment-confirmed.ts:259-303`) includes:
- the property address (`p.address`, no guard when it is empty);
- `check_in_time` and `check_out_time`;
- `check_in_instructions`;
- `house_rules` (free text per property);
- "Need help? Reply to this email." (`:293`). Whether `team@9jarooms.com` is a monitored inbox is Plausible.

Missing pieces:
- **Policies.** There is no cancellation or refund policy, no 1-hour move-or-refund promise (shown on every group card, `GroupClient.tsx:134,197`), and no ID, visitor or damage terms. These exist nowhere as data: no columns and no `site_settings` key.
- **Terms page.** `Footer.tsx:68` links `/terms`, which has no page (404).
- **Check-out time.** The schema defaults are `check_in_time '2:00 PM'` and `check_out_time '11:00 AM'` (`schema.sql:53-54`). The draft policy says 12 PM. Each property row shows whatever was saved.
- **Address guard.** A listing can be switched on with an empty `address`, and the email then shows a blank line under "Location". `docs/ROOM-GROUPS.md` relies on the team remembering to fill it in.
- **No record of the promise.** Nothing records the promise on the booking, and staff have no arrival time to judge "within 1 hour".

**Fix.**
- Add one `site_settings` key `booking_policies` (markdown: check-in 2pm, check-out 12pm, cancellation, the move-or-refund promise), editable in the CRM. Render it in the email, on the confirm page, as a `/terms` page and next to the Pay button with "By paying you agree to…".
- Refuse `is_active = true` without an address, or skip properties with no address in `loadGroups`.

## B3-13: no marketing consent (Medium)

The form plan (`PropertyDetailClient.tsx:97-99`) has name, email and phone only. No consent field exists in code or schema.

`privacy/page.tsx:29-34` says data is used "to process bookings … send booking confirmations … improve our service", with no marketing. NDPA 2023 requires a lawful basis (consent for direct marketing), a clear opt-out, and a privacy notice that names the purpose.

**Impact.** Using website or booking contacts for WhatsApp or email promotions today would go beyond what guests were told.

**Fix.**
- Add an unticked checkbox: "Send me offers and new rooms on WhatsApp/email (you can stop any time)".
- Store it on the booking or a guest row: `marketing_consent bool`, `consent_at`, `consent_text_version`, `consent_source`.
- Add a "Marketing" paragraph to the privacy page and an opt-out ("reply STOP" or a link).
- Never pre-tick it, and never make it a condition of booking.

## B3-14: phone not required or normalised, duplicate guests (Medium)

```ts
// route.ts:22
guestPhone: z.string().trim().max(20).optional().nullable().or(z.literal('')),
// route.ts:840
guest_phone: guestPhone || null,          // stored as typed
```
```ts
// crm/guests/page.tsx:31
const key = (b.guest_phone || b.guest_email || b.guest_name).toLowerCase().trim();
```

"0803 123 4567", "+2348031234567" and "08031234567" become three guests (the ops picker at `api/ops/guests/route.ts:26` uses the last 10 digits, but the CRM guest list does not). The server accepts any text as a phone, and accepts no phone at all, for website bookings.

**Fix.**
- Make phone required for website bookings.
- Normalise to E.164 on save: strip spaces and dashes; `0XXXXXXXXXX` (11 digits) or `XXXXXXXXXX` (10) becomes `+234…`; keep `+44`, `+1` etc. for diaspora guests.
- Reject anything with fewer than 10 digits.
- Key guests on the normalised phone.
- Optionally add a `guests` table (phone unique) linked from bookings, which is also where consent lives.

## B3-15: verify can show an error to a guest who has paid (Low)

```ts
// verify/route.ts:91-96 (no per-promise catch, unlike the webhook)
const [team, guest] = await Promise.all([
    notifyTeamNewBooking(supabase, confirmed),
    notifyGuestBookingConfirmed(confirmed),
    notifyCaretakersPaid(supabase, confirmed.id),
    pushBooking(supabase, confirmed.id),
]);
```

A thrown Resend or network error gives a 500, so the page shows "Verification Issue: Could not check this payment right now." The booking is already paid, and a refresh shows success.

**Fix.** Use `announcePayment()`, which never throws, or add `.catch` as the webhook does.

## B3-16: Inngest WhatsApp is wired to a template that does not exist (Low)

`inngest/functions/payment-confirmed.ts:85` sends `booking_confirmed` (en_US), which is not Meta-approved, so it fails on every paid booking (logged only). Other problems with it:
- Its parameters use `property.address` and `check_in_time` raw, so a null value gives an empty or "(null)" parameter, which Meta rejects.
- Line 132 sends `caretaker_new_booking_alert` on top of `notifyCaretakersPaid`, so the caretaker gets two alerts once both work.
- The cron path (`announcePayment`) sends no `payment/confirmed` event, so a guest confirmed by the cron would never get the WhatsApp.

**Fix.** When the template is approved: have one place send the guest WhatsApp (inside `announcePayment`), guard the null fields, and remove the duplicate caretaker send.

## B3-17: kobo not rounded (Low)

`amount: totalAmount * 100` (`route.ts:667,955`). Prices are whole naira today, but a decimal override or price (for example 35000.5, or float error like 1234.56*100) gives a non-integer, which Paystack rejects. The guest sees "Payment initialization failed".

**Fix.** `Math.round(totalAmount * 100)`, and round `totalAmount` to whole naira on save.

## B3-18: pay page wording (Low)

- The page shows `formatPrice(booking.total_amount)` on the button (`pay/[id]/page.tsx:91`), but the stored Paystack link charges `link_amount`. If staff change the total after creating the link, the button and Paystack disagree.
- The page always says "within 30 minutes" (`:76`), but staff locks are 15 minutes and can be 5 to 60.

## B3-19: fees and receipts (Low/Info)

- `booking_payments.amount` is the gross Paystack amount (`payment-confirmed.ts:121-123`). Paystack keeps its fee (check current Nigerian pricing; roughly 1.5% + ₦100, capped), so revenue and the 1.5% staff commission are counted on gross.
- A full refund under the move-or-refund promise does not return Paystack's fee.
- The guest gets Paystack's own receipt, but no 9jaRooms receipt or invoice. This is fine for most guests; corporate guests will ask.

## B3-20: verify rate limit vs carrier NAT (Low, Plausible)

`verify/route.ts:44-53` allows 60 checks per IP per 10 minutes, and the page polls 10 times per guest. Many Nigerian mobile users share one public IP, so 6 or more paying guests on one carrier IP within 10 minutes on the same server instance would see "Too many checks". Unlikely at current volume.

## B3-21: no source tracking (Low)

`booking_source` is `'website'` for every public booking (`route.ts:814-819`). There is nothing on the ad, campaign or group page (UTM, `fbclid`, referrer), and no Meta `Purchase` pixel on the confirm page (only `InitiateCheckout` on the WhatsApp tap).

**Fix.** Keep the UTM and fbclid in `sessionStorage` on landing, send them with the booking, and store them in a `source_detail jsonb` column.

## B3-22: diaspora "today" (Low)

The calendar's "today" is the device's day (`BookingCalendar.tsx:51`). The server's is Lagos (`route.ts:295`). A guest in the US late in the evening can pick a day that is already past in Lagos and gets "Check-in date is in the past".

---

## To switch website payment on (checklist)

**Must, in code**
1. Fix B3-01 (the confirmation race) and B3-02 (the refund alert goes to push and email, not only WhatsApp).
2. `PropertyDetailClient.tsx`:
   - Add the guest form: full name; phone (required, NG and international formats, normalised); email (required for now, with a typo check and a "we'll send your address to …" line).
   - Add the marketing consent checkbox (unticked) and a "By paying you agree to the booking policies" line linking `/terms`.
   - Replace the "Enquire on WhatsApp" primary button (`:853-861`) with "Pay ₦X" calling `handleBooking`, and keep WhatsApp as a secondary link.
   - Delete the "Direct payment coming soon" block (`:877-883`) and "Our team will confirm availability and send your payment link" (`:873-875`).
   - Disable the button while `isBooking`, which already exists.
3. `handleBooking`: send the consent and source fields. Handle 409 with "Full in this building, see other buildings" (B3-07), 429 with the server's message, and a price mismatch through the returned `total` (B3-06).
4. `route.ts` (website path):
   - Require and normalise the phone, store consent and source, and return `total`.
   - Use `Math.round(total*100)`.
   - Refuse a property with no address.
5. Confirm page: poll longer, add a WhatsApp link with the reference, show the email line only if the email was sent, add area, map and policies (B3-10, B3-11).
6. Fix the WhatsApp link 0 → 234 (B3-05). The confirm page's new WhatsApp button depends on it.
7. Add `/terms` (from the `booking_policies` setting) and update the privacy page for marketing (B3-12, B3-13).

**Must, outside code (owner or team)**
- Vercel production env: the live `PAYSTACK_SECRET_KEY` (signature checks use the same key, so webhooks must come from Live mode) and the real `RESEND_API_KEY` with the domain verified.
- Set `TEAM_NOTIFY_EMAILS`. VAPID keys, with staff phones that have allowed notifications.
- Paystack dashboard, **Live** settings: webhook URL `https://www.9jarooms.com/api/webhooks/paystack` (the exact host that does not redirect).
- Inngest: app synced in production, with `expire-pending-bookings` showing runs every 5 minutes (B3-09).
- Every live listing: street address, `check_in_time` "2:00 PM", `check_out_time` "12:00 PM", check-in instructions with the caretaker's phone, and house rules.
- One end-to-end test in Paystack **test** mode on a Vercel preview with test keys: pay by card; pay by transfer (slow); close the tab before the redirect; let the hold expire, then pay.

**What would break or change when it goes on**
- Website guests start locking rooms for 30 minutes. Caretakers get "being paid for on the website" WhatsApps (if configured) and must not double-sell. `claimDates` enforces this anyway, so a WhatsApp sale during a lock gets "dates taken".
- Late payers on taken rooms become refunds (B3-02 and B3-08 must be fixed first).
- Group-page links that previously ended in a WhatsApp enquiry will now end in a payment. Price drift (B3-06) becomes visible to guests at Paystack.

## Automatic confirmation: what's missing (smallest build for each)

| Owner wants | Exists today | Smallest build |
|---|---|---|
| Automatic confirmation | Email (Resend) on paid, plus the confirm page | Fix the B3-01 race; record `confirmation_email_status` on the booking; CRM "Resend confirmation" button |
| Building address | `p.address` in the email and confirm page, correct building for groups | Refuse a live listing with no address; add area, city and a Google Maps link (`maps_url` column) |
| Check-in details | `check_in_time`, `check_out_time`, `check_in_instructions` per property | Put the caretaker or office WhatsApp number in the instructions or as a property field, and show it on the confirm page |
| Policies | Only `house_rules` free text; `/terms` is a 404 | One `site_settings.booking_policies` text, rendered in the email, confirm page, `/terms` and beside Pay |
| On WhatsApp (the real channel) | Unapproved template call in Inngest that always fails | **Now:** "Get your address on WhatsApp" prefilled `wa.me` button on the confirm page (the guest opens the chat, staff or auto-reply answers free-form within 24h). **Later:** Meta-approved `booking_confirmed` utility template (name, building, address, dates and times, link), sent from `announcePayment` with null guards |
| Saved guest data | Name, email and phone as typed on each booking; CRM guest list by raw phone | Normalise the phone to E.164; key guests on it; optional `guests` table (phone unique) |
| Direct-marketing permission (NDPA) | Nothing | Unticked consent checkbox, plus `marketing_consent`, `consent_at`, `consent_text_version`, `consent_source` columns; a privacy-page paragraph; an opt-out path |
| Where the guest came from | `booking_source='website'` only | Store UTM, fbclid and the group slug in `source_detail jsonb`; Meta `Purchase` pixel on the confirm page |
| Staff told reliably | Team email (if `TEAM_NOTIFY_EMAILS` is set), push to staff, caretaker WhatsApp (free-form, usually not delivered) | Add push and email to the refund path; set `WHATSAPP_ALERT_TEMPLATE` to an approved utility template for caretakers |
