-- Disposable PostgreSQL on loopback only. No Supabase project or Storage API.
\set ON_ERROR_STOP on
select (current_database()='zazimo_profile_test' and :'HOST'='127.0.0.1'
    and current_user='postgres' and to_regnamespace('auth') is null
    and to_regnamespace('private') is null and to_regnamespace('storage') is null
    and to_regclass('public.profiles') is null
    and (select count(*)=3 from pg_roles where rolname in ('anon','authenticated','service_role'))) as isolated \gset
select 1/(:'isolated'::boolean::int) as guarded;
create schema auth;
create function auth.uid() returns uuid language sql stable set search_path = '' as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
create schema storage;
grant usage on schema auth,storage to authenticated;
grant execute on function auth.uid() to authenticated;
create table public.profiles (id uuid primary key,avatar_path text,visible boolean default true);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),bucket_id text not null,name text not null,
  owner_id text default auth.uid()::text,metadata jsonb,archived_at timestamptz,
  is_delete_marker boolean default false,is_versioned boolean default false,
  unique(bucket_id,name)
);
alter table public.profiles enable row level security;
alter table storage.objects enable row level security;
grant select on public.profiles to authenticated;
grant select,insert,update,delete on storage.objects to authenticated;
-- A permissive old read policy must not expose the private avatar bucket.
grant usage on schema storage to anon;
grant select on storage.objects to anon;
create policy legacy_guest_read on storage.objects for select to anon using (true);
create policy visible_profiles on public.profiles for select to authenticated
  using (visible or id=auth.uid());
create policy current_avatar on storage.objects for select to authenticated
  using (bucket_id='avatars' and exists (select from public.profiles p where p.avatar_path=objects.name));
create policy avatar_insert on storage.objects for insert to authenticated
  with check (bucket_id='avatars' and split_part(name,'/',1)=auth.uid()::text);
create policy avatar_update on storage.objects for update to authenticated
  using (bucket_id='avatars' and split_part(name,'/',1)=auth.uid()::text)
  with check (bucket_id='avatars' and split_part(name,'/',1)=auth.uid()::text);
create policy avatar_delete on storage.objects for delete to authenticated
  using (bucket_id='avatars' and split_part(name,'/',1)=auth.uid()::text);
create policy other_bucket on storage.objects for all to authenticated
  using (bucket_id='events') with check (bucket_id='events');

-- No billing in this disposable database. Only the test administrator may
-- grant an entitlement, and each user may read only their own row.
create table public.premium_entitlements(user_id uuid primary key,valid_until timestamptz not null);
alter table public.premium_entitlements enable row level security;
revoke all on public.premium_entitlements from public,anon,authenticated;
grant select on public.premium_entitlements to authenticated;
create policy entitlement_own on public.premium_entitlements for select to authenticated
  using (user_id=(select auth.uid()));
\ir ../../supabase/chat-photos/profile-photo-limit.sql
grant usage on schema private to authenticated;

\set owner 11111111-1111-4111-8111-111111111111
\set other 22222222-2222-4222-8222-222222222222
insert into public.premium_entitlements values (:'owner',now()+interval '1 day');
insert into public.profiles(id,avatar_path) values
  (:'owner',:'owner'||'/avatar-1700000000001.jpg'),(:'other',null);
insert into storage.objects(bucket_id,name,archived_at,is_delete_marker,is_versioned) values
  ('avatars',:'owner'||'/archive.jpg',now(),false,true),
  ('avatars',:'owner'||'/removed.jpg',null,true,true);
-- The administrator seeds pre-reservation legacy names. Real clients below
-- must use a reserved name for each new photo.
insert into storage.objects(bucket_id,name,owner_id,is_versioned)
  select 'avatars',:'owner'||'/avatar-'||(1700000000000+n)||'.jpg',:'owner',n=1
  from generate_series(1,50) n;

begin;
set local role anon;
do $guest$
begin
  if has_function_privilege('anon','public.my_profile_photo_limit()','execute')
    or has_function_privilege('anon','public.reserve_profile_photo()','execute')
    or has_function_privilege('anon','public.my_profile_photos()','execute')
    or exists(select from storage.objects where bucket_id='avatars')
    then raise exception 'Anonymous profile photo access'; end if;
  begin
    perform public.reserve_profile_photo();
    raise exception 'Guest reserved a photo';
  exception when insufficient_privilege then null;
  end;
end $guest$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',:'owner',true);
do $owner$
declare
  folder text := auth.uid()::text || '/';
  active text := folder || 'avatar-1700000000001.jpg';
  old_photo text := folder || 'avatar-1700000000002.jpg';
  reserved_path text;
  next_path text;
