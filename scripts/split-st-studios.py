#!/usr/bin/env python3
"""Split the "ST Studios" listing into its real buildings (owner's room list, 14 Dec 2026).

Today one listing ("ST Studios") holds rooms in three places, with ONE address field:
  - Area 2, Oyo Street: ST1 - ST13            -> stays in this listing, renamed "Area 2 - Oyo Street"
  - Area 3:             ST 1A ... ST 11D      -> moves to a new listing "Area 3"
  - Area 2, Ikeja Close: R8 ("ST8 Ikeja")     -> moves to "R Rooms", renamed "Area 2 - Ikeja Close"
A guest who pays is sent the listing's address, so each building needs its own listing first.

What moves: the rooms with their groups (room types), and every booking that has not ended yet (so arrivals get the right building).
What stays: past bookings, payments, the daily log and staff history (they keep pointing at the room).
No table or column is added or changed: only rows.

  python3 scripts/split-st-studios.py          # dry run: prints the plan, changes nothing
  python3 scripts/split-st-studios.py --go     # applies it (only with the owner's yes), saves a backup first
"""
import datetime, json, os, re, sys, urllib.request, urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV = {}
for line in open(os.path.join(ROOT, '.env.local')):
    if '=' in line and not line.startswith('#'):
        k, v = line.strip().split('=', 1)
        ENV[k] = v.strip('"')
URL, KEY = ENV['NEXT_PUBLIC_SUPABASE_URL'], ENV['SUPABASE_SERVICE_ROLE_KEY']
GO = '--go' in sys.argv

def call(method, path, body=None, prefer='return=representation'):
    req = urllib.request.Request(URL + '/rest/v1/' + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={'apikey': KEY, 'Authorization': 'Bearer ' + KEY,
                                          'Content-Type': 'application/json', 'Prefer': prefer})
    raw = urllib.request.urlopen(req).read()
    return json.loads(raw) if raw else None

get = lambda path: call('GET', path)
q = urllib.parse.quote
in_list = lambda ids: '(' + ','.join(ids) + ')'

OYO = re.compile(r'^ST\s?\d+$', re.I)            # ST1 .. ST13
AREA3 = re.compile(r'^ST\s\d+[A-D]$', re.I)      # ST 1A .. ST 11D
TODAY = (datetime.datetime.utcnow() + datetime.timedelta(hours=1)).date().isoformat()   # Lagos

st = [p for p in get('properties?select=*&name=eq.ST%20Studios&is_deleted=is.false') if not p.get('merged_into')]
rr = [p for p in get('properties?select=*&name=eq.R%20Rooms&is_deleted=is.false') if not p.get('merged_into')]
if len(st) != 1 or len(rr) != 1:
    sys.exit(f'Expected one "ST Studios" and one "R Rooms" listing, found {len(st)} and {len(rr)}. Already split? Nothing done.')
st, rr = st[0], rr[0]
rooms = get(f'rooms?select=*&property_id=eq.{st["id"]}&is_active=eq.true')
types = {t['id']: t for t in get(f'room_types?select=*&property_id=eq.{st["id"]}')}
oyo = [r for r in rooms if OYO.match((r['unit_code'] or '').strip())]
area3 = [r for r in rooms if AREA3.match((r['unit_code'] or '').strip())]
r8 = [r for r in rooms if (r['unit_code'] or '').strip().upper() == 'R8']
other = [r for r in rooms if r not in oyo + area3 + r8]
if other:
    sys.exit('Rooms that fit no building: ' + ', '.join(r['unit_code'] or r['id'] for r in other) + '. Nothing done.')

moving = area3 + r8
for dest in (area3, r8):
    ids = {r['id'] for r in dest}
    for tid in {r['room_type_id'] for r in dest if r['room_type_id']}:
        mixed = [r['unit_code'] for r in rooms if r['room_type_id'] == tid and r['id'] not in ids]
        if mixed:
            sys.exit(f'Group {types[tid]["name"]} also holds {mixed}, which do not move. Split that group first. Nothing done.')
mids = [r['id'] for r in moving]
# bookings still to come or in progress on a moving room (by bookings.room_id, or by booking_rooms for flats)
br = get(f'booking_rooms?select=booking_id,room_id&room_id=in.{in_list(mids)}') if mids else []
bids = sorted({b['booking_id'] for b in br})
# not ended yet = check-out today or later, OR still checked in (a guest overstaying their check-out)
NOT_ENDED = f'or=(check_out.gte.{TODAY},status.eq.checked_in)'
SEL = 'select=id,room_id,room_type_id,property_id,check_in,check_out,status,guest_name'
by_room = get(f'bookings?{SEL}&room_id=in.{in_list(mids)}&{NOT_ENDED}') if mids else []
by_link = get(f'bookings?{SEL}&id=in.{in_list(bids)}&{NOT_ENDED}') if bids else []
future = {b['id']: b for b in by_room + by_link if b['property_id'] == st['id']}
# a booking holding a moving room AND a staying room (a whole flat) cannot be split: stop
if future:
    all_br = get(f'booking_rooms?select=booking_id,room_id&booking_id=in.{in_list(list(future))}')
    for bid in future:
        held = {x['room_id'] for x in all_br if x['booking_id'] == bid} | {future[bid]['room_id']}
        dests = {('a3' if r in {m['id'] for m in area3} else 'r8' if r in {m['id'] for m in r8} else 'stay') for r in held if r}
        if len(dests) > 1:
            sys.exit(f'Booking of {future[bid]["guest_name"]} holds rooms in two buildings. Sort it out first. Nothing done.')
