\set ON_ERROR_STOP on
-- Isolated synthetic SQL identities, not real Supabase accounts. Minimal
-- compatibility fixture; PR #11's actual ACL and revocation tests remain required.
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
create table public.user_blocks(blocker_id uuid,blocked_id uuid);
create table public.live_location_shares(
 id uuid primary key default gen_random_uuid(), sender_id uuid not null, recipient_id uuid not null,
 latitude double precision, longitude double precision, accuracy_m double precision,
 updated_at timestamptz, expires_at timestamptz not null, stopped_at timestamptz);
alter table public.live_location_shares enable row level security;
create function private.revoke_gps_on_block() returns trigger language plpgsql as $$
begin
 update public.live_location_shares set stopped_at=now(),latitude=null,longitude=null,accuracy_m=null
 where (sender_id=new.blocker_id and recipient_id=new.blocked_id) or (sender_id=new.blocked_id and recipient_id=new.blocker_id);
 return new;
end$$;
create trigger revoke_gps_on_block after insert on public.user_blocks for each row execute function private.revoke_gps_on_block();
grant usage on schema private,auth to authenticated;
insert into public.live_location_shares(id,sender_id,recipient_id,latitude,longitude,accuracy_m,expires_at) values
 ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',48.123,17.123,5,now()+interval '15 min');
-- Compatible read fixture: the real PR #11 also masks stale fixes.
create function private.read_live_location(share uuid)
returns table(latitude double precision,longitude double precision,accuracy_m double precision,updated_at timestamptz,expires_at timestamptz)
language sql stable security definer set search_path='' as $$
 select s.latitude,s.longitude,s.accuracy_m,s.updated_at,s.expires_at
 from public.live_location_shares s where s.id=share and auth.uid() in(s.sender_id,s.recipient_id)
 and s.stopped_at is null and s.expires_at>now()
 and not exists(select 1 from public.user_blocks b where (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id) or (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id))
$$;
revoke all on function private.read_live_location(uuid) from public,anon,authenticated;
\ir ../../supabase/drafts/approximate_location_1km.sql
\ir ../../supabase/drafts/enforce_live_location_precision.sql
-- Mimic the existing public invoker RPC and its actual client grants.
create function public.update_live_location(share uuid,lat double precision,lon double precision,accuracy double precision default null)
returns boolean language sql set search_path='' as $$select private.update_live_location(share,lat,lon,accuracy)$$;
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
 assert (select latitude is null and precision_mode='precise' from public.live_location_shares);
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
 assert (select latitude is null and longitude is null and accuracy_m is null and precision_mode='approximate' and precision_revision=2 from public.live_location_shares);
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
 update public.live_location_shares set stopped_at=null,expires_at=now();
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
