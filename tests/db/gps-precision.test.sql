\set ON_ERROR_STOP on
-- Isolated synthetic SQL identities, not real Supabase accounts. Minimal
-- compatibility fixture applying the real PR #11 block revocation migration.
do $$begin
 if current_database()<>'zazimo_precision_test' or to_regnamespace('private') is not null then
 raise exception 'Disposable precision database required'; end if;
end$$;
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
-- Match the deployed identity boundary using only disposable SQL identities.
create table auth.users(id uuid primary key);
insert into auth.users values ('00000000-0000-4000-8000-000000000001'),
 ('00000000-0000-4000-8000-000000000002'),('00000000-0000-4000-8000-000000000003');
create table public.user_blocks(blocker_id uuid,blocked_id uuid);
create table public.live_location_shares(
 id uuid primary key default gen_random_uuid(),
 sender_id uuid not null references auth.users(id) on delete cascade,
 recipient_id uuid not null references auth.users(id) on delete cascade,
 latitude double precision, longitude double precision, accuracy_m double precision,
 updated_at timestamptz, started_at timestamptz not null default now(), expires_at timestamptz not null, stopped_at timestamptz);
alter table public.live_location_shares enable row level security;
create table public.profiles(id uuid primary key);
create table public.premium_entitlements(user_id uuid primary key,valid_until timestamptz not null);
grant usage on schema private,auth to authenticated;
insert into public.live_location_shares(id,sender_id,recipient_id,latitude,longitude,accuracy_m,expires_at) values
 ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',48.123,17.123,5,now()+interval '15 min');
-- Exercise the actual #11 block revocation and stale-read implementation.
\ir gps-client-acl-dependency.sql
-- Model the reviewed hosted authority boundaries before the precision DDL.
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
\ir ../../db/live-location-block-revocation-draft.sql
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
-- Model the existing legacy implementation and deliberately broad ACL.
-- The draft must replace the body and normalize this ACL atomically.
create function private.update_live_location(share uuid,lat double precision,lon double precision,accuracy double precision default null)
returns boolean language sql security definer set search_path='' as $$select false$$;
grant execute on function private.update_live_location(uuid,double precision,double precision,double precision) to public,anon;
grant execute on function private.update_live_location(uuid,double precision,double precision,double precision) to authenticated with grant option;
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

revoke execute on function public.start_live_location(uuid,integer),public.my_active_live_locations(),public.read_live_location(uuid),public.update_live_location(uuid,double precision,double precision,double precision),public.stop_live_location(uuid) from public,anon;
grant execute on function public.start_live_location(uuid,integer),public.my_active_live_locations(),public.read_live_location(uuid),public.update_live_location(uuid,double precision,double precision,double precision),public.stop_live_location(uuid) to authenticated;
-- Legacy stops clear coordinates but may leave a fix timestamp behind.
-- Verify both timestamp-only and exact-coordinate rows are sanitized.
update public.live_location_shares set updated_at=clock_timestamp()
 where id='00000000-0000-4000-8000-000000000010';
insert into public.live_location_shares(id,sender_id,recipient_id,updated_at,expires_at,stopped_at) values
 ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',clock_timestamp(),now()+interval '15 min',clock_timestamp());
\ir ../../supabase/drafts/enforce_live_location_precision.sql
do $legacy_timestamp$
begin
 if (select count(*) from public.live_location_shares
     where id in ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000011')
       and precision_mode='approximate' and precision_revision=0
       and latitude is null and longitude is null and accuracy_m is null and updated_at is null)<>2 then
  raise exception 'Legacy location fix and residual timestamp must both be cleared';
 end if;
 if not exists(select 1 from public.live_location_shares
               where id='00000000-0000-4000-8000-000000000011' and stopped_at is not null) then
  raise exception 'Legacy stopped grant must remain stopped';
 end if;
end $legacy_timestamp$;
-- Remove the extra disposable fixture before the existing single-row assertions.
delete from public.live_location_shares where id='00000000-0000-4000-8000-000000000011';
-- Revision zero is the default state before the sender opts in. Verify the
-- table invariant independently of the public RPC and its role checks.
do $no_implicit_precision$
declare failed_constraint text;
begin
 begin
  update public.live_location_shares set precision_mode='precise'
   where id='00000000-0000-4000-8000-000000000010' and precision_revision=0;
  raise exception 'Precise mode must require a positive consent revision';
 exception when check_violation then
  get stacked diagnostics failed_constraint=constraint_name;
  if failed_constraint is distinct from 'live_location_precision_consent_check' then raise; end if;
 end;
