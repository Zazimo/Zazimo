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

\ir ../../supabase/chat-photos/profile-photo-limit.sql

\set owner 11111111-1111-4111-8111-111111111111
\set other 22222222-2222-4222-8222-222222222222
insert into public.profiles(id,avatar_path) values
  (:'owner',:'owner'||'/avatar-1700000000001.jpg'),(:'other',null);
insert into storage.objects(bucket_id,name,archived_at,is_delete_marker,is_versioned) values
  ('avatars',:'owner'||'/archive.jpg',now(),false,true),
  ('avatars',:'owner'||'/removed.jpg',null,true,true);

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',:'owner',true);
insert into storage.objects(bucket_id,name,is_versioned)
  select 'avatars',auth.uid()::text||'/avatar-'||(1700000000000+n)||'.jpg',n=1
  from generate_series(1,50) n;
do $owner$
declare
  folder text := auth.uid()::text || '/';
  active text := folder || 'avatar-1700000000001.jpg';
  old_photo text := folder || 'avatar-1700000000002.jpg';
begin
  if has_function_privilege('anon','public.my_profile_photos()','execute')
    or (select count(*) from public.my_profile_photos())<>50
    or (select count(*) from public.my_profile_photos() where is_current)<>1
    or not exists(select from public.my_profile_photos() where path=active and is_current)
    or exists(select from public.my_profile_photos() where path=old_photo and is_current is distinct from false)
    then raise exception 'Incorrect private list, version handling or current flag'; end if;
  begin
    insert into storage.objects(bucket_id,name) values('avatars',folder||'subfolder/legacy.png');
    raise exception 'Allowed a 51st photo';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'profile_photo_limit' then raise; end if;
  end;
  update storage.objects set metadata='{"updated":true}' where bucket_id='avatars' and name=active;
  if not found then raise exception 'Could not update the current name at capacity'; end if;
  insert into storage.objects(bucket_id,name) values('avatars',old_photo)
    on conflict(bucket_id,name) do update set metadata='{"replaced":true}';
  if not found then raise exception 'Could not replace the same name at capacity'; end if;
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
  begin
    update storage.objects set bucket_id='events' where bucket_id='avatars' and name=active;
    raise exception 'Moved the active avatar out of its bucket';
  exception when insufficient_privilege then null;
  end;
  begin
    update storage.objects set name=folder||'renamed.jpg' where bucket_id='avatars' and name=active;
    raise exception 'Renamed the active avatar';
  exception when insufficient_privilege then null;
  end;
  delete from storage.objects where bucket_id='events' and name='renamed.jpg';
  if not found then raise exception 'Other bucket DELETE changed'; end if;
  delete from storage.objects where bucket_id='avatars' and name=old_photo;
  if not found then raise exception 'Owner could not remove a previous avatar'; end if;
  insert into storage.objects(bucket_id,name) values('avatars',folder||'avatar-1700000000051.webp');
  if (select count(*) from public.my_profile_photos())<>50
    then raise exception 'Released slot could not be reused'; end if;
end $owner$;

select set_config('request.jwt.claim.sub',:'other',true);
do $other$
declare
  folder text := '11111111-1111-4111-8111-111111111111/';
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
  insert into storage.objects(bucket_id,name) values('avatars',auth.uid()::text||'/avatar-1700000000001.png');
  if (select count(*) from public.my_profile_photos())<>1
    or exists(select from public.my_profile_photos() where is_current is distinct from false)
    then raise exception 'Other profile without a current photo has a wrong quota or list'; end if;
  delete from storage.objects where bucket_id='avatars' and name like auth.uid()::text||'/%';
end $other$;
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
delete from storage.objects where bucket_id='avatars' and name=auth.uid()::text||'/avatar-1700000000051.webp';
do $legacy$
begin
  if (select count(*) from public.my_profile_photos())<>49 then raise exception 'Wrong race setup'; end if;
  begin
    insert into storage.objects(bucket_id,name)
      values('avatars',auth.uid()::text||'/first.png'),('avatars',auth.uid()::text||'/second.png');
    raise exception 'Bulk insert exceeded 50 files';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'profile_photo_limit' then raise; end if;
  end;
  if (select count(*) from public.my_profile_photos())<>49 then raise exception 'Bulk rollback failed'; end if;
end $legacy$;
commit;
\echo 'Profile photo quota, history and current avatar checks passed. Owner has 49 photos.'
