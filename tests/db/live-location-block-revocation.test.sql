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
create table auth.users(id uuid primary key);
create table public.profiles(id uuid primary key);
create table public.premium_entitlements(user_id uuid primary key references public.profiles, valid_until timestamptz not null);
create table public.user_blocks(blocker_id uuid references public.profiles,blocked_id uuid references public.profiles,created_at timestamptz default now(),primary key(blocker_id,blocked_id));
create table public.live_location_shares(
 id uuid primary key default gen_random_uuid(),sender_id uuid not null references auth.users(id) on delete cascade,recipient_id uuid not null references auth.users(id) on delete cascade,
 latitude double precision,longitude double precision,accuracy_m double precision,started_at timestamptz not null default now(),expires_at timestamptz not null,
 updated_at timestamptz,stopped_at timestamptz);
insert into public.profiles values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002'),('00000000-0000-4000-8000-000000000003');
insert into auth.users select id from public.profiles;
insert into public.premium_entitlements values ('00000000-0000-4000-8000-000000000002',now()+interval '2 days');
-- A historical block and grants created before the migration.
insert into public.user_blocks(blocker_id,blocked_id) values ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
insert into public.live_location_shares(id,sender_id,recipient_id,latitude,longitude,accuracy_m,expires_at) values
 ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',1,2,3,now()+interval '1 hour'),
 ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',1,2,3,now()+interval '1 hour'),
 ('00000000-0000-4000-8000-000000000013','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003',1,2,3,now()+interval '1 hour');
-- Snapshot of deployed read/update/stop/purge RPC bodies, 2026-12-14.
-- These are fixture definitions, not a production migration.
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

