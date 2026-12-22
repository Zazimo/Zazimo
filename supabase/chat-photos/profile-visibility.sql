-- Apply once after profile-photo-limit.sql. The existing profiles table stays
-- the RLS-filtered directory, including its block rules. No rows are backfilled.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
do $check$
begin
  if to_regclass('storage.buckets') is not null then
    if exists(select from storage.buckets where id='avatars' and public is not false) then
      raise exception 'Private avatar storage required for hidden profile photos';
    end if;
  end if;
  if (select count(*) from pg_catalog.pg_class where relrowsecurity and
      oid in ('public.profiles'::regclass,'storage.objects'::regclass))<>2
    or not has_schema_privilege('authenticated','private','USAGE')
    or not exists(select from pg_catalog.pg_policy where polrelid='storage.objects'::regclass
      and polname='profile_photo_history_private' and not polpermissive and polcmd='r') then
    raise exception 'Profile and private avatar policies required';
  end if;
end $check$;

-- A permissive policy or SELECT grant left by an earlier release must not
-- expose the member directory to signed-out requests.
create policy profile_directory_deny_anon on public.profiles as restrictive
  for select to anon using (false);

-- Only hidden originals are retained here. Revealing a field clears its copy.
create table private.profile_details (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  hidden_fields text[] not null default '{}',
  revision bigint not null default 0 check (revision>=0),
  display_name text, city text, bio text, interests text[], avatar_path text
);
alter table private.profile_details enable row level security;
revoke all on private.profile_details from public,anon,authenticated,service_role;

-- Selecting and removing a photo take the same transaction lock used by the
-- upload quota. Read the object or current pointer *after* obtaining the lock.
create function private.lock_profile_photos(actor uuid) returns void
language plpgsql volatile security invoker set search_path = '' as $lock$
begin
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'Profile photo writes require READ COMMITTED';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('avatars/'||actor::text||'/',0));
end $lock$;
revoke all on function private.lock_profile_photos(uuid) from public,anon,authenticated,service_role;

create function private.require_profile_photo(actor uuid,path text) returns void
language plpgsql volatile security invoker set search_path = '' as $photo$
begin
  perform private.lock_profile_photos(actor);
  if path is null or length(path)>1024 or not starts_with(path,actor::text||'/')
    or path ~ '(^|/)([.]{1,2}|)(/|$)' or path ~ '[[:cntrl:]]' or strpos(path,chr(92))>0
    or not exists(select from storage.objects o where o.bucket_id='avatars' and o.name=path
      and coalesce(to_jsonb(o)->>'owner_id',actor::text)=actor::text
      and to_jsonb(o)->>'archived_at' is null
      and (to_jsonb(o)->>'is_delete_marker')::boolean is not true) then
    raise exception 'Invalid profile photo' using errcode='42501';
  end if;
end $photo$;
revoke all on function private.require_profile_photo(uuid,text) from public,anon,authenticated,service_role;

-- The directory is safe even for an old direct upsert. Profile writes already
-- hold the row lock. Read the current flags after any concurrent editor commits.
create function private.guard_profile_projection() returns trigger
language plpgsql volatile security definer set search_path = '' set row_security = off as $guard$
declare
  hidden text[];
  alias_name text := 'ZAZIMO '||right(new.id::text,8);
begin
  if nullif(btrim(new.display_name),'') is null then new.display_name:=alias_name; end if;
  if tg_op='UPDATE' then
    select hidden_fields into hidden from private.profile_details where user_id=old.id;
    if new.id is distinct from old.id
      or ('display_name'=any(hidden) and new.display_name is distinct from alias_name)
      or ('city'=any(hidden) and new.city is not null)
      or ('bio'=any(hidden) and new.bio is not null)
      or ('interests'=any(hidden) and new.interests is distinct from '{}'::text[])
      or ('avatar_path'=any(hidden) and new.avatar_path is not null) then
      raise exception 'Protected profile field' using errcode='42501';
    end if;
    -- A direct edit, including an old client's avatar upsert, also invalidates
    -- any open form or photo picker based on the previous revision.
    if (new.display_name,new.city,new.bio,new.interests,new.avatar_path) is distinct from
       (old.display_name,old.city,old.bio,old.interests,old.avatar_path) then
      insert into private.profile_details as d(user_id,revision) values(old.id,1)
        on conflict(user_id) do update set revision=d.revision+1;
    end if;
  end if;
  return new;
end $guard$;
revoke all on function private.guard_profile_projection() from public,anon,authenticated,service_role;
create trigger guard_profile_projection before insert or update on public.profiles
  for each row execute function private.guard_profile_projection();

-- Check the final pointer after RLS and conflict resolution. A legacy upsert
-- must lock its profile row before taking the shared avatar lock, just like
-- choose_profile_photo. Rejected inserts cannot probe another user's folder.
create function private.check_profile_photo_pointer() returns trigger
language plpgsql volatile security definer set search_path = '' set row_security = off as $pointer$
begin
  if new.avatar_path is not null and (tg_op='INSERT' or new.avatar_path is distinct from old.avatar_path) then
    perform private.require_profile_photo(new.id,new.avatar_path);
  end if;
  return new;
