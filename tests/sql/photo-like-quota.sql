\set ON_ERROR_STOP on
-- Synthetic data in disposable local PostgreSQL only. No Supabase credentials.
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $uid$
 select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
   nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
$uid$;
grant usage on schema auth to authenticated;
create function public.fixture_id(n integer) returns uuid language sql immutable as $id$
 select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$id$;
create table public.profiles(id uuid primary key,avatar_path text);
insert into public.profiles select fixture_id(n),case when n=40 then null else 'synthetic.jpg' end from generate_series(1,40) n;
grant select on public.profiles to authenticated;
create table public.premium_entitlements(user_id uuid primary key references public.profiles(id),valid_until timestamptz not null);
create table private.photo_like_log(user_id uuid not null references public.profiles(id),created_at timestamptz not null default now());
create table public.profile_photo_likes(user_id uuid not null references public.profiles(id),profile_id uuid not null references public.profiles(id),created_at timestamptz not null default now(),primary key(user_id,profile_id),check(user_id<>profile_id));
alter table public.profile_photo_likes enable row level security;
grant select,delete on public.profile_photo_likes to authenticated;
grant insert(user_id,profile_id) on public.profile_photo_likes to authenticated;
create policy read_likes on public.profile_photo_likes for select to authenticated using (user_id=auth.uid() or profile_id=auth.uid());
-- Production-like pair predicate and policy (catalog inspected 2026-12-17).
create table public.user_blocks(blocker_id uuid not null,blocked_id uuid not null,primary key(blocker_id,blocked_id));
create function private.visit_pair_allowed(a uuid,b uuid) returns boolean language sql stable security definer set search_path='' as $pair$
 select (select auth.uid()) in (a,b) and not exists(select 1 from public.user_blocks where (blocker_id=a and blocked_id=b) or (blocker_id=b and blocked_id=a))
$pair$;
grant usage on schema private to authenticated;
revoke all on function private.visit_pair_allowed(uuid,uuid) from public,anon;
grant execute on function private.visit_pair_allowed(uuid,uuid) to authenticated;
create policy insert_likes on public.profile_photo_likes for insert to authenticated with check (user_id=auth.uid() and private.visit_pair_allowed(user_id,profile_id) and exists(select 1 from public.profiles p where p.id=profile_id and p.avatar_path is not null));
create policy delete_likes on public.profile_photo_likes for delete to authenticated using (user_id=auth.uid());

-- Function body copied from live catalog 2026-12-16. The fixture models the
-- inspected like-specific RLS and grants; it is not the complete hosted schema.
create or replace function private.guard_photo_like_quota()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
 declare uid uuid:=auth.uid();
 begin
  if uid is null or new.user_id<>uid then raise exception 'Invalid user'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('photo-like:'||uid::text,0));
  if not exists(select 1 from public.premium_entitlements e where e.user_id=uid and e.valid_until>now())
     and (select count(*) from private.photo_like_log l where l.user_id=uid and l.created_at>now()-interval '24 hours')>=5 then
    raise exception 'Free: daily photo like limit reached';
  end if;
  insert into private.photo_like_log(user_id) values(uid);
  return new;
 end
$function$;
revoke all on function private.guard_photo_like_quota() from public,anon,authenticated;
create trigger photo_like_quota before insert on public.profile_photo_likes for each row execute function private.guard_photo_like_quota();

-- Reproduce the baseline: a no-op conflict charges a second quota entry.
set role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(1)::text,false);
insert into profile_photo_likes(user_id,profile_id) values(fixture_id(1),fixture_id(10));
insert into profile_photo_likes(user_id,profile_id) values(fixture_id(1),fixture_id(10)) on conflict do nothing;
reset role;
do $baseline$
begin
 if (select count(*) from private.photo_like_log where user_id=fixture_id(1))<>2 then raise exception 'Baseline duplicate-charge reproduction failed'; end if;
end
$baseline$;
\ir ../../supabase/drafts/photo_like_quota_after_insert.sql
\ir ../../supabase/drafts/photo_like_quota_after_insert.sql