CREATE OR REPLACE FUNCTION private.read_live_location(share uuid)
 RETURNS TABLE(latitude double precision, longitude double precision, accuracy_m double precision, updated_at timestamp with time zone, expires_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
select s.latitude,s.longitude,s.accuracy_m,s.updated_at,s.expires_at
from public.live_location_shares s where s.id=share and auth.uid() is not null
and auth.uid() in (s.sender_id,s.recipient_id) and s.stopped_at is null and s.expires_at>now()
and not exists(select 1 from public.user_blocks b where (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id) or (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id))
$function$;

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

CREATE OR REPLACE FUNCTION private.update_live_location(share uuid, lat double precision, lon double precision, accuracy double precision DEFAULT NULL::double precision)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if auth.uid() is null or lat is null or lon is null or lat not between -90 and 90 or lon not between -180 and 180 or (accuracy is not null and (accuracy<0 or accuracy>100000)) then raise exception 'Invalid location'; end if;
 update public.live_location_shares s set latitude=lat,longitude=lon,accuracy_m=accuracy,updated_at=now()
 where s.id=share and s.sender_id=auth.uid() and s.stopped_at is null and s.expires_at>now()
 and not exists(select 1 from public.user_blocks b where (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id) or (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id));
 return found;
end $function$;

\ir gps-client-acl-dependency.sql
\ir ../../db/live-location-block-revocation-draft.sql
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

alter table public.live_location_shares enable row level security;
revoke all on public.live_location_shares from public,anon,authenticated;
grant usage on schema private,auth to authenticated;
revoke execute on all functions in schema private from public,anon,authenticated;
grant execute on function private.start_live_location(uuid,integer),private.my_active_live_locations(),private.read_live_location(uuid),private.update_live_location(uuid,double precision,double precision,double precision),private.stop_live_location(uuid) to authenticated;
revoke execute on function public.start_live_location(uuid,integer),public.my_active_live_locations(),public.read_live_location(uuid),public.update_live_location(uuid,double precision,double precision,double precision),public.stop_live_location(uuid) from public,anon;
grant execute on function public.start_live_location(uuid,integer),public.my_active_live_locations(),public.read_live_location(uuid),public.update_live_location(uuid,double precision,double precision,double precision),public.stop_live_location(uuid) to authenticated;
-- Reproduce the 2026-12-14 direct table ACL drift, including per-column grants.
-- Test the actual repair twice, then exercise the existing RPC lifecycle.
grant select,insert,delete on public.live_location_shares to authenticated;
grant update(latitude,longitude,accuracy_m,updated_at,stopped_at) on public.live_location_shares to authenticated;
do $acl_drift$
begin
 if not has_table_privilege('authenticated','public.live_location_shares','INSERT')
 or not has_any_column_privilege('authenticated','public.live_location_shares','UPDATE') then
  raise exception 'GPS drift fixture was not reproduced';
 end if;
end $acl_drift$;
\ir ../../db/live-location-restore-rpc-only-access.sql
\ir ../../db/live-location-restore-rpc-only-access.sql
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
 -- A present but expired entitlement is Free, including at the exact boundary.
 update public.premium_entitlements set valid_until=now() where user_id=b;
 foreach d in array array[60,240,480,720,1440] loop
  begin
   perform private.start_live_location(a,d);
   raise exception 'Expired entitlement accepted' using errcode='XX000';
  exception when raise_exception then assert sqlerrm='Premium required'; end;
 end loop;
 fresh:=private.start_live_location(c,15);
 assert (select expires_at-started_at=interval '15 minutes' from public.live_location_shares where id=fresh);
 assert private.stop_live_location(fresh);
 update public.premium_entitlements set valid_until=now()+interval '2 days' where user_id=b;
 -- Reject missing/self/unknown targets without creating any grants.
 begin
  perform private.start_live_location(null,15);
  raise exception 'Null target accepted' using errcode='XX000';
 exception when raise_exception then assert sqlerrm='Invalid participants'; end;
 begin
  perform private.start_live_location(b,15);
  raise exception 'Self target accepted' using errcode='XX000';
 exception when raise_exception then assert sqlerrm='Invalid participants'; end;
 begin
  perform private.start_live_location('00000000-0000-4000-8000-000000000099',15);
  raise exception 'Unknown target accepted' using errcode='XX000';
 exception when raise_exception then assert sqlerrm='Recipient unavailable'; end;
 begin
  perform private.start_live_location(a,null);
  raise exception 'Null duration accepted' using errcode='XX000';
 exception when raise_exception then assert sqlerrm='Invalid duration'; end;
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
 -- More than one client page must remain discoverable for revocation.
 insert into public.live_location_shares(sender_id,recipient_id,expires_at)
 select b,c,now()+interval '15 minutes' from generate_series(1,35);
 assert (select count(*)=36 from private.my_active_live_locations() where recipient_id=c), 'Recovery must not truncate at 30';
 assert (select count(*)=36 from public.my_active_live_locations() where recipient_id=c), 'Public recovery wrapper must not truncate';
 perform set_config('request.jwt.claim.sub','',true);
 assert not exists(select 1 from private.my_active_live_locations()), 'Anonymous recovery empty';
 begin
  perform private.start_live_location(c,15);
  raise exception 'Anonymous start accepted' using errcode='XX000';
 exception when raise_exception then assert sqlerrm='Invalid participants'; end;
 end $$;
-- Exercise actual SQL permission failures, not only catalog ACL predicates.
-- All statements are no-ops or use a nonexistent fixture ID if ACLs drift.
set local role anon;
do $anon_denials$
declare statement text;
begin
 perform set_config('request.jwt.claim.sub','',true);
 foreach statement in array array[
  'select id from public.live_location_shares where false',
  'select public.my_active_live_locations()',
  'select public.read_live_location(''00000000-0000-4000-8000-000000000099'')',
  'select public.stop_live_location(''00000000-0000-4000-8000-000000000099'')',
  'select public.update_live_location(''00000000-0000-4000-8000-000000000099'',1,2,3)',
  'select public.start_live_location(''00000000-0000-4000-8000-000000000099'',15)',
  'select private.my_active_live_locations()',
  'select private.purge_expired_live_locations()'
 ] loop
  begin
   execute statement;
   raise exception 'Anonymous SQL unexpectedly executed: %', statement using errcode='XX000';
  exception when insufficient_privilege then null;
  end;
 end loop;
end $anon_denials$;
reset role;
set local role authenticated;
do $app_denials$
declare statement text;
begin
 foreach statement in array array[
  'select latitude from public.live_location_shares where false',
  'insert into public.live_location_shares(sender_id,recipient_id,expires_at) select null::uuid,null::uuid,now() where false',
  'update public.live_location_shares set latitude=0 where false',
  'delete from public.live_location_shares where false',
  'select private.purge_expired_live_locations()',
  'select private.revoke_gps_on_block()'
 ] loop
  begin
   execute statement;
   raise exception 'Authenticated SQL unexpectedly executed: %', statement using errcode='XX000';
  exception when insufficient_privilege then null;
  end;
 end loop;
 -- The API role alone must not create authority without a valid user claim.
 perform set_config('request.jwt.claim.sub','',true);
 assert not exists(select 1 from public.my_active_live_locations());
 assert not exists(select 1 from public.read_live_location('00000000-0000-4000-8000-000000000013'));
 assert not public.stop_live_location('00000000-0000-4000-8000-000000000013');
 begin
  perform public.start_live_location('00000000-0000-4000-8000-000000000003',15);
  raise exception 'Missing claim accepted for start' using errcode='XX000';
 exception when raise_exception then assert sqlerrm='Invalid participants'; end;
 begin
  perform public.update_live_location('00000000-0000-4000-8000-000000000013',1,2,3);
  raise exception 'Missing claim accepted for update' using errcode='XX000';
 exception when raise_exception then assert sqlerrm='Invalid location'; end;
end $app_denials$;
reset role;
-- Exercise the public wrappers under the actual low-privilege fixture role.
set local role authenticated;
do $$
declare
 a constant uuid := '00000000-0000-4000-8000-000000000001';
 b constant uuid := '00000000-0000-4000-8000-000000000002';
 c constant uuid := '00000000-0000-4000-8000-000000000003';
 x uuid; bad record;
begin
 assert not has_table_privilege(current_user,'public.live_location_shares','SELECT');
 assert not has_table_privilege(current_user,'public.live_location_shares','INSERT');
 assert not has_table_privilege(current_user,'public.live_location_shares','UPDATE');
 assert not has_table_privilege(current_user,'public.live_location_shares','DELETE');
 assert not has_function_privilege(current_user,'private.purge_expired_live_locations()','EXECUTE');
 assert not has_function_privilege('anon','public.read_live_location(uuid)','EXECUTE');
 assert not has_function_privilege('anon','public.start_live_location(uuid,integer)','EXECUTE');
 assert not has_function_privilege('anon','public.update_live_location(uuid,double precision,double precision,double precision)','EXECUTE');
 assert not has_function_privilege('anon','public.stop_live_location(uuid)','EXECUTE');
 assert not has_function_privilege('anon','public.my_active_live_locations()','EXECUTE');
 perform set_config('request.jwt.claim.sub',a::text,true);
 x:=public.start_live_location(b,15);
 assert public.update_live_location(x,48.1,17.1,10);
 -- Invalid samples must raise and must never overwrite the last valid coordinates.
 for bad in select * from (values
 (null::double precision,17.1::double precision,10::double precision),
 (48.1,null,10), (91,17.1,10), (-91,17.1,10), (48.1,181,10),
 (48.1,-181,10), (48.1,17.1,-1), (48.1,17.1,100001),
 ('NaN'::double precision,17.1,10), (48.1,'Infinity'::double precision,10),
 (48.1,17.1,'NaN'::double precision)) as v(lat,lon,accuracy)
 loop
  begin
   perform public.update_live_location(x,bad.lat,bad.lon,bad.accuracy);
   raise exception 'Invalid GPS accepted' using errcode='XX000';
  exception when raise_exception then assert sqlerrm='Invalid location'; end;
 end loop;
 assert exists(select 1 from public.read_live_location(x) where latitude=48.1 and longitude=17.1 and accuracy_m=10), 'Invalid updates must preserve last valid sample';
 assert exists(select 1 from public.read_live_location(x) where latitude=48.1 and longitude=17.1);
 assert exists(select 1 from public.my_active_live_locations() where share_id=x);
 perform set_config('request.jwt.claim.sub',b::text,true);
 assert exists(select 1 from public.read_live_location(x) where latitude=48.1);
 assert not public.update_live_location(x,0,0,10);
 assert not public.stop_live_location(x);
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x);
 perform set_config('request.jwt.claim.sub',c::text,true);
 assert not exists(select 1 from public.read_live_location(x));
 assert not public.update_live_location(x,0,0,10);
 assert not public.stop_live_location(x);
 perform set_config('request.jwt.claim.sub',a::text,true);
 assert public.stop_live_location(x);
 assert not public.stop_live_location(x);
 assert not public.update_live_location(x,0,0,10);
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x);
 perform set_config('request.jwt.claim.sub',b::text,true);
 assert not exists(select 1 from public.read_live_location(x));
 perform set_config('test.stopped_share',x::text,true);
 perform set_config('request.jwt.claim.sub',a::text,true);
 x:=public.start_live_location(b,15);
 assert public.update_live_location(x,48.1,17.1,10);
 perform set_config('test.expired_share',x::text,true);
