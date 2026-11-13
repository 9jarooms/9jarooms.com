-- Security review, round 3
-- The listed nightly rate when a booking was made: later price changes are judged against this
alter table bookings add column if not exists standard_rate numeric;

-- round 2's default-privileges line did not reach the global PUBLIC grant; these do (tested: both false)
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
