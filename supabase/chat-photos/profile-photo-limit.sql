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

-- A new path consumes a slot even if its name differs from the app's usual
-- <uid>/avatar-<timestamp>.jpg, .png or .webp. Only live names count. JSON
-- extraction also works on older Storage installations without versioning.
create function private.profile_photo_write(target_bucket text, target_name text, prior_id uuid)
returns boolean language plpgsql volatile security definer
set search_path = '' set row_security = off as $quota$
declare
  folder text := auth.uid()::text || '/';
  occupied bigint;
  replacing boolean;
begin
  -- UPDATE must not turn a non-avatar into an avatar, rename an avatar,
  -- or move the current photo out from under profiles.avatar_path.
  if target_bucket is distinct from 'avatars' then
    return not exists (select from storage.objects o where o.id=prior_id
      and o.bucket_id='avatars' and starts_with(o.name,folder));
  end if;
  if folder is null or not coalesce(starts_with(target_name,folder),false) then
    return false;
  end if;
  if prior_id is not null and not exists (select from storage.objects o
      where o.id=prior_id and o.bucket_id='avatars' and o.name=target_name) then
    return false;
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Profile photo writes require READ COMMITTED';
  end if;
  -- Keep the lock and count in separate statements. VOLATILE obtains a
  -- fresh snapshot here after any concurrent uploader has committed.
  perform pg_advisory_xact_lock(hashtextextended('avatars/' || folder,0));
  select count(distinct o.name),bool_or(o.name=target_name) into occupied,replacing
    from storage.objects o
    where o.bucket_id='avatars' and o.name like folder || '%'
      and to_jsonb(o)->>'archived_at' is null
      and (to_jsonb(o)->>'is_delete_marker')::boolean is not true;
  if occupied>=50 and not coalesce(replacing,false) then
    raise exception using errcode='P0001',message='profile_photo_limit';
  end if;
  return true;
end $quota$;
revoke all on function private.profile_photo_write(text,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.profile_photo_write(text,text,uuid) to authenticated;

create policy profile_photo_limit_insert on storage.objects as restrictive
  for insert to authenticated with check (
    case when bucket_id='avatars' then private.profile_photo_write(bucket_id,name,null)
      else true end);
create policy profile_photo_limit_update on storage.objects as restrictive
  for update to authenticated
  using (bucket_id is distinct from 'avatars' or starts_with(name,(select auth.uid())::text || '/'))
  with check (private.profile_photo_write(bucket_id,name,id));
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
language sql stable security invoker set search_path = '' as $list$
  select distinct o.name,coalesce(o.name=p.avatar_path,false)
    from storage.objects o left join public.profiles p on p.id=(select auth.uid())
    where o.bucket_id='avatars' and o.name like (select auth.uid())::text || '/%'
      and to_jsonb(o)->>'archived_at' is null
      and (to_jsonb(o)->>'is_delete_marker')::boolean is not true
    order by 2 desc,1 desc
$list$;
revoke all on function public.my_profile_photos() from public,anon,authenticated,service_role;
grant execute on function public.my_profile_photos() to authenticated;
notify pgrst,'reload schema';
commit;