end $no_implicit_precision$;
-- Independently reject timestamp-only active fixes after a consent reset.
do $empty_fix_time$
declare failed_constraint text;
begin
 begin
  update public.live_location_shares set updated_at=clock_timestamp()
   where id='00000000-0000-4000-8000-000000000010';
  raise exception 'Active empty fix retained timestamp';
 exception when check_violation then
  get stacked diagnostics failed_constraint=constraint_name;
  if failed_constraint is distinct from 'live_location_precision_empty_fix_time_check' then raise; end if;
 end;
end $empty_fix_time$;
-- Check the migration's output before any fixture grant can mask a defect.
do $precision_acl_fixture$
declare signature text; routine oid;
begin
 foreach signature in array array[
  'private.update_live_location(uuid,double precision,double precision,double precision)',
  'private.set_live_location_precision(uuid,boolean,bigint)',
  'public.set_live_location_precision(uuid,boolean,bigint)',
  'private.update_live_location_v2(uuid,double precision,double precision,double precision,bigint)',
  'public.update_live_location_v2(uuid,double precision,double precision,double precision,bigint)',
  'private.read_live_location_v2(uuid)',
  'public.read_live_location_v2(uuid)'
 ] loop
  routine:=to_regprocedure(signature);
  assert routine is not null,signature;
  assert (select pg_get_userbyid(proowner)=current_user from pg_proc where oid=routine),signature;
  assert not has_function_privilege('anon',routine,'EXECUTE'),signature;
  assert has_function_privilege('authenticated',routine,'EXECUTE'),signature;
  assert not has_function_privilege('authenticated',routine,'EXECUTE WITH GRANT OPTION'),signature;
 end loop;
 assert not has_function_privilege('anon','private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint)','EXECUTE');
 assert not has_function_privilege('authenticated','private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint)','EXECUTE');
end $precision_acl_fixture$;
-- The reviewed public wrapper was installed before migration.
revoke all on function private.update_live_location(uuid,double precision,double precision,double precision),
 public.update_live_location(uuid,double precision,double precision,double precision) from public,anon,authenticated;
grant execute on function private.update_live_location(uuid,double precision,double precision,double precision),
 public.update_live_location(uuid,double precision,double precision,double precision) to authenticated;
