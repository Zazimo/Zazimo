-- Additive policies for the private avatars bucket. The existing own-folder
-- write policies and visibility checks on the current profile remain in force.
-- This migration never mutates Storage rows or installs Storage triggers.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
do $check$
begin
  -- Public object downloads bypass RLS. A blank local fixture creates the
  -- private bucket through Storage after installing these policies.
  if to_regclass('storage.buckets') is not null then
    if exists(select from storage.buckets where id='avatars' and public is not false) then
      raise exception 'Make the avatars bucket private through Storage before installation';
    end if;
  end if;
  if not exists (select from pg_catalog.pg_class
      where oid='storage.objects'::regclass and relrowsecurity)
    or pg_catalog.row_security_active('storage.objects'::regclass) then
    raise exception 'An unfiltered quota reader and Storage RLS are required';
  end if;
end $check$;
create schema if not exists private;

-- Storage can authorize a request before the bytes arrive. Give concurrent
-- requests one server-selected name. Object uniqueness protects the slot
-- across those two transactions. Never issue an arbitrary second pending name.
create table private.pending_profile_photos(
  user_id uuid primary key references public.profiles(id) on delete cascade,
  object_name text not null unique
);
alter table private.pending_profile_photos enable row level security;
revoke all on private.pending_profile_photos from public,anon,authenticated,service_role;

create function private.lock_profile_photos(actor uuid) returns void
language plpgsql volatile security invoker set search_path = '' as $lock$
begin
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'Profile photo writes require READ COMMITTED';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('avatars/'||actor::text||'/',0));
end $lock$;
revoke all on function private.lock_profile_photos(uuid) from public,anon,authenticated,service_role;

-- Only the private reservation is consumed. Storage owns all object rows.
-- A lost reply can be recovered by listing the library or reserving again.
create function private.finish_profile_photo() returns void
language plpgsql volatile security definer set search_path = '' set row_security = off as $finish$
declare actor uuid:=auth.uid();
begin
  if actor is null then raise exception 'Login required' using errcode='42501'; end if;
  perform private.lock_profile_photos(actor);
  delete from private.pending_profile_photos r
    where r.user_id=actor and exists(select from storage.objects o
      where o.bucket_id='avatars' and o.name=r.object_name);
end $finish$;

-- Only the signed-in member's server-maintained entitlement counts. Read it
-- again inside the upload policy, even for an already reserved object name.
do $entitlement$
begin
  if not has_table_privilege('authenticated','public.premium_entitlements','SELECT')
     or has_any_column_privilege('authenticated','public.premium_entitlements','INSERT,UPDATE')
     or has_any_column_privilege('anon','public.premium_entitlements','INSERT,UPDATE')
     or has_table_privilege('authenticated','public.premium_entitlements','DELETE,TRUNCATE')
     or has_table_privilege('anon','public.premium_entitlements','DELETE,TRUNCATE') then
    raise exception 'Photo limits require read-only member entitlements';
  end if;
end $entitlement$;
create function public.my_profile_photo_limit() returns integer
language sql stable security invoker set search_path = '' as $limit$
  select case when exists (
    select from public.premium_entitlements e
    where e.user_id=(select auth.uid()) and e.valid_until>statement_timestamp()
  ) then 50 else 10 end
$limit$;
revoke all on function public.my_profile_photo_limit() from public,anon,authenticated,service_role;
grant execute on function public.my_profile_photo_limit() to authenticated;

create function private.require_photo_space(actor uuid) returns void
language plpgsql volatile security invoker set search_path = '' as $space$
begin
  if exists(select from (select distinct o.name from storage.objects o
      where o.bucket_id='avatars' and o.name like actor::text || '/%'
        and to_jsonb(o)->>'archived_at' is null
        and (to_jsonb(o)->>'is_delete_marker')::boolean is not true
      offset (public.my_profile_photo_limit()-1) limit 1) full_library) then
    raise exception 'profile_photo_limit' using errcode='P0001';
  end if;
end $space$;
revoke all on function private.require_photo_space(uuid) from public,anon,authenticated,service_role;

create function private.reserve_profile_photo() returns text
language plpgsql volatile security definer set search_path = '' set row_security = off as $reserve$
declare actor uuid:=auth.uid(); pending text; suspended boolean;
begin
  if actor is null or not exists(select from public.profiles where id=actor) then
    raise exception 'Profile unavailable' using errcode='42501';
  end if;
  if to_regprocedure('private.account_is_suspended()') is not null then
    select private.account_is_suspended() into suspended;
    if suspended is not false then raise exception 'Profile unavailable' using errcode='42501'; end if;
  end if;
  perform private.finish_profile_photo();
  perform private.require_photo_space(actor);
  select object_name into pending from private.pending_profile_photos where user_id=actor;
  if pending is null then
    pending:=actor::text||'/avatar-'||gen_random_uuid()::text;
    insert into private.pending_profile_photos(user_id,object_name) values(actor,pending);
  end if;
  return pending;
