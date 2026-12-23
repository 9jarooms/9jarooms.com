# 9jaRooms

Booking and operations app for 9jaRooms shortlets in Abuja: public site (search, property pages, Paystack checkout), caretaker Today screen (`/dashboard`), CRM (`/crm`), WhatsApp bot (unused since Oct 2026).

## Status (18 Dec 2026): LIVE at c03d249, online booking ON

- **Renew by transfer (live 23 Dec):** "a guest renews the same way they came in". A guest who came through WhatsApp or walked in and is already inside a website room can be renewed by staff: booking sheet → "Renew (paid by transfer)" → `POST /api/ops/renew` → `src/lib/booking/renew.ts`. The extra nights are their own booking marked `ext:<first id>` (same shape as an online extension, so the automatic check-out hands the guest over), recorded paid in full with the transfer reference, `commission_status = rejected` (no commission), and admins, reps and the building's caretaker get a phone alert. Guests who booked online still extend on `/extend`; new guests in website rooms are still link or website only. Tests: `renew.test.ts`.
**Sales page, `/lp` (18 Dec):** a long sales page, hidden (not linked, noindex), for split testing against the main site. Booking is dates first: calendar, then `/api/search` lists the room groups free for every night with the stay price, the chosen room is checked by `/api/quote` and paid through `/api/bookings`. Files: `src/app/lp/`, `public/lp/`, `src/app/api/search/`. **Online booking was switched ON on 18 Dec** and Area 3, Kaura, Wuse 2 and Area 2 - Ikeja Close were switched on (website rooms: 21).
- **Sales page speed (live 18 Dec, e2beadb):** `/lp` answers at once from the taken nights the page already holds (`LpRoom.units`), opens the pay form on tap, and `/api/search` confirms in the background (it now returns `propertyId`/`roomTypeId`, so there is no separate `/api/quote` call; Pay waits for the server's answer). `/api/search?warm=1` wakes the server. Quote reads run in parallel and `overstayRooms` is two reads. Email is required on both pay forms. Each room card opens a photo viewer (small copies through Supabase `render/image`). The empty testimonial spots were removed (c03d249).
- **Guest email + area names (live 18 Dec):** the confirmation email is built in `src/lib/booking/guest-email.ts` (room, full address, caretaker with Call and WhatsApp buttons, check-in and check-out times, standard house rules; a listing's own `house_rules` replace the standard list). Caretakers are in `site_settings.caretaker_contacts` (`byProperty`, then `byArea`, then the office line). The page after payment shows the same caretaker card. Guests see places by area (`src/lib/public-names.ts`: "Studio in Area 2 Garki"), never the building or street; staff screens keep the team's names. Listing areas are now "Area 2 Garki", "Area 3 Garki", "Wuse 2". Old room links redirect. Online payment is still off, so the email has not yet been sent to a real guest.
- **Search + map (live 14 Dec):** home page search = area + dates → `/rooms?area=&in=&out=` shows only room types free every night with the stay total (cached 60 s, rate limited); area chips; OpenStreetMap map with AREA circles (never the building) and drive times to the Central Area / Wuse 2 (`src/lib/areas.ts`); room pages pick up `?in&out` and show a "Where it is" map. C1 Patricia Etteh listing area fixed to Wuye (14 Dec).
- **Website rooms pilot (deployed 14 Dec, not switched on):** console → Website rooms (tick list, sales-group message, booking-link maker). Website sells only ticked rooms once a list is saved; non-admin staff are refused on those rooms and shown the guest's link. Online booking is still OFF. To launch: addresses for Area 3, Area 2 - Oyo Street, Area 2 - Ikeja Close, Kaura → admin ticks + saves the 20 → one test payment → switch on.
- **ST Studios split done 14 Dec:** Area 3 (ST 1A–11D, reused old listing a7235377), Area 2 - Oyo Street (ST1–ST13), R8 → Area 2 - Ikeja Close. Backup in `backups/st-split-20261214-104311.json`.
- **Terms:** /terms shows the owner's promise (move if a same-type room is free; refund only if the guest leaves). Full terms (docs/BOOKING-TERMS-DRAFT.md) wait for the team; room-page promise lines still say "move you or refund you".
- **Room groups:** "Choose your room" on the home page, plus `/rooms` and `/rooms/<group>`. There's one card per same-name, same-price group in an area, with the move-or-refund promise.
- **Staff app:**
  - + New group form;
  - Move rooms to another building;
  - Walk-in button;
  - red "Double booking" card on Today.
- **Batch 1 safety fixes** (audit 9 Dec, `docs/audit-2026-12-09/`):
  - status rules (no-show only from check-in day; staff can't cancel a checked-in guest);
  - the check-in double-booking guard;
  - transfer reference is required, and duplicates are refused;
  - refunds are admin-only;
  - a double-booking watch runs every 5 minutes and alerts admins;
  - the guest list is admin-only.
- **Data still needs the staff** (`docs/STAFF-ROOM-SETUP.md`): the Garki, Wuye A4 and Wuse 2 listings are switched off, have no address, and their area is "Abuja". Only Kaura and the Wuye studio show today.
- **Next (owner's yes needed):**
  - Batch 2: hold limits, ledger-based "paid", guest form + consent, one price quote;
  - Batch 3: policies;
  - Batch 4: housekeeping;
  - making the room move all-or-nothing needs a DB migration.
- Deploy = push to `main` with GITHUB_TOKEN from `.env.local` (see the memory note `9jarooms-repo`).

## Status (24 Oct 2026)

**Going live with website bookings.** Until now every booking came through WhatsApp and lived in caretakers' heads; the app's availability table was empty. The rule from here: **a room is never promised in chat, it is held in the app first.** Both channels (website and caretakers) claim nights in the same `availability` table, and the database settles ties.

Built on branch `booking-holds` (24 Oct 2026):
- `src/lib/booking/hold.ts`: `claimDates` is the one atomic path for claiming nights (insert-only, so a racing booking can never overwrite another's nights). `HOLD_MINUTES = 15`. `stayDates` is timezone-safe. Proven by `scripts/test-claim-race.mjs` (6 simultaneous bookings, one winner) and `hold.test.ts`.
- Caretaker **Find** tab (`FindRoomPanel`): enter dates, see free units with stay prices, *Share option* to the guest's WhatsApp (link opens the property page with dates pre-filled: `/property/<id>?in=&out=`), or *Hold a unit*.
- **Hold & send pay link** in `NewBookingSheet`: 15-minute hold (`pending`/`held`) + Paystack link sent to the guest on WhatsApp; confirms itself on payment or when a caretaker records a transfer; frees itself on expiry (existing Inngest cron). *Release hold* and *Send link again* in `BookingSheet`.
- Late payments (`payment-confirmed.ts`): a Paystack payment arriving after the hold expired re-claims the nights; if they are gone the booking is cancelled, flagged `PAID AFTER HOLD EXPIRED`, and the team is alerted to refund.
- WhatsApp alerts to the property's caretaker (`notify-caretakers.ts`): website hold started, booking paid, refund needed. Needs `WHATSAPP_ACCESS_TOKEN`/`WHATSAPP_PHONE_NUMBER_ID`; outside Meta's 24h window set `WHATSAPP_ALERT_TEMPLATE` to an approved template. Optional `TEAM_NOTIFY_PHONES`.
- **Local demo mode:** `PAYSTACK_MOCK=1` in `.env.local` (ignored in production) swaps Paystack for `/booking/mock-pay`, so the hold → pay → confirm flow runs end to end with no money. The team training videos (6 short MP4s) are built from phone screenshots by `demos/make_demo.py` from `demos/*.json`; outputs in `demos/out/` (not in git).
- Payments go to the main Paystack account; an owner sub-account is used only if set (9jaRooms manages all properties itself now).

**Before switching a property on:** a caretaker enters everyone currently in the building (unit, name, paid-until) via *New booking → Book now*, and checks out the 43 stale `occupancy_log` guests still marked in-house from September.

**Open:** Vercel env vars (Paystack, Resend, Gemini, WhatsApp) are not in the local `.env.local`; the test admin login `claude-test@9jarooms.internal` can be deleted once no longer needed.

---

This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