set role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(2)::text,false);
insert into profile_photo_likes(user_id,profile_id) values(fixture_id(2),fixture_id(10));
insert into profile_photo_likes(user_id,profile_id) values(fixture_id(2),fixture_id(10)) on conflict do nothing;
insert into profile_photo_likes(user_id,profile_id) select fixture_id(2),fixture_id(n) from generate_series(11,14) n;
-- At the limit, an idempotent retry remains a successful no-op.
insert into profile_photo_likes(user_id,profile_id) values(fixture_id(2),fixture_id(10)) on conflict do nothing;
do $free$
begin
 begin
  insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(2),fixture_id(15));
  raise exception 'Sixth actual like was accepted';
 exception when raise_exception then
  if sqlerrm<>'Free: daily photo like limit reached' then raise; end if;
 end;
 delete from public.profile_photo_likes where user_id=fixture_id(2) and profile_id=fixture_id(10);
 begin
  insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(2),fixture_id(10));
  raise exception 'Unlike/re-like bypassed quota';
 exception when raise_exception then
  if sqlerrm<>'Free: daily photo like limit reached' then raise; end if;
 end;
end
$free$;
reset role;
do $count$
begin
 if (select count(*) from private.photo_like_log where user_id=fixture_id(2))<>5 then raise exception 'No-op, rejected or deleted like changed usage'; end if;
end
$count$;

-- RLS-denied insert and invalid identity do not consume quota.
set role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(3)::text,false);
do $rls$
begin
 begin
  insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(3),fixture_id(40));
  raise exception 'Missing avatar accepted';
 exception when insufficient_privilege then null;
 end;
 begin
  insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(2),fixture_id(20));
  raise exception 'Foreign identity accepted';
 exception when insufficient_privilege then null;
 end;
end
$rls$;
insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(3),fixture_id(10));
reset role;
do $check$
begin
 if (select count(*) from private.photo_like_log where user_id=fixture_id(3))<>1 then raise exception 'Denied attempts changed usage'; end if;
end
$check$;

-- Actual writes by Premium still create logs; expired Premium is Free.
insert into public.premium_entitlements values(fixture_id(4),now()+interval '1 hour'),(fixture_id(5),now()-interval '1 hour');
set role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(4)::text,false);
insert into public.profile_photo_likes(user_id,profile_id) select fixture_id(4),fixture_id(n) from generate_series(10,15) n;
select set_config('request.jwt.claim.sub',fixture_id(5)::text,false);
insert into public.profile_photo_likes(user_id,profile_id) select fixture_id(5),fixture_id(n) from generate_series(10,14) n;
do $expired$
begin
 begin
  insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(5),fixture_id(15));
  raise exception 'Expired entitlement accepted';
 exception when raise_exception then
  if sqlerrm<>'Free: daily photo like limit reached' then raise; end if;
 end;
end
$expired$;
select set_config('request.jwt.claim.sub',fixture_id(6)::text,false);
do $batch$
begin
 begin
  insert into public.profile_photo_likes(user_id,profile_id) select fixture_id(6),fixture_id(n) from generate_series(10,15) n;
  raise exception 'Multi-row quota bypassed';
 exception when raise_exception then
  if sqlerrm<>'Free: daily photo like limit reached' then raise; end if;
 end;
end
$batch$;
reset role;
do $checks$
begin
 if (select count(*) from private.photo_like_log where user_id=fixture_id(4))<>6 or
    (select count(*) from private.photo_like_log where user_id=fixture_id(5))<>5 or
    exists(select 1 from private.photo_like_log where user_id=fixture_id(6)) or
    exists(select 1 from public.profile_photo_likes where user_id=fixture_id(6)) then
  raise exception 'Premium/expired/batch rollback mismatch';
 end if;
end
$checks$;

-- A slot already at the rolling-window edge can be reused.
begin;
update private.photo_like_log set created_at=now()-interval '24 hours' where user_id=fixture_id(2);
set local role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(2)::text,true);
insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(2),fixture_id(15));
commit;
-- Separate-session fixture: four actual likes, only one remaining slot.
set role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(7)::text,false);
insert into public.profile_photo_likes(user_id,profile_id) select fixture_id(7),fixture_id(n) from generate_series(10,13) n;
reset role;

-- Advisory locks do not refresh a repeatable-read/serializable snapshot.
-- Reject actual writes under either level, but preserve safe no-op retries.
set role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(8)::text,false);
insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(8),fixture_id(10));
reset role;