\ir ../../supabase/drafts/test_approximate_location_1km.sql
begin;
set local plpgsql.check_asserts=on;
do $$
declare a record; b record; bad double precision;
begin
 assert (select latitude is null and longitude is null and accuracy_m is null and precision_mode='approximate' from public.live_location_shares), 'Legacy exact fix cleared';
 select * into a from private.approximate_location_1km(0,180);
 select * into b from private.approximate_location_1km(0,-180);
 assert a.latitude=b.latitude and a.longitude=b.longitude,'Dateline canonical';
 select * into a from private.approximate_location_1km(90,0);
 select * into b from private.approximate_location_1km(90,180);
 assert a.latitude=b.latitude and a.longitude=b.longitude,'Pole canonical';
 foreach bad in array array['NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision] loop
  begin
   perform private.approximate_location_1km(bad,0);
   raise exception 'Invalid coordinate accepted' using errcode='XX000';
  exception when raise_exception then assert sqlerrm='Invalid coordinates'; end;
 end loop;
 assert not has_function_privilege('anon','public.set_live_location_precision(uuid,boolean,bigint)','EXECUTE');
 assert not has_function_privilege('authenticated','private.approximate_location_1km(double precision,double precision)','EXECUTE');
end$$;
-- Authenticate by fixture claim; RPC owner executes guarded write.
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 assert private.update_live_location(x,48.137154,11.576124,5);
 assert (select latitude<>48.137154 and longitude<>11.576124 and accuracy_m=1000 from public.live_location_shares);
 assert public.set_live_location_precision(x,true,0);
 assert (select latitude is null and longitude is null and accuracy_m is null and updated_at is null and precision_mode='precise' from public.live_location_shares);
 assert not private.update_live_location(x,48.137154,11.576124,5), 'Legacy precise sample forbidden';
 assert not public.update_live_location_v2(x,48.137154,11.576124,5,0), 'Stale sample forbidden';
 assert public.update_live_location_v2(x,48.137154,11.576124,5,1);
 assert (select latitude=48.137154 and longitude=11.576124 and accuracy_m=5 from public.live_location_shares);
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 assert not public.set_live_location_precision(x,false,1);
 assert not private.update_live_location(x,0,0,1);
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 assert not public.set_live_location_precision(x,true,1);
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert public.set_live_location_precision(x,false,1);
 assert (select latitude is null and longitude is null and accuracy_m is null and updated_at is null and precision_mode='approximate' and precision_revision=2 from public.live_location_shares);
 assert not public.set_live_location_precision(x,true,0), 'Delayed original opt-in cannot undo downgrade';
 assert not public.update_live_location_v2(x,48.137154,11.576124,5,1), 'Old precise sample must be refused';
 assert private.update_live_location(x,48.137154,11.576124,1234);
 assert (select accuracy_m=1000 from public.live_location_shares);
 assert public.set_live_location_precision(x,false,2);
 assert (select latitude is not null and precision_revision=3 from public.live_location_shares);
 assert not public.set_live_location_precision(x,true,2), 'No-op downgrade invalidates older enable';
 insert into public.user_blocks values ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001');
 assert not public.set_live_location_precision(x,true,3);
 assert not private.update_live_location(x,0,0,1);
 delete from public.user_blocks;
 assert not public.set_live_location_precision(x,true,3);
 assert (select stopped_at is not null and latitude is null and longitude is null and accuracy_m is null from public.live_location_shares), 'Block/unblock permanently clears precise coordinates';
 -- Synthetic reactivation for expiry tests only: clear the legacy stop timestamp.
 update public.live_location_shares set stopped_at=null,expires_at=now(),updated_at=null;
 assert not public.set_live_location_precision(x,true,3);
 assert not private.update_live_location(x,0,0,1);
end$$;
set local role authenticated;
do $$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 assert not has_table_privilege(current_user,'public.live_location_shares','SELECT');
 assert not has_function_privilege('anon','public.read_live_location_v2(uuid)','EXECUTE');
 assert not exists(select 1 from public.read_live_location_v2(x)), 'Expired grant hidden from sender';
end$$;
reset role;
update public.live_location_shares set expires_at=now()+interval '15 min',stopped_at=null;
set local role authenticated;
do $$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not public.update_live_location_v2(x,49,12,4,null), 'NULL revision rejected by public v2';
 assert not private.update_live_location_v2(x,49,12,4,null), 'NULL revision rejected by private v2';
 begin
  perform private.write_live_location_fix(x,49,12,4,null);
  raise exception 'Internal GPS writer unexpectedly callable';
 exception when insufficient_privilege then null; end;
 assert (select latitude is null from public.read_live_location_v2(x)), 'Rejected NULL revision must not create a fix';
 assert public.set_live_location_precision(x,true,3);
 assert (select precision_mode='precise' and precision_revision=4 and latitude is null from public.read_live_location_v2(x));
 assert public.update_live_location_v2(x,48.137154,11.576124,5,4);
 assert not public.update_live_location_v2(x,48.137154,11.576124,5,3);
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 assert (select precision_mode='precise' from public.read_live_location_v2(x));
 assert not public.set_live_location_precision(x,false,4);
 assert not public.update_live_location(x,0,0,1);
 assert not public.update_live_location_v2(x,0,0,1,4);
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 assert not exists(select 1 from public.read_live_location_v2(x));
 assert not public.update_live_location(x,0,0,1);
 perform set_config('request.jwt.claim.sub','',true);
 assert not exists(select 1 from public.read_live_location_v2(x));
end$$;
reset role;
rollback;

-- Establish a fresh exact fix using only the isolated fixture, then prove the
-- v2 wrapper cannot bypass the legacy read's isolation guard.
UPDATE public.live_location_shares SET precision_mode='precise',precision_revision=1,
 latitude=48.137154,longitude=11.576124,accuracy_m=5,updated_at=clock_timestamp(),
 expires_at=clock_timestamp()+interval '15 minutes',stopped_at=NULL
 WHERE id='00000000-0000-4000-8000-000000000010';

begin isolation level read committed;
set local plpgsql.check_asserts=on;
set local role authenticated;
do $snapshot_test$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert exists(select 1 from public.read_live_location_v2(x) where latitude=48.137154 and longitude=11.576124), 'Sender precision read: read committed';
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 assert exists(select 1 from public.read_live_location_v2(x) where latitude=48.137154 and longitude=11.576124), 'Recipient precision read: read committed';
 assert exists(select 1 from public.read_live_location_v2(x)), 'Precision metadata: read committed';
end $snapshot_test$;
rollback;

begin isolation level repeatable read;
set local plpgsql.check_asserts=on;
set local role authenticated;
do $snapshot_test$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not exists(select 1 from public.read_live_location_v2(x)), 'Sender precision read: repeatable read';
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 assert not exists(select 1 from public.read_live_location_v2(x)), 'Recipient precision read: repeatable read';
 assert not exists(select 1 from public.read_live_location_v2(x)), 'Precision metadata: repeatable read';
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not public.set_live_location_precision(x,false,1), 'Refuse downgrade: repeatable read';
 assert not public.update_live_location_v2(x,49,12,4,1), 'Refuse precise write: repeatable read';
end $snapshot_test$;
reset role;
do $unchanged$
begin
 assert (select precision_mode='precise' and precision_revision=1 and latitude=48.137154 and longitude=11.576124 and accuracy_m=5 from public.live_location_shares), 'Precise state unchanged: repeatable read';
end $unchanged$;
-- Exercise the approximate path too, including the original RPC signature.
update public.live_location_shares set precision_mode='approximate',precision_revision=2,
 latitude=null,longitude=null,accuracy_m=null,updated_at=null;
set local role authenticated;
do $snapshot_write$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not public.set_live_location_precision(x,true,2), 'Refuse opt-in: repeatable read';
 assert not public.update_live_location(x,49,12,4), 'Refuse legacy approximate write: repeatable read';
 assert not public.update_live_location_v2(x,49,12,4,2), 'Refuse v2 approximate write: repeatable read';
end $snapshot_write$;
reset role;
do $unchanged$
begin
 assert (select precision_mode='approximate' and precision_revision=2 and latitude is null and longitude is null and accuracy_m is null and updated_at is null from public.live_location_shares), 'Approximate state unchanged: repeatable read';
end $unchanged$;
rollback;

begin isolation level serializable;
set local plpgsql.check_asserts=on;
set local role authenticated;
do $snapshot_test$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not exists(select 1 from public.read_live_location_v2(x)), 'Sender precision read: serializable';
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 assert not exists(select 1 from public.read_live_location_v2(x)), 'Recipient precision read: serializable';
 assert not exists(select 1 from public.read_live_location_v2(x)), 'Precision metadata: serializable';
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not public.set_live_location_precision(x,false,1), 'Refuse downgrade: serializable';
 assert not public.update_live_location_v2(x,49,12,4,1), 'Refuse precise write: serializable';
end $snapshot_test$;
reset role;
do $unchanged$
begin
 assert (select precision_mode='precise' and precision_revision=1 and latitude=48.137154 and longitude=11.576124 and accuracy_m=5 from public.live_location_shares), 'Precise state unchanged: serializable';
end $unchanged$;
-- Exercise the approximate path too, including the original RPC signature.
update public.live_location_shares set precision_mode='approximate',precision_revision=2,
 latitude=null,longitude=null,accuracy_m=null,updated_at=null;
set local role authenticated;
do $snapshot_write$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not public.set_live_location_precision(x,true,2), 'Refuse opt-in: serializable';
 assert not public.update_live_location(x,49,12,4), 'Refuse legacy approximate write: serializable';
 assert not public.update_live_location_v2(x,49,12,4,2), 'Refuse v2 approximate write: serializable';
end $snapshot_write$;
reset role;
do $unchanged$
begin
 assert (select precision_mode='approximate' and precision_revision=2 and latitude is null and longitude is null and accuracy_m is null and updated_at is null from public.live_location_shares), 'Approximate state unchanged: serializable';
end $unchanged$;
rollback;

-- PostgreSQL treats READ UNCOMMITTED as READ COMMITTED; preserve that
-- supported path and prove the guard does not break legitimate consent.
begin isolation level read uncommitted;
set local plpgsql.check_asserts=on;
set local role authenticated;
do $supported$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert public.set_live_location_precision(x,false,1), 'Supported downgrade';
 assert public.update_live_location(x,48.137154,11.576124,5), 'Supported legacy approximate write';
 assert public.set_live_location_precision(x,true,2), 'Supported opt-in';
 assert public.update_live_location_v2(x,48.137154,11.576124,5,3), 'Supported precise write';
end $supported$;
rollback;

-- GPS_ACCOUNT_DELETION_CASCADE: exercise the installed precision RPCs after
-- actual FK cascades, not only the migration's catalog rejection tests.
-- Existing synthetic SQL identities only; roll every fixture change back.
begin;
set local plpgsql.check_asserts=on;
update public.live_location_shares set precision_mode='precise',precision_revision=1,
 latitude=48.137154,longitude=11.576124,accuracy_m=5,updated_at=clock_timestamp(),
 expires_at=clock_timestamp()+interval '15 minutes',stopped_at=null
 where id='00000000-0000-4000-8000-000000000010';
insert into public.live_location_shares
 (id,sender_id,recipient_id,precision_mode,precision_revision,latitude,longitude,accuracy_m,updated_at,expires_at)
 values
 ('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','precise',1,48,11,5,clock_timestamp(),clock_timestamp()+interval '15 minutes'),
 ('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','precise',1,49,12,5,clock_timestamp(),clock_timestamp()+interval '15 minutes');
savepoint before_sender_delete;
delete from auth.users where id='00000000-0000-4000-8000-000000000001';
do $cascade$
begin
 assert not exists(select 1 from public.live_location_shares
  where sender_id='00000000-0000-4000-8000-000000000001'
     or recipient_id='00000000-0000-4000-8000-000000000001'), 'Sender deletion must physically remove both directions of location grants';
 assert exists(select 1 from public.live_location_shares where id='00000000-0000-4000-8000-000000000020' and latitude=48), 'Unrelated exact grant must survive sender deletion';
end $cascade$;
set local role authenticated;
do $after_delete$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 -- A JWT issued before account deletion can still contain the deleted ID.
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not exists(select 1 from public.read_live_location(x));
 assert not exists(select 1 from public.read_live_location_v2(x));
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x);
 assert not public.update_live_location(x,48,11,5);
 assert not public.update_live_location_v2(x,48,11,5,1);
 assert not public.set_live_location_precision(x,false,1);
 assert not public.stop_live_location(x);
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 assert not exists(select 1 from public.read_live_location(x));
 assert not exists(select 1 from public.read_live_location_v2(x));
 assert exists(select 1 from public.read_live_location_v2('00000000-0000-4000-8000-000000000020') where latitude=48);
