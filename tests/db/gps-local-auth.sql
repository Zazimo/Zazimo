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
alter table public.profiles enable row level security;
revoke all on public.profiles from public,anon,authenticated;
-- Simulate only the existing chat dependencies needed by the staging checks.
create table private.chat_blocks(blocker_id uuid,blocked_id uuid,primary key (blocker_id,blocked_id));
create table private.event_chat_photo_writer(singleton boolean primary key);
alter table private.chat_blocks enable row level security;
alter table private.event_chat_photo_writer enable row level security;
CREATE FUNCTION private.chat_photo_limit_for(sender uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  source_table regclass := to_regclass('public.premium_entitlements');
  expires_at timestamptz;
begin
  if source_table is null or not exists (
    select from pg_catalog.pg_class t
     where t.oid=source_table and t.relkind='r' and t.relowner='postgres'::regrole
  ) or exists (
    select from unnest(array['anon','authenticated']) r(role_name)
     where has_any_column_privilege(r.role_name::name,source_table,'INSERT,UPDATE')
        or has_table_privilege(r.role_name::name,source_table,'DELETE,TRUNCATE,TRIGGER')
  ) then return 5; end if;

  -- Read after waiting for the conversation and any pending entitlement
  -- update. A transaction-start timestamp could grant an expired 20th slot.
  select e.valid_until into expires_at from public.premium_entitlements e
    where e.user_id=sender for share;
  return case when expires_at>clock_timestamp() then 20 else 5 end;
end $function$;
revoke all on function private.chat_photo_limit_for(uuid) from public,anon,authenticated;
commit;