begin
  if (select count(*) from public.my_profile_photos())<>50
    or (select count(*) from public.my_profile_photos() where is_current)<>1
    or not exists(select from public.my_profile_photos() where path=active and is_current)
    or exists(select from public.my_profile_photos() where path=old_photo and is_current is distinct from false)
    then raise exception 'Incorrect private list, version handling or current flag'; end if;
  begin
    perform public.reserve_profile_photo();
    raise exception 'Reserved a 51st photo';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'profile_photo_limit' then raise; end if;
  end;
  begin
    insert into storage.objects(bucket_id,name) values('avatars',folder||'subfolder/legacy.png');
    raise exception 'Allowed a 51st photo';
  exception when insufficient_privilege then null;
  end;
  update storage.objects set metadata='{"updated":true}' where bucket_id='avatars' and name=active;
  if found then raise exception 'Updated an existing avatar directly'; end if;
  begin
    insert into storage.objects(bucket_id,name) values('avatars',old_photo)
      on conflict(bucket_id,name) do update set metadata='{"replaced":true}';
    raise exception 'Replaced an existing avatar at capacity';
  exception when insufficient_privilege then null;
    when sqlstate 'P0001' then
      if sqlerrm<>'profile_photo_limit' then raise; end if;
  end;
  delete from storage.objects where bucket_id='avatars' and name=active;
  if found then raise exception 'Deleted the active avatar'; end if;
  -- The broad permissive second-bucket policy makes both sides of a
  -- cross-bucket move possible unless the restrictive policy rejects it.
  insert into storage.objects(bucket_id,name) values('events',folder||'event.jpg');
  update storage.objects set name='renamed.jpg' where bucket_id='events';
  if not found then raise exception 'Other bucket UPDATE changed'; end if;
  begin
    update storage.objects set bucket_id='avatars',name=folder||'moved.jpg' where bucket_id='events';
    raise exception 'Moved an object into a full folder';
  exception when insufficient_privilege then null;
  end;
  update storage.objects set bucket_id='events' where bucket_id='avatars' and name=active;
  if found then raise exception 'Moved the active avatar out of its bucket'; end if;
  update storage.objects set name=folder||'renamed.jpg' where bucket_id='avatars' and name=active;
  if found then raise exception 'Renamed the active avatar'; end if;
  delete from storage.objects where bucket_id='events' and name='renamed.jpg';
  if not found then raise exception 'Other bucket DELETE changed'; end if;
  delete from storage.objects where bucket_id='avatars' and name=old_photo;
  if not found then raise exception 'Owner could not remove a previous avatar'; end if;
  begin
    insert into storage.objects(bucket_id,name) values('avatars',old_photo);
    raise exception 'Uploaded without a reservation';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects(bucket_id,name) values('avatars',active)
      on conflict(bucket_id,name) do update set metadata='{"replaced":true}';
    raise exception 'Replaced an existing avatar below capacity';
  exception when insufficient_privilege then null;
  end;
  reserved_path:=public.reserve_profile_photo();
  if reserved_path is null or not starts_with(reserved_path,folder)
    or reserved_path !~ '^[^/]+/avatar-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    or public.reserve_profile_photo() is distinct from reserved_path then
    raise exception 'Expected one stable pending name under the owner folder';
  end if;
  insert into storage.objects(bucket_id,name) values('avatars',reserved_path);
  delete from storage.objects where bucket_id='avatars' and name=reserved_path;
  if found then raise exception 'Removed an upload before retiring the reservation'; end if;
  if (select count(*) from public.my_profile_photos())<>50 then raise exception 'Failed to fill freed slot'; end if;
  delete from storage.objects where bucket_id='avatars' and name=reserved_path;
  if not found then raise exception 'Listed previous photo still protected'; end if;
  next_path:=public.reserve_profile_photo();
  if next_path is null or next_path=reserved_path then raise exception 'Reissued a retired path'; end if;
  begin
    insert into storage.objects(bucket_id,name) values('avatars',reserved_path);
    raise exception 'Replayed a stale path against a new reservation';
  exception when insufficient_privilege then null;
  end;
  insert into storage.objects(bucket_id,name) values('avatars',next_path);
  if (select count(*) from public.my_profile_photos())<>50
    or not exists(select from public.my_profile_photos() where path=next_path and not is_current)
    then raise exception 'Released slot could not be reused'; end if;
end $owner$;

select set_config('request.jwt.claim.sub',:'other',true);
do $other$
declare
  folder text := '11111111-1111-4111-8111-111111111111/';
  reserved_path text;
begin
  if exists(select from public.my_profile_photos()) or
    (select count(*) from storage.objects)<>1 or
    not exists(select from storage.objects where name=folder||'avatar-1700000000001.jpg')
    then raise exception 'Current profile visibility or private history changed'; end if;
  begin
    insert into storage.objects(bucket_id,name) values('avatars',folder||'foreign.png');
    raise exception 'Uploaded into another account';
  exception when insufficient_privilege then null;
  end;
  delete from storage.objects where bucket_id='avatars' and name like folder||'%';
  if found then raise exception 'Deleted another profile photo'; end if;
  reserved_path:=public.reserve_profile_photo();
  insert into storage.objects(bucket_id,name) values('avatars',reserved_path);
  if public.reserve_profile_photo() is not distinct from reserved_path
    then raise exception 'Next reservation reused an uploaded name'; end if;
  if (select count(*) from public.my_profile_photos())<>1
    or exists(select from public.my_profile_photos() where is_current is distinct from false)
    then raise exception 'Other profile without a current photo has a wrong quota or list'; end if;
  delete from storage.objects where bucket_id='avatars' and name like auth.uid()::text||'/%';
  if not found then raise exception 'Another reservation kept the previous upload locked'; end if;