end $reserve$;
create function public.reserve_profile_photo() returns text
language sql volatile security invoker set search_path = '' as $$ select private.reserve_profile_photo() $$;

create function private.profile_photo_write(target_name text) returns boolean
language plpgsql volatile security definer set search_path = '' set row_security = off as $quota$
declare actor uuid:=auth.uid();
begin
  if actor is null or not coalesce(starts_with(target_name,actor::text||'/'),false) then return false; end if;
  perform private.lock_profile_photos(actor);
  -- Keep expected Storage denials as RLS denials. Raising the reservation
  -- RPC's P0001 from this policy can surface as an internal HTTP error.
  if not exists(select from private.pending_profile_photos
      where user_id=actor and object_name=target_name)
    or exists(select from storage.objects where bucket_id='avatars' and name=target_name)
    then return false; end if;
  perform private.require_photo_space(actor);
  return true;
exception when sqlstate 'P0001' then
  if sqlerrm='profile_photo_limit' then return false; end if;
  raise;
end $quota$;
create function private.profile_photo_pending(target_name text) returns boolean
language sql stable security definer set search_path = '' set row_security = off as $pending$
  select exists(select from private.pending_profile_photos
    where user_id=auth.uid() and object_name=target_name)
$pending$;
revoke all on function private.reserve_profile_photo(),public.reserve_profile_photo(),
  private.finish_profile_photo(),private.profile_photo_write(text),private.profile_photo_pending(text)
  from public,anon,authenticated,service_role;
grant execute on function private.reserve_profile_photo(),public.reserve_profile_photo(),
  private.finish_profile_photo(),private.profile_photo_write(text),private.profile_photo_pending(text)
  to authenticated;

create policy profile_photo_limit_insert on storage.objects as restrictive
  for insert to authenticated with check (
    case when bucket_id='avatars' then private.profile_photo_write(name) else true end);
-- Photos are immutable. Replacements receive a fresh name, so earlier signed
-- URLs cannot silently show a different image once an older file is removed.
create policy profile_photo_limit_update on storage.objects as restrictive
  for update to authenticated using (bucket_id is distinct from 'avatars')
  with check (bucket_id is distinct from 'avatars');
create policy profile_photo_keep_pending on storage.objects as restrictive
  for delete to authenticated using (bucket_id is distinct from 'avatars' or not private.profile_photo_pending(name));
create policy profile_photo_keep_current on storage.objects as restrictive
  for delete to authenticated using (bucket_id is distinct from 'avatars' or (
    starts_with(name,(select auth.uid())::text || '/') and not exists (
      select from public.profiles p where p.id=(select auth.uid()) and p.avatar_path=objects.name)));

-- Add access to one's own history only. A pointer on a different profile
-- must never make another account's older file visible.
create policy profile_photo_no_guests on storage.objects as restrictive
  for select to anon using (bucket_id is distinct from 'avatars');
create policy profile_photo_history_owner on storage.objects for select to authenticated
  using (bucket_id='avatars' and starts_with(name,(select auth.uid())::text || '/'));
create policy profile_photo_history_private on storage.objects as restrictive
  for select to authenticated using (bucket_id is distinct from 'avatars' or (
    to_jsonb(objects)->>'archived_at' is null
    and (to_jsonb(objects)->>'is_delete_marker')::boolean is not true
    and (starts_with(name,(select auth.uid())::text || '/') or exists (
      select from public.profiles p where p.avatar_path=objects.name
        and starts_with(objects.name,p.id::text || '/')))));

create function public.my_profile_photos()
returns table(path text,is_current boolean)
language plpgsql volatile security invoker set search_path = '' as $list$
begin
  perform private.finish_profile_photo();
  return query select distinct o.name,coalesce(o.name=p.avatar_path,false)
    from storage.objects o left join public.profiles p on p.id=(select auth.uid())
    where o.bucket_id='avatars' and o.name like (select auth.uid())::text || '/%'
      and to_jsonb(o)->>'archived_at' is null
      and (to_jsonb(o)->>'is_delete_marker')::boolean is not true
    order by 2 desc,1 desc;
end $list$;
revoke all on function public.my_profile_photos() from public,anon,authenticated,service_role;
grant execute on function public.my_profile_photos() to authenticated;
notify pgrst,'reload schema';
commit;
