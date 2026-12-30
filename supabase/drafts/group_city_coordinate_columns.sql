-- Draft only; group city coordinates are public to authenticated members,
-- not private member locations or live GPS. Review before hosted rollout.
begin;
set local lock_timeout='3s';
set local statement_timeout='15s';
lock table public.community_groups in share row exclusive mode nowait;
do $guard$
begin
 if not exists(select 1 from pg_catalog.pg_class where oid='public.community_groups'::regclass and relrowsecurity)
 or (select count(*) from pg_catalog.pg_policies where schemaname='public' and tablename='community_groups' and cmd in ('ALL','INSERT','UPDATE'))<>2
 or not exists(select 1 from pg_catalog.pg_policies where schemaname='public' and tablename='community_groups' and policyname='groups_create' and cmd='INSERT' and roles='{authenticated}'::name[] and permissive='PERMISSIVE' and qual is null and regexp_replace(with_check,'[[:space:]]','','g')='(owner_id=(SELECTauth.uid()ASuid))')
 or not exists(select 1 from pg_catalog.pg_policies where schemaname='public' and tablename='community_groups' and policyname='group_owner_update_settings' and cmd='UPDATE' and roles='{authenticated}'::name[] and permissive='PERMISSIVE' and regexp_replace(qual,'[[:space:]]','','g')='(owner_id=(SELECTauth.uid()ASuid))' and regexp_replace(with_check,'[[:space:]]','','g')='(owner_id=(SELECTauth.uid()ASuid))') then
  raise exception 'Unexpected group ownership policies';
 end if;
 if not exists(select 1 from pg_catalog.pg_trigger where tgrelid='public.community_groups'::regclass and tgname='enforce_group_limit' and tgfoid='private.enforce_group_limit()'::regprocedure and tgtype=7 and tgenabled='O' and not tgisinternal)
 or pg_catalog.has_table_privilege('authenticated','public.community_groups','INSERT,UPDATE,TRUNCATE,TRIGGER')
 or pg_catalog.has_any_column_privilege('anon','public.community_groups','INSERT,UPDATE')
 or pg_catalog.has_column_privilege('authenticated','public.community_groups','id','INSERT,UPDATE')
 or pg_catalog.has_column_privilege('authenticated','public.community_groups','owner_id','UPDATE')
 or pg_catalog.has_column_privilege('authenticated','public.community_groups','created_at','INSERT,UPDATE') then
  raise exception 'Unexpected group quota or client privileges';
 end if;
 if exists(select 1 from public.community_groups where not ((latitude is null and longitude is null) or (latitude is not null and longitude is not null and btrim(city)<>'' and latitude between -90 and 90 and longitude between -180 and 180))) then
  raise exception 'Existing invalid city coordinate pair; review without rewriting rows';
 end if;
end
$guard$;
-- The existing CHECK permits UNKNOWN. Require a complete pair explicitly.
alter table public.community_groups add constraint community_groups_city_geo_pair_v2
 check ((latitude is null and longitude is null) or (latitude is not null and longitude is not null and btrim(city)<>'' and latitude between -90 and 90 and longitude between -180 and 180)) not valid;
alter table public.community_groups validate constraint community_groups_city_geo_pair_v2;
create function private.clear_stale_group_city_coordinates()
 returns trigger language plpgsql security invoker set search_path to ''
as $clear$
begin
 if new.city is distinct from old.city and new.latitude is not distinct from old.latitude and new.longitude is not distinct from old.longitude then
  new.latitude:=null;new.longitude:=null;
 end if;
 return new;
end
$clear$;
revoke all on function private.clear_stale_group_city_coordinates() from public,anon,authenticated;
create trigger clear_stale_group_city_coordinates before update of city on public.community_groups
 for each row execute function private.clear_stale_group_city_coordinates();
grant insert(latitude,longitude),update(latitude,longitude) on public.community_groups to authenticated;
commit;