# a run that stopped half-way is resumed: the "Area 3" listing it made is reused, never made twice
existing_a3 = [p for p in get('properties?select=id,name&name=eq.Area%203&is_deleted=is.false') if True]
if len(existing_a3) > 1:
    sys.exit('More than one "Area 3" listing exists. Nothing done.')
overrides = get(f'price_overrides?select=*&room_type_id=in.{in_list(list(types))}') if types else []

codes = lambda rs: ', '.join(sorted((r['unit_code'] or '') for r in rs))
print(f'ST Studios ({st["id"]}): {len(rooms)} rooms')
print(f'  stays, renamed "Area 2 - Oyo Street": {len(oyo)} rooms: {codes(oyo)}')
print(f'  moves to new listing "Area 3":          {len(area3)} rooms: {codes(area3)}')
print(f'  moves to R Rooms ("Area 2 - Ikeja Close"): {codes(r8)}')
print(f'  room types in ST Studios: ' + '; '.join(f'{t["name"]} ₦{t["price_per_night"]:,}' for t in types.values()))
print(f'  groups move with their rooms (prices and date prices unchanged); date prices on file: {len(overrides)}')
print(f'  bookings not ended yet on moving rooms: {len(future)}')
if existing_a3: print(f'  RESUMING: listing "Area 3" already exists ({existing_a3[0]["id"]}), it is reused')
if str(st.get('address') or '').strip():
    print(f'  NOTE: ST Studios has an address saved ({len(st["address"])} characters). It is cleared and Oyo Street is taken off the website until staff enter the right one.')
for b in sorted(future.values(), key=lambda b: b['check_in']):
    room = next((r['unit_code'] for r in moving if r['id'] == b['room_id']), '?')
    print(f'    {b["check_in"]} → {b["check_out"]}  {room:7}  {b["status"]:10}  {b["guest_name"]}')
if not GO:
    print('\nDRY RUN: nothing changed. Run with --go to apply.')
    sys.exit(0)

# ---------------------------------------------------------------- apply (backup first)
os.makedirs(os.path.join(ROOT, 'backups'), exist_ok=True)
backup = os.path.join(ROOT, 'backups', f'st-split-{datetime.datetime.now():%Y%m%d-%H%M%S}.json')
json.dump({'st': st, 'rr': rr, 'rooms': rooms, 'types': list(types.values()), 'bookings': list(future.values()), 'overrides': overrides},
          open(backup, 'w'), indent=1, default=str)
print('backup:', backup)

KEEP = ['description', 'amenities', 'images', 'thumbnail', 'videos', 'check_in_time', 'check_out_time', 'house_rules',
        'check_in_instructions', 'city', 'state', 'category', 'type', 'owner_id', 'caretaker_id', 'max_guests',
        'price_per_night', 'minimum_stay', 'discount_rules', 'is_apartment']
new_prop = existing_a3[0] if existing_a3 else call('POST', 'properties', {**{k: st.get(k) for k in KEEP}, 'name': 'Area 3', 'area': 'Garki',
                                        'address': None, 'is_active': False, 'is_deleted': False})[0]
print('listing Area 3:', new_prop['id'])
json.dump({'st': st, 'rr': rr, 'rooms': rooms, 'types': list(types.values()), 'bookings': list(future.values()), 'overrides': overrides,
           'area3_id': new_prop['id']}, open(backup, 'w'), indent=1, default=str)

def move(rs, property_id):
    # rooms first, with their bookings that have not ended
    for r in rs:
        call('PATCH', f'rooms?id=eq.{r["id"]}', {'property_id': property_id}, 'return=minimal')
        for b in future.values():
            if b['room_id'] == r['id'] or any(x['booking_id'] == b['id'] and x['room_id'] == r['id'] for x in br):
                call('PATCH', f'bookings?id=eq.{b["id"]}', {'property_id': property_id}, 'return=minimal')

def settle_types():
    # then each group (room type) follows its rooms, once ALL its rooms are in one other building. Works
    # out what to move from the database itself, so a re-run after a stop finishes the job.
    for t in get(f'room_types?select=id,name&property_id=eq.{st["id"]}'):
        homes = {r['property_id'] for r in get(f'rooms?select=property_id&room_type_id=eq.{t["id"]}&is_active=eq.true')}
        if len(homes) == 1 and st['id'] not in homes:
            call('PATCH', f'room_types?id=eq.{t["id"]}', {'property_id': homes.pop()}, 'return=minimal')
            print('  group moved with its rooms:', t['name'])

move(area3, new_prop['id'])
print(f'moved {len(area3)} rooms to Area 3')
move(r8, rr['id'])
print(f'moved {codes(r8)} to R Rooms')
settle_types()

oyo_patch = {'name': 'Area 2 - Oyo Street', 'area': 'Garki'}
if str(st.get('address') or '').strip():
    oyo_patch.update({'address': None, 'is_active': False})   # one old address cannot be right for three buildings
call('PATCH', f'properties?id=eq.{st["id"]}', oyo_patch, 'return=minimal')
call('PATCH', f'properties?id=eq.{rr["id"]}', {'name': 'Area 2 - Ikeja Close', 'area': 'Garki'}, 'return=minimal')
print('renamed: ST Studios -> Area 2 - Oyo Street, R Rooms -> Area 2 - Ikeja Close')
call('POST', 'audit_log', {'actor': None, 'booking_id': None, 'action': 'site_changed',
     'detail': {'what': 'ST Studios split into Area 2 - Oyo Street, Area 3 and Area 2 - Ikeja Close', 'moved_bookings': len(future), 'backup': os.path.basename(backup)}}, 'return=minimal')
print('done. Staff must add the addresses for Area 3, Area 2 - Oyo Street and Area 2 - Ikeja Close,')
print('then an admin presses Save on the Website rooms page so the ticked rooms there go on the website.')