end $$;
reset role;
-- Force the exact expiry boundary in the disposable fixture, not production.
update public.live_location_shares set expires_at=now() where id=current_setting('test.expired_share')::uuid;
set local role authenticated;
do $$
declare x uuid := current_setting('test.expired_share')::uuid;
begin
 assert not exists(select 1 from public.read_live_location(x)), 'Sender cannot read at expiry';
 assert not public.update_live_location(x,0,0,10), 'Sender cannot update at expiry';
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x), 'Sender cannot recover at expiry';
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 assert not exists(select 1 from public.read_live_location(x)), 'Recipient cannot read at expiry even before cron';
 assert not public.stop_live_location(x), 'Recipient cannot stop expired sender grant';
end $$;
reset role;
do $$
declare x uuid := current_setting('test.stopped_share')::uuid; removed integer; expected integer;
begin
 assert exists(select 1 from public.live_location_shares where id=x and stopped_at is not null and latitude is null and longitude is null and accuracy_m is null);
 select count(*) into expected from public.live_location_shares where stopped_at is not null or expires_at<=now();
 removed:=private.purge_expired_live_locations();
 assert removed=expected and removed>0;
 assert not exists(select 1 from public.live_location_shares where stopped_at is not null or expires_at<=now());
 assert exists(select 1 from public.live_location_shares where stopped_at is null and expires_at>now());
 assert private.purge_expired_live_locations()=0;
