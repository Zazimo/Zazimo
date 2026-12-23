\set ON_ERROR_STOP on
-- Only the disposable Supabase CLI instance started by the GPS test.
-- Never create or replace Supabase roles, Auth functions or identities.
begin;
select :'HOST' = '127.0.0.1' and :'PORT' = '54322' as gps_loopback \gset
\if :gps_loopback
\else
  do $$ begin raise exception 'GPS test requires local Supabase CLI'; end $$;
\endif
do $guard$
begin
 if current_setting('zazimo.gps_fixture',true) is distinct from 'local-only'
    or current_database()<>'postgres' or current_user<>'postgres'
    or to_regnamespace('private') is not null or exists(select from auth.users)
    or exists(select from pg_class where relnamespace='public'::regnamespace
              and relkind in ('r','p','v','m','f'))
    or exists(select from pg_proc where pronamespace='public'::regnamespace
              and (proname like '%live_location%' or proname='my_daily_quotas'))
 then raise exception 'Fresh disposable Supabase required'; end if;
end $guard$;

create schema private;
grant usage on schema private to authenticated;
create table public.profiles(id uuid primary key references auth.users(id) on delete cascade);
create table public.premium_entitlements(
 user_id uuid primary key references auth.users(id) on delete cascade,
 valid_until timestamptz not null);
create table public.user_blocks(
 blocker_id uuid references auth.users(id) on delete cascade,
 blocked_id uuid references auth.users(id) on delete cascade,
 primary key(blocker_id,blocked_id), check(blocker_id<>blocked_id));
create table public.live_location_shares(
 id uuid primary key default gen_random_uuid(),
 sender_id uuid not null references auth.users(id) on delete cascade,
 recipient_id uuid not null references auth.users(id) on delete cascade,
 latitude double precision, longitude double precision, accuracy_m double precision,
 updated_at timestamptz, started_at timestamptz not null default now(), expires_at timestamptz not null, stopped_at timestamptz);
alter table public.live_location_shares enable row level security;
alter table public.profiles enable row level security;
revoke all on public.user_blocks,public.premium_entitlements,public.profiles,
 public.live_location_shares from public,anon,authenticated;
alter table public.user_blocks enable row level security;
alter table public.premium_entitlements enable row level security;
grant select,insert,delete on public.user_blocks to authenticated;
grant select on public.premium_entitlements to authenticated;
create policy "View own blocks" on public.user_blocks for select to authenticated
 using (blocker_id=(select auth.uid()));
create policy "Block users" on public.user_blocks for insert to authenticated
 with check (blocker_id=(select auth.uid()));
create policy "Unblock users" on public.user_blocks for delete to authenticated
 using (blocker_id=(select auth.uid()));

-- Only the entitlement field used by the GPS acceptance scenario.
create policy "View own entitlement" on public.premium_entitlements for select to authenticated
 using (user_id=(select auth.uid()));
create function public.my_daily_quotas() returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('premium',exists(
   select 1 from public.premium_entitlements where user_id=auth.uid() and valid_until>now()))
$$;
revoke all on function public.my_daily_quotas() from public,anon,authenticated;
grant execute on function public.my_daily_quotas() to authenticated;
commit;

-- Both migration drafts manage their own transactions.
\ir ../../db/live-location-block-revocation-draft.sql
begin;
revoke all on function private.start_live_location(uuid,integer),private.my_active_live_locations(),private.read_live_location(uuid) from public,anon,authenticated;
grant execute on function private.start_live_location(uuid,integer),private.my_active_live_locations(),private.read_live_location(uuid) to authenticated;
-- Same reviewed stop/purge dependencies as the disposable base GPS fixture.
CREATE OR REPLACE FUNCTION private.purge_expired_live_locations()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare removed integer;
begin
 delete from public.live_location_shares
 where expires_at <= now() or stopped_at is not null;
 get diagnostics removed = row_count;
 return removed;
end $function$;

CREATE OR REPLACE FUNCTION private.stop_live_location(share uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 update public.live_location_shares set stopped_at=now(),latitude=null,longitude=null,accuracy_m=null
 where id=share and sender_id=auth.uid() and stopped_at is null;
 return found;
end $function$;
revoke all on function private.purge_expired_live_locations(),private.stop_live_location(uuid) from public,anon,authenticated;
grant execute on function private.stop_live_location(uuid) to authenticated;
\ir ../../supabase/drafts/approximate_location_1km.sql
-- The precision migration replaces this legacy signature before any login.
create function private.update_live_location(share uuid,lat double precision,lon double precision,accuracy double precision default null)
returns boolean language sql security definer set search_path='' as $$select false$$;
revoke all on function private.update_live_location(uuid,double precision,double precision,double precision) from public,anon,authenticated;
-- Exact reviewed public wrapper definitions from the base disposable fixture.
CREATE OR REPLACE FUNCTION public.my_active_live_locations()
 RETURNS TABLE(share_id uuid, recipient_id uuid, expires_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select * from private.my_active_live_locations()
$function$;

CREATE OR REPLACE FUNCTION public.read_live_location(share uuid)
 RETURNS TABLE(latitude double precision, longitude double precision, accuracy_m double precision, updated_at timestamp with time zone, expires_at timestamp with time zone)
 LANGUAGE sql
 SET search_path TO ''
AS $function$select * from private.read_live_location(share)$function$;

CREATE OR REPLACE FUNCTION public.start_live_location(target uuid, duration_minutes integer)
 RETURNS uuid
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.start_live_location(target,duration_minutes)$function$;

CREATE OR REPLACE FUNCTION public.stop_live_location(share uuid)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.stop_live_location(share)$function$;

CREATE OR REPLACE FUNCTION public.update_live_location(share uuid, lat double precision, lon double precision, accuracy double precision DEFAULT NULL::double precision)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.update_live_location(share,lat,lon,accuracy)$function$;

revoke execute on function public.start_live_location(uuid,integer),public.my_active_live_locations(),public.read_live_location(uuid),public.update_live_location(uuid,double precision,double precision,double precision),public.stop_live_location(uuid) from public,anon,authenticated;
grant execute on function public.start_live_location(uuid,integer),public.my_active_live_locations(),public.read_live_location(uuid),public.update_live_location(uuid,double precision,double precision,double precision),public.stop_live_location(uuid) to authenticated;
commit;
\ir ../../supabase/drafts/enforce_live_location_precision.sql
notify pgrst, 'reload schema';
