-- Only for the empty ZAZIMO chat staging project, never a production migration.
-- Render with build-gps-staging.mjs. The caller must supply one transaction.
set local lock_timeout='2s';
set local statement_timeout='15s';
do $preconditions$
begin
 if current_user <> 'postgres' or current_database() <> 'postgres'
    or current_setting('zazimo.gps_target',true) is distinct from 'isolated-staging'
    or current_setting('transaction_isolation') <> 'read committed'
    or not has_schema_privilege('authenticated','private','USAGE')
    or to_regclass('private.chat_blocks') is null
    or to_regclass('private.event_chat_photo_writer') is null
    or to_regclass('public.profiles') is null
    or to_regclass('public.direct_messages') is not null
    or to_regclass('public.friendships') is not null
    or to_regclass('public.live_location_shares') is not null
    or to_regclass('public.premium_entitlements') is not null
    or to_regclass('public.user_blocks') is not null
    or exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where n.nspname in ('private','public') and
              (p.proname like '%live_location%' or p.proname in
               ('my_daily_quotas','approximate_location_1km','revoke_gps_on_block')))
 then raise exception 'Expected the isolated staging baseline before GPS'; end if;
 if exists(select from auth.users) or exists(select from public.profiles)
    or exists(select from private.chat_blocks) or exists(select from private.event_chat_photo_writer)
    or exists(select from pg_trigger where not tgisinternal
              and tgrelid in ('auth.users'::regclass,'public.profiles'::regclass))
    or not exists(select from pg_proc where oid=to_regprocedure('private.chat_photo_limit_for(uuid)')
      and md5(prosrc)='04982eafd7d4274c13346db18cd9aad8')
    or not exists(select from pg_class where oid='public.profiles'::regclass and relrowsecurity)
 then raise exception 'Expected empty staging, reviewed photo limits and paused uploads'; end if;
end $preconditions$;

-- Mirror the application's keys and time/coordinate constraints. The existing
-- private chat-only blocks, profiles, Auth and storage remain untouched.
create table public.user_blocks (
 blocker_id uuid references public.profiles(id) on delete cascade,
 blocked_id uuid references public.profiles(id) on delete cascade,
 created_at timestamptz not null default now(),
 primary key (blocker_id,blocked_id), check (blocker_id<>blocked_id)
);
create index user_blocks_blocked_id_idx on public.user_blocks(blocked_id);
create table public.premium_entitlements (
 user_id uuid primary key references auth.users(id) on delete cascade,
 valid_until timestamptz not null
);
create table public.live_location_shares (
 id uuid primary key default gen_random_uuid(),
 sender_id uuid not null references auth.users(id) on delete cascade,
 recipient_id uuid not null references auth.users(id) on delete cascade,
 latitude double precision check(latitude between -90 and 90),
 longitude double precision check(longitude between -180 and 180),
 accuracy_m double precision check(accuracy_m>=0),
 started_at timestamptz not null default now(), expires_at timestamptz not null,
 updated_at timestamptz, stopped_at timestamptz,
 check(sender_id<>recipient_id), check((latitude is null)=(longitude is null)),
 check(expires_at>started_at and expires_at<=started_at+interval '24 hours')
);
create index live_location_shares_expiry_idx on public.live_location_shares(expires_at);
create index live_location_shares_sender_active_idx on public.live_location_shares(sender_id,expires_at) where stopped_at is null;
create index live_location_shares_recipient_idx on public.live_location_shares(recipient_id);
alter table public.user_blocks enable row level security;
alter table public.premium_entitlements enable row level security;
alter table public.live_location_shares enable row level security;
revoke all on public.user_blocks,public.premium_entitlements,public.live_location_shares from public,anon,authenticated;
grant select,insert,delete on public.user_blocks to authenticated;
grant select on public.premium_entitlements to authenticated;
create policy "View own blocks" on public.user_blocks for select to authenticated using(blocker_id=(select auth.uid()));
create policy "Block users" on public.user_blocks for insert to authenticated with check(blocker_id=(select auth.uid()));
create policy "Unblock users" on public.user_blocks for delete to authenticated using(blocker_id=(select auth.uid()));
create policy entitlement_own on public.premium_entitlements for select to authenticated using(user_id=(select auth.uid()));

-- Staging has no contact or like ledgers. Only the GPS entitlement is available.
create function public.my_daily_quotas() returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('premium',exists(
   select from public.premium_entitlements e where e.user_id=auth.uid() and e.valid_until>now()))
 where auth.uid() is not null
$$;
revoke all on function public.my_daily_quotas() from public,anon,authenticated;
grant execute on function public.my_daily_quotas() to authenticated;