end $pointer$;
revoke all on function private.check_profile_photo_pointer() from public,anon,authenticated,service_role;
create trigger check_profile_photo_pointer after insert or update on public.profiles
  for each row execute function private.check_profile_photo_pointer();

-- Replace only an existing signup hook. The invitation-only chat fixture has
-- no such hook and must not automatically enroll new Auth users.
do $signup$
begin
  if to_regprocedure('public.create_user_profile()') is not null then
    create or replace function public.create_user_profile() returns trigger
    language plpgsql security definer set search_path = '' as $new_user$
    declare label text;
    begin
      if tg_table_schema<>'auth' or tg_table_name<>'users' or tg_op<>'INSERT' then
        raise exception 'Unexpected signup source' using errcode='42501';
      end if;
      if jsonb_typeof(new.raw_user_meta_data->'display_name')='string' then
        label:=btrim(new.raw_user_meta_data->>'display_name');
      end if;
      if label like '%@%' or length(label)>80 then label:=null; end if;
      insert into public.profiles(id,display_name) values(new.id,label) on conflict(id) do nothing;
      return new;
    end $new_user$;
    revoke all on function public.create_user_profile() from public,anon,authenticated,service_role;
  end if;
end $signup$;

-- The caller never supplies a profile ID. Use a single snapshot for both
-- halves of an owner's profile, including when a field is being hidden.
create function private.my_profile_details() returns jsonb
language plpgsql stable security definer set search_path = '' set row_security = off as $read$
declare actor uuid:=auth.uid(); result jsonb;
begin
  if actor is null then raise exception 'Login required' using errcode='42501'; end if;
  select jsonb_build_object(
    'id',p.id,'created_at',p.created_at,'revision',coalesce(d.revision,0),
    'hidden_fields',coalesce(d.hidden_fields,'{}'::text[]),
    'display_name',case when 'display_name'=any(d.hidden_fields) then d.display_name else p.display_name end,
    'city',case when 'city'=any(d.hidden_fields) then d.city else p.city end,
    'bio',case when 'bio'=any(d.hidden_fields) then d.bio else p.bio end,
    'interests',case when 'interests'=any(d.hidden_fields) then d.interests else p.interests end,
    'avatar_path',case when 'avatar_path'=any(d.hidden_fields) then d.avatar_path else p.avatar_path end
  ) into result from public.profiles p left join private.profile_details d on d.user_id=p.id
    where p.id=actor;
  if not found then raise exception 'Profile unavailable' using errcode='42501'; end if;
  return result;
end $read$;

create function private.lock_my_profile() returns uuid
language plpgsql volatile security invoker set search_path = '' as $owner$
declare actor uuid:=auth.uid(); suspended boolean;
begin
  if actor is null then raise exception 'Login required' using errcode='42501'; end if;
  perform from public.profiles where id=actor for update;
  if not found then raise exception 'Profile unavailable' using errcode='42501'; end if;
  if to_regprocedure('private.account_is_suspended()') is not null then
    select private.account_is_suspended() into suspended;
    if suspended is not false then raise exception 'Profile unavailable' using errcode='42501'; end if;
  end if;
  return actor;
end $owner$;
revoke all on function private.lock_my_profile() from public,anon,authenticated,service_role;

create function private.save_profile_details(p_display_name text,p_city text,p_bio text,
    p_interests text[],p_hidden_fields text[],p_revision bigint) returns jsonb
language plpgsql volatile security definer set search_path = '' set row_security = off as $save$
declare actor uuid; prior jsonb; photo text;
begin
  actor:=private.lock_my_profile();
  prior:=private.my_profile_details();
  if p_revision is distinct from (prior->>'revision')::bigint then
    raise exception 'profile_changed' using errcode='P0001';
  end if;
  if length(p_display_name)>80 or length(p_city)>80 or length(p_bio)>500
    or p_interests is null or array_ndims(p_interests)>1 or cardinality(p_interests)>173
    or exists(select from unnest(p_interests) i where i is null)
    or length(array_to_string(p_interests,','))>3000
    or p_hidden_fields is null or array_ndims(p_hidden_fields)>1
    or cardinality(p_hidden_fields)<>(select count(distinct f) from unnest(p_hidden_fields) f)
    or not (p_hidden_fields <@ array['display_name','city','bio','interests','avatar_path']) then
    raise exception 'Invalid profile details' using errcode='22023';
  end if;
  photo:=prior->>'avatar_path';
  insert into private.profile_details(user_id,hidden_fields,display_name,city,bio,interests,avatar_path)
    values(actor,p_hidden_fields,
      case when 'display_name'=any(p_hidden_fields) then p_display_name end,
      case when 'city'=any(p_hidden_fields) then p_city end,
      case when 'bio'=any(p_hidden_fields) then p_bio end,
      case when 'interests'=any(p_hidden_fields) then p_interests end,
      case when 'avatar_path'=any(p_hidden_fields) then photo end)
    on conflict(user_id) do update set hidden_fields=excluded.hidden_fields,
      display_name=excluded.display_name,city=excluded.city,bio=excluded.bio,
      interests=excluded.interests,avatar_path=excluded.avatar_path;
  update public.profiles set
    display_name=case when not ('display_name'=any(p_hidden_fields)) then p_display_name end,
    city=case when not ('city'=any(p_hidden_fields)) then p_city end,
    bio=case when not ('bio'=any(p_hidden_fields)) then p_bio end,
    interests=case when 'interests'=any(p_hidden_fields) then '{}'::text[] else p_interests end,
    avatar_path=case when not ('avatar_path'=any(p_hidden_fields)) then photo end
    where id=actor;
  -- The trigger advances visible edits. Also advance hidden-only edits once.
  update private.profile_details set revision=p_revision+1 where user_id=actor and revision=p_revision;
  return private.my_profile_details();
