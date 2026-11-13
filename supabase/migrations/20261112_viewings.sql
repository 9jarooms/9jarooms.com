-- Viewings: a rep holds a room (up to 24 hours) for a guest who wants to see it first and hands
-- it to a caretaker. If the guest pays, the 1.5% commission is shared 50/50 (rep = created_by).
alter table bookings add column if not exists viewing_with uuid references auth.users(id);
alter table bookings add column if not exists viewing_when text;
create index if not exists bookings_viewing_with_idx on bookings (viewing_with) where viewing_with is not null;
