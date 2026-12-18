-- 18 Dec 2026 security review: older tables only the server may touch.
-- Signed-out visitors were already blocked; this also blocks signed-in accounts (anyone can sign up).
-- The app reads these tables only with the server key, which is not affected.
alter table if exists public.booking_rooms enable row level security;
alter table if exists public.property_events enable row level security;
alter table if exists public.crm_bookings enable row level security;
alter table if exists public.crm_properties enable row level security;
alter table if exists public.crm_booking_sources enable row level security;
revoke all on public.booking_rooms, public.property_events, public.crm_bookings, public.crm_properties, public.crm_booking_sources from anon, authenticated;
do $$ begin
  if exists (select 1 from pg_proc where proname = 'is_admin' and pronamespace = 'public'::regnamespace) then
    execute 'revoke execute on function public.is_admin() from anon, public';
  end if;
end $$;
