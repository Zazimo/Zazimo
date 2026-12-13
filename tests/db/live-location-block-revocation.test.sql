\set ON_ERROR_STOP on
-- Run only against the fresh, disposable PostgreSQL service created by GPS DB CI.
-- Synthetic UUIDs are fixture participants, not Supabase accounts. No network keys.
do $$
begin
 if current_database() <> 'zazimo_gps_test' or to_regclass('public.profiles') is not null
 or to_regnamespace('auth') is not null or to_regnamespace('private') is not null then
  raise exception 'Refusing GPS fixture outside empty test database';
 end if;
end $$;
create schema auth;
create schema private;
create role anon nologin;
create role authenticated nologin;
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
create table public.profiles(id uuid primary key);
create table public.premium_entitlements(user_id uuid primary key references public.profiles, valid_until timestamptz not null);
create table public.user_blocks(blocker_id uuid references public.profiles,blocked_id uuid references public.profiles,created_at timestamptz default now(),primary key(blocker_id,blocked_id));
create table public.live_location_shares(
 id uuid primary key default gen_random_uuid(),sender_id uuid not null references public.profiles,recipient_id uuid not null references public.profiles,
 latitude double precision,longitude double precision,accuracy_m double precision,started_at timestamptz not null default now(),expires_at timestamptz not null,
 updated_at timestamptz,stopped_at timestamptz);
insert into public.profiles values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002'),('00000000-0000-4000-8000-000000000003');
insert into public.premium_entitlements values ('00000000-0000-4000-8000-000000000002',now()+interval '2 days');
-- A historical block and grants created before the migration.
insert into public.user_blocks(blocker_id,blocked_id) values ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
insert into public.live_location_shares(id,sender_id,recipient_id,latitude,longitude,accuracy_m,expires_at) values
 ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',1,2,3,now()+interval '1 hour'),
 ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',1,2,3,now()+interval '1 hour'),
 ('00000000-0000-4000-8000-000000000013','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003',1,2,3,now()+interval '1 hour');
\ir ../../db/live-location-block-revocation-draft.sql
begin;
set local plpgsql.check_asserts=on;
do $$
declare
 a constant uuid := '00000000-0000-4000-8000-000000000001';
 b constant uuid := '00000000-0000-4000-8000-000000000002';
 c constant uuid := '00000000-0000-4000-8000-000000000003';
 x uuid; y uuid; fresh uuid; expired uuid; d integer; blocker uuid; blocked uuid;
begin
 assert (select count(*)=2 from public.live_location_shares where id in ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000012') and stopped_at is not null and latitude is null and longitude is null and accuracy_m is null), 'Historical grants revoked in both directions';
 assert (select stopped_at is null and latitude=1 from public.live_location_shares where id='00000000-0000-4000-8000-000000000013'), 'Unrelated share preserved';
 assert not has_function_privilege('anon','private.revoke_gps_on_block()','EXECUTE'), 'Anonymous trigger execution forbidden';
 assert not has_function_privilege('authenticated','private.revoke_gps_on_block()','EXECUTE'), 'Authenticated trigger execution forbidden';
 perform set_config('request.jwt.claim.sub',a::text,true);
 begin
  perform private.start_live_location(b,15);
  raise exception 'Start while blocked accepted' using errcode='XX000';
 exception when raise_exception then assert sqlerrm='Sharing unavailable'; end;
 delete from public.user_blocks where blocker_id=a and blocked_id=b;
 assert not exists(select 1 from private.my_active_live_locations() where recipient_id=b), 'Unblock must not restore historical grant';
 foreach d in array array[60,240,480,720,1440] loop
  begin
   perform private.start_live_location(b,d);
   raise exception 'Free longer duration accepted' using errcode='XX000';
  exception when raise_exception then assert sqlerrm='Premium required'; end;
 end loop;
 x:=private.start_live_location(b,15);
 assert (select expires_at-started_at=interval '15 minutes' from public.live_location_shares where id=x);
 perform set_config('request.jwt.claim.sub',b::text,true);
 foreach d in array array[15,60,240,480,720,1440] loop
  y:=private.start_live_location(a,d);
  assert (select expires_at-started_at=make_interval(mins=>d) from public.live_location_shares where id=y), 'Premium duration';
 end loop;
 assert not exists(select 1 from private.my_active_live_locations() where share_id=x), 'Recipient cannot recover sender grant';
 foreach d in array array[0,16,1441] loop
  begin
   perform private.start_live_location(a,d);
   raise exception 'Invalid duration accepted' using errcode='XX000';
  exception when raise_exception then assert sqlerrm='Invalid duration'; end;
 end loop;
 update public.live_location_shares set latitude=1,longitude=2,accuracy_m=3 where id in (x,y);
 -- Test each block direction independently and fresh consent after unblock.
 for blocker,blocked in select a,b union all select b,a loop
  insert into public.user_blocks(blocker_id,blocked_id) values(blocker,blocked);
  assert (select count(*)=2 from public.live_location_shares where id in (x,y) and stopped_at is not null and latitude is null and longitude is null and accuracy_m is null), 'Block clears coordinates in both directions';
  perform set_config('request.jwt.claim.sub',a::text,true);
  assert not exists(select 1 from private.my_active_live_locations() where recipient_id=b);
  perform set_config('request.jwt.claim.sub',b::text,true);
  assert not exists(select 1 from private.my_active_live_locations() where recipient_id=a);
  delete from public.user_blocks where blocker_id=blocker and blocked_id=blocked;
  assert not exists(select 1 from private.my_active_live_locations() where recipient_id=a), 'Unblock must not revive grants';
  perform set_config('request.jwt.claim.sub',a::text,true);
  assert not exists(select 1 from private.my_active_live_locations() where recipient_id=b);
  x:=private.start_live_location(b,15);
  perform set_config('request.jwt.claim.sub',b::text,true);
  y:=private.start_live_location(a,15);
  update public.live_location_shares set latitude=1,longitude=2,accuracy_m=3 where id in(x,y);
 end loop;
 -- Expiry boundary without waiting or touching a real share.
 expired:=private.start_live_location(c,15);
 update public.live_location_shares set expires_at=now() where id=expired;
 assert not exists(select 1 from private.my_active_live_locations() where share_id=expired), 'Expired share hidden at exact boundary';
 fresh:=private.start_live_location(c,15);
 assert exists(select 1 from private.my_active_live_locations() where share_id=fresh), 'Active share recoverable';
 perform set_config('request.jwt.claim.sub','',true);
 assert not exists(select 1 from private.my_active_live_locations()), 'Anonymous recovery empty';
 begin
  perform private.start_live_location(c,15);
  raise exception 'Anonymous start accepted' using errcode='XX000';
 exception when raise_exception then assert sqlerrm='Invalid participants'; end;
 end $$;
rollback;
\echo GPS draft PostgreSQL fixture assertions passed