end $save$;

create function private.choose_profile_photo(p_path text,p_revision bigint) returns bigint
language plpgsql volatile security definer set search_path = '' set row_security = off as $choose$
declare actor uuid;
begin
  actor:=private.lock_my_profile();
  if p_revision is distinct from (private.my_profile_details()->>'revision')::bigint then
    raise exception 'profile_changed' using errcode='P0001';
  end if;
  perform private.require_profile_photo(actor,p_path);
  insert into private.profile_details(user_id) values(actor) on conflict(user_id) do nothing;
  update private.profile_details set avatar_path=p_path
    where user_id=actor and 'avatar_path'=any(hidden_fields);
  if not found then update public.profiles set avatar_path=p_path where id=actor; end if;
  -- The trigger advanced a changed visible pointer. Cover hidden photos and
  -- reselecting the current photo without counting a visible change twice.
  update private.profile_details set revision=p_revision+1 where user_id=actor and revision=p_revision;
  return p_revision+1;
end $choose$;

create function private.can_remove_profile_photo(p_path text) returns boolean
language plpgsql volatile security definer set search_path = '' set row_security = off as $remove$
declare actor uuid:=auth.uid();
begin
  if actor is null or not starts_with(p_path,actor::text||'/') then return false; end if;
  perform private.lock_profile_photos(actor);
  return not exists(select from public.profiles where id=actor and avatar_path=p_path)
     and not exists(select from private.profile_details where user_id=actor and avatar_path=p_path);
end $remove$;

create function public.my_profile_details() returns jsonb
language sql stable security invoker set search_path = '' as $$ select private.my_profile_details() $$;
create function public.save_profile_details(p_display_name text,p_city text,p_bio text,
    p_interests text[],p_hidden_fields text[],p_revision bigint) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.save_profile_details($1,$2,$3,$4,$5,$6)
$$;
create function public.choose_profile_photo(p_path text,p_revision bigint) returns bigint
language sql volatile security invoker set search_path = '' as $$ select private.choose_profile_photo($1,$2) $$;
revoke all on function private.my_profile_details(),private.choose_profile_photo(text,bigint),
  private.save_profile_details(text,text,text,text[],text[],bigint),private.can_remove_profile_photo(text),
  public.my_profile_details(),public.choose_profile_photo(text,bigint),public.save_profile_details(text,text,text,text[],text[],bigint)
  from public,anon,authenticated,service_role;
grant execute on function private.my_profile_details(),private.choose_profile_photo(text,bigint),
  private.save_profile_details(text,text,text,text[],text[],bigint),private.can_remove_profile_photo(text),
  public.my_profile_details(),public.choose_profile_photo(text,bigint),public.save_profile_details(text,text,text,text[],text[],bigint)
  to authenticated;

-- The original restrictive SELECT policy still uses only public.profiles
-- for other members. Owners retain their own live photo history.
alter policy profile_photo_keep_current on storage.objects using (
  case when bucket_id='avatars' then private.can_remove_profile_photo(name) else true end);
create or replace function public.my_profile_photos()
returns table(path text,is_current boolean)
language sql stable security invoker set search_path = '' as $list$
  select distinct o.name,coalesce(o.name=(select public.my_profile_details()->>'avatar_path'),false)
    from storage.objects o
    where o.bucket_id='avatars' and o.name like (select auth.uid())::text || '/%'
      and to_jsonb(o)->>'archived_at' is null
      and (to_jsonb(o)->>'is_delete_marker')::boolean is not true
    order by 2 desc,1 desc
$list$;
revoke all on function public.my_profile_photos() from public,anon,authenticated,service_role;
grant execute on function public.my_profile_photos() to authenticated;
notify pgrst,'reload schema';
commit;