end $after_delete$;
reset role;
rollback to savepoint before_sender_delete;
delete from auth.users where id='00000000-0000-4000-8000-000000000002';
do $cascade$
begin
 assert not exists(select 1 from public.live_location_shares
  where sender_id='00000000-0000-4000-8000-000000000002'
     or recipient_id='00000000-0000-4000-8000-000000000002'), 'Recipient deletion must physically remove both directions of location grants';
 assert exists(select 1 from public.live_location_shares where id='00000000-0000-4000-8000-000000000021' and latitude=49), 'Unrelated exact grant must survive recipient deletion';
end $cascade$;
set local role authenticated;
do $after_delete$
declare x constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 assert not exists(select 1 from public.read_live_location(x));
 assert not exists(select 1 from public.read_live_location_v2(x));
 assert not exists(select 1 from public.my_active_live_locations());
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 assert not exists(select 1 from public.read_live_location(x));
 assert not exists(select 1 from public.read_live_location_v2(x));
 assert not exists(select 1 from public.my_active_live_locations() where share_id=x);
 assert not public.update_live_location(x,48,11,5);
 assert not public.update_live_location_v2(x,48,11,5,1);
 assert not public.set_live_location_precision(x,false,1);
 assert not public.stop_live_location(x);
 assert exists(select 1 from public.read_live_location_v2('00000000-0000-4000-8000-000000000021') where latitude=49);
end $after_delete$;
reset role;
rollback;
do $rollback_check$
begin
 assert (select count(*) from auth.users)=3;
 assert not exists(select 1 from public.live_location_shares where id in
 ('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000021'));
end $rollback_check$;
\echo PASS: sender and recipient account cascades remove exact grants and deny stale-identity RPCs