begin isolation level repeatable read;
set local role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(8)::text,true);
insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(8),fixture_id(10)) on conflict do nothing;
do $snapshot$
begin
 begin
  insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(8),fixture_id(11));
  raise exception 'Unsupported isolation accepted actual like';
 exception when raise_exception then
  if sqlerrm<>'Photo like quota requires read committed isolation' then raise; end if;
 end;
end
$snapshot$;
commit;

begin isolation level serializable;
set local role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(8)::text,true);
insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(8),fixture_id(10)) on conflict do nothing;
do $snapshot$
begin
 begin
  insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(8),fixture_id(11));
  raise exception 'Unsupported isolation accepted actual like';
 exception when raise_exception then
  if sqlerrm<>'Photo like quota requires read committed isolation' then raise; end if;
 end;
end
$snapshot$;
commit;

do $snapshot_check$
begin
 if (select count(*) from private.photo_like_log where user_id=fixture_id(8))<>1
 or (select count(*) from public.profile_photo_likes where user_id=fixture_id(8))<>1
 then raise exception 'Unsupported snapshot or conflict no-op changed usage'; end if;
 raise notice 'PASS: unsupported snapshots fail closed; no-op retry leaves quota unchanged';
end
$snapshot_check$;
begin isolation level read committed;
set local role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(8)::text,true);
insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(8),fixture_id(11));
commit;
do $snapshot_retry$
begin
 if (select count(*) from private.photo_like_log where user_id=fixture_id(8))<>2
 or (select count(*) from public.profile_photo_likes where user_id=fixture_id(8))<>2
 then raise exception 'Read committed retry did not record exactly one like'; end if;
 raise notice 'PASS: read committed retry succeeds exactly once';
end
$snapshot_retry$;

-- Delayed transactions must use the serialized decision instant, not now().
set role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(30)::text,false);
insert into public.profile_photo_likes(user_id,profile_id) select fixture_id(30),fixture_id(n) from generate_series(10,14) n;
select set_config('request.jwt.claim.sub',fixture_id(31)::text,false);
insert into public.profile_photo_likes(user_id,profile_id) select fixture_id(31),fixture_id(n) from generate_series(10,14) n;
reset role;

begin;
-- Only one historical slot crosses the boundary during this transaction.
update private.photo_like_log set created_at=transaction_timestamp()-interval '24 hours'+interval '0.2 seconds'
where ctid=(select ctid from private.photo_like_log where user_id=fixture_id(30) limit 1);
select pg_sleep(0.5);
set local role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(30)::text,true);
insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(30),fixture_id(15));
reset role;
do $elapsed_like$
begin
 if (select count(*) from private.photo_like_log where user_id=fixture_id(30))<>6
 or (select count(*) from private.photo_like_log where user_id=fixture_id(30) and created_at>clock_timestamp()-interval '24 hours')<>5
 or not exists(select 1 from private.photo_like_log where user_id=fixture_id(30) and created_at>transaction_timestamp()+interval '0.2 seconds')
 then raise exception 'Elapsed slot or decision-time ledger mismatch'; end if;
 raise notice 'PASS: elapsed rolling slot reusable; charge not backdated';
end
$elapsed_like$;
commit;

begin;
insert into public.premium_entitlements values(fixture_id(31),transaction_timestamp()+interval '0.2 seconds');
select pg_sleep(0.5);
set local role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(31)::text,true);
do $elapsed_premium$
begin
 begin
  insert into public.profile_photo_likes(user_id,profile_id) values(fixture_id(31),fixture_id(15));
  raise exception 'Expired in-transaction Premium accepted';
 exception when raise_exception then
  if sqlerrm<>'Free: daily photo like limit reached' then raise; end if;
 end;
end
$elapsed_premium$;
reset role;
do $elapsed_premium_check$
begin
 if (select count(*) from private.photo_like_log where user_id=fixture_id(31))<>5
 or exists(select 1 from public.profile_photo_likes where user_id=fixture_id(31) and profile_id=fixture_id(15))
 then raise exception 'Rejected expired Premium left a side effect'; end if;
 raise notice 'PASS: Premium expiring during a transaction cannot bypass quota';
end
$elapsed_premium_check$;
rollback;
