\set ON_ERROR_STOP on
-- Disposable local database only; no hosted users.
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $uid$
 select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$uid$;
grant usage on schema auth to authenticated;
create table public.community_groups(id uuid primary key default gen_random_uuid(),owner_id uuid not null,name text not null,city text not null default '',description text not null default '',created_at timestamptz not null default now(),latitude double precision,longitude double precision,check((latitude is null and longitude is null) or (latitude between -90 and 90 and longitude between -180 and 180)));
alter table public.community_groups enable row level security;
create policy groups_read on public.community_groups for select to authenticated using(true);
create policy groups_create on public.community_groups for insert to authenticated with check(owner_id=(select auth.uid() as uid));
create policy group_owner_update_settings on public.community_groups for update to authenticated using(owner_id=(select auth.uid() as uid)) with check(owner_id=(select auth.uid() as uid));
grant select on public.community_groups to authenticated;
grant insert(owner_id,name,city,description),update(name,city,description) on public.community_groups to authenticated;
-- Represents the existing quota trigger; not a reimplementation of the hosted quota.
create function private.enforce_group_limit() returns trigger language plpgsql security definer set search_path='' as $quota$
begin
 if (select count(*) from public.community_groups where owner_id=new.owner_id)>=2 then raise exception 'Fixture group limit';end if;
 return new;
end
$quota$;
create trigger enforce_group_limit before insert on public.community_groups for each row execute function private.enforce_group_limit();
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $baseline$
begin
 begin
  insert into public.community_groups(owner_id,name,city,latitude,longitude) values(auth.uid(),'Baseline','City',48,11);
  raise exception 'Baseline permission failure not reproduced';
 exception when insufficient_privilege then null;end;
end
$baseline$;
reset role;
\ir ../../supabase/drafts/group_city_coordinate_columns.sql
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $invalid$
begin
 begin
  insert into public.community_groups(owner_id,name,city,latitude) values(auth.uid(),'Half pair','City',48);
  raise exception 'Half pair accepted';
 exception when check_violation then null;end;
 begin
  insert into public.community_groups(owner_id,name,city,latitude,longitude) values(auth.uid(),'No city','',48,11);
  raise exception 'No city accepted';
 exception when check_violation then null;end;
 begin
  insert into public.community_groups(owner_id,name,city,latitude,longitude) values(auth.uid(),'NaN','City','NaN',11);
  raise exception 'NaN accepted';
 exception when check_violation then null;end;
 begin
  insert into public.community_groups(owner_id,name,city,latitude,longitude) values('00000000-0000-4000-8000-000000000002','Foreign','City',48,11);
  raise exception 'Foreign owner accepted';
 exception when insufficient_privilege then null;end;
end
$invalid$;
insert into public.community_groups(owner_id,name,city,latitude,longitude) values(auth.uid(),'Located','City',48,11);
insert into public.community_groups(owner_id,name,city) values(auth.uid(),'Unlocated','');
do $quota$
begin
 begin
  insert into public.community_groups(owner_id,name,city,latitude,longitude) values(auth.uid(),'Third','City',48,11);
  raise exception 'Third group accepted';
 exception when raise_exception then if sqlerrm<>'Fixture group limit' then raise;end if;end;
 begin
  update public.community_groups set owner_id='00000000-0000-4000-8000-000000000002' where name='Located';
  raise exception 'Owner reassignment accepted';
 exception when insufficient_privilege then null;end;
 begin
  update public.community_groups set latitude=null where name='Located';
  raise exception 'Half pair update accepted';
 exception when check_violation then null;end;
end
$quota$;
update public.community_groups set city='New city' where name='Located';
do $legacy$
begin
 if not exists(select 1 from public.community_groups where name='Located' and city='New city' and latitude is null and longitude is null) then raise exception 'Legacy edit left stale coordinates';end if;
end
$legacy$;
update public.community_groups set city='Another city',latitude=49,longitude=12 where name='Located';
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $foreign$
declare n integer;
begin
 update public.community_groups set city='Hijack',latitude=50,longitude=13 where name='Located';
 get diagnostics n=row_count;
 if n<>0 then raise exception 'Foreign owner changed coordinates';end if;
end
$foreign$;
reset role;
do $final$
begin
 if not exists(select 1 from public.community_groups where name='Located' and city='Another city' and latitude=49 and longitude=12) then raise exception 'Valid coordinates lost';end if;
 if pg_catalog.has_any_column_privilege('anon','public.community_groups','INSERT,UPDATE') or pg_catalog.has_column_privilege('authenticated','public.community_groups','id','INSERT,UPDATE') or pg_catalog.has_column_privilege('authenticated','public.community_groups','created_at','INSERT,UPDATE') or pg_catalog.has_function_privilege('authenticated','private.clear_stale_group_city_coordinates()','EXECUTE') then raise exception 'Unrelated privileges widened';end if;
end
$final$;