end $$;
rollback;
\echo GPS draft PostgreSQL fixture assertions passed

-- Do not expose old snapshot metadata or coordinates on unsupported isolation.

begin isolation level read committed;
set local plpgsql.check_asserts=on;
set local role authenticated;
do $snapshot_test$
declare x constant uuid:='00000000-0000-4000-8000-000000000013';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert exists(select 1 from public.read_live_location(x)), 'Sender read: read committed';
 assert exists(select 1 from public.my_active_live_locations() where share_id=x), 'Sender recovery: read committed';
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 assert exists(select 1 from public.read_live_location(x)), 'Recipient read: read committed';
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x), 'Recipient cannot recover sender grant';
end $snapshot_test$;
rollback;

begin isolation level repeatable read;
set local plpgsql.check_asserts=on;
set local role authenticated;
do $snapshot_test$
declare x constant uuid:='00000000-0000-4000-8000-000000000013';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not exists(select 1 from public.read_live_location(x)), 'Sender read: repeatable read';
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x), 'Sender recovery: repeatable read';
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 assert not exists(select 1 from public.read_live_location(x)), 'Recipient read: repeatable read';
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x), 'Recipient cannot recover sender grant';
end $snapshot_test$;
rollback;

begin isolation level serializable;
set local plpgsql.check_asserts=on;
set local role authenticated;
do $snapshot_test$
declare x constant uuid:='00000000-0000-4000-8000-000000000013';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not exists(select 1 from public.read_live_location(x)), 'Sender read: serializable';
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x), 'Sender recovery: serializable';
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 assert not exists(select 1 from public.read_live_location(x)), 'Recipient read: serializable';
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x), 'Recipient cannot recover sender grant';
end $snapshot_test$;
rollback;
