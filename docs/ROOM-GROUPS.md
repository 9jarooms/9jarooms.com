# Room groups: how the website sells rooms (9 Dec 2026)

Guests no longer pick "room R3 for ₦25k". They pick a **group**, for example "Studio in Garki, ₦35,000". They choose dates, and the app gives them any free room of that type.

**Rule:** only rooms at the **same price** go in one group. Grouping never changes a price.

## What the guest sees
- **Homepage, "Choose your room":** one card per group, with photo, area and price.
- **`/rooms`:** every group, by area.
- **`/rooms/<group>`:** the group page, with:
  - photos and the price;
  - "One room type, same finish";
  - "What every room has";
  - our promise ("not happy within 1 hour: we move you or refund you");
  - a calendar that only shows a night as taken when every room in the group is taken;
  - "Book now", which opens the booking with the dates and room type already filled in.

## How a group is built (no code needed)
A website group is every room type ("group" in the console) that is:
- switched on;
- in a listing that is on the website;
- in the **same area**, with the **same name** and the **same price**.

So the three Garki buildings (Ikeja Street, Oyo Street and Area 3) each get their own listing with their own address. Inside each one, the studios are a group called **Studio** at ₦35,000. The website then shows one card, "Studio in Garki". When a guest books, the app picks the building that has a free room for every night, so the confirmation carries **that building's address**.

## Team checklist (console → Rooms & prices)
1. **One listing per building.**
   - Put the address in it: Properties, then Area, and the exact street address.
   - Area must be spelled the same for every building in that area, for example `Garki`.
2. **Group the rooms.** Select rooms of the same price, tap Group, then use the same group name in every building, for example `Studio` or `Single room`.
3. **Open the group (Photos & price) and fill in:**
   - photos (first one is the cover);
   - a short description;
   - "Showing on the website".
4. **What every room has:** fill in the listing's Amenities. The website only lists what EVERY building in the group has.
5. **Switch the listing on** (Property is live on the website).

## Still to build (backend, after the owner approves the look)
- **Online payment is switched off on the live site.** The booking page still says "Direct payment coming soon" and sends guests to WhatsApp. To switch Paystack back on, see `handleBooking` in `PropertyDetailClient.tsx`.
- **Confirmation message:** the email already sends the listing's address, check-in instructions and house rules. Still to add: the policies, and a WhatsApp message (that needs a Meta-approved template).
- **Moving rooms between buildings.** Today the team can add rooms to the new building and remove them from the old listing. A "move to another building" action that keeps each room's history is not built.

## Local preview
`preview.local.json` (gitignored) shows listings that are off as "Preview", with names, areas and the new Garki photos (`public/_preview/`, also gitignored). It is only read in development, never in production.