end $other$;
-- A Free member has ten places. An expired entitlement gives the same cap.
reset role;
insert into public.premium_entitlements values (:'other',now()-interval '1 minute');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'other',true);
do $free$
declare path text;
begin
  if public.my_profile_photo_limit()<>10 then raise exception 'Expired entitlement'; end if;
  for i in 1..10 loop
    path:=public.reserve_profile_photo();
    insert into storage.objects(bucket_id,name) values('avatars',path);
  end loop;
  if (select count(*) from public.my_profile_photos())<>10 then raise exception '10th rejected'; end if;
  begin
    perform public.reserve_profile_photo();
    raise exception '11th allowed';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'profile_photo_limit' then raise; end if;
  end;
  delete from storage.objects where bucket_id='avatars' and name=path;
  path:=public.reserve_profile_photo();
  insert into storage.objects(bucket_id,name) values('avatars',path);
  if (select count(*) from public.my_profile_photos())<>10 then raise exception 'Free slot not reused'; end if;
end $free$;
reset role;
update public.premium_entitlements set valid_until=now()+interval '1 day' where user_id=:'other';
set local role authenticated;
select public.reserve_profile_photo() as pending_upgrade \gset
select set_config('test.pending_upgrade',:'pending_upgrade',true);
reset role;
delete from public.premium_entitlements where user_id=:'other';
set local role authenticated;
do $downgrade$
declare path text;
begin
  if public.my_profile_photo_limit()<>10 then raise exception 'Free cap'; end if;
  begin
    insert into storage.objects(bucket_id,name) values('avatars',current_setting('test.pending_upgrade'));
    raise exception 'Expired reservation accepted';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.my_profile_photos())<>10 then raise exception 'Lost older photos'; end if;
  delete from storage.objects where bucket_id='avatars' and name like auth.uid()::text||'/%';
end $downgrade$;
reset role;
select set_config('request.jwt.claim.sub',:'owner',true);
update public.premium_entitlements set valid_until=now()-interval '1 day' where user_id=:'owner';
set local role authenticated;
do $over$
begin
  if public.my_profile_photo_limit()<>10 or (select count(*) from public.my_profile_photos())<>50
    then raise exception 'Downgrade discarded Premium photos'; end if;
  begin
    perform public.reserve_profile_photo();
    raise exception 'Allowed an over-limit upload';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'profile_photo_limit' then raise; end if;
  end;
end $over$;
reset role;
update public.premium_entitlements set valid_until=now()+interval '1 day' where user_id=:'owner';
set local role authenticated;
select set_config('request.jwt.claim.sub',:'other',true);
\echo 'Free 10, Premium 50, lapse between reservation and write, deletion and downgrade retention verified.'

reset role;
update public.profiles set visible=false where id=:'owner';
set local role authenticated;
do $hidden$
begin
  if exists(select from storage.objects) then raise exception 'Hidden profile leaked a photo'; end if;
end $hidden$;
reset role;
update public.profiles set visible=true where id=:'owner';
-- Recheck with the older schema and leave exactly 49 files for the race.
delete from storage.objects where archived_at is not null or is_delete_marker;
alter table storage.objects drop column archived_at,drop column is_delete_marker,drop column is_versioned;
set local role authenticated;
select set_config('request.jwt.claim.sub',:'owner',true);
do $legacy$
declare reserved_path text;
begin
  if (select count(*) from public.my_profile_photos())<>50 then raise exception 'Legacy list lost rows'; end if;
  delete from storage.objects where bucket_id='avatars' and name=auth.uid()::text||'/avatar-1700000000003.jpg';
  if (select count(*) from public.my_profile_photos())<>49 then raise exception 'Wrong race setup'; end if;
  begin
    reserved_path:=public.reserve_profile_photo();
    insert into storage.objects(bucket_id,name)
      values('avatars',reserved_path),('avatars',auth.uid()::text||'/second.png');
    raise exception 'Bulk insert exceeded 50 files';
  exception when insufficient_privilege then null;
    when sqlstate 'P0001' then
      if sqlerrm<>'profile_photo_limit' then raise; end if;
  end;
  if (select count(*) from public.my_profile_photos())<>49 then raise exception 'Bulk rollback failed'; end if;
end $legacy$;
commit;
\echo 'Avatar reservations, replay, quota, private history and current photo verified. Owner has 49 photos.'
