-- Draft migration: apply only after staging RLS and Storage API tests.
-- Existing event-attachments remains private and unchanged.
begin;
-- Fail atomically rather than wait indefinitely on a busy staging schema.
set local lock_timeout = '3s';
set local statement_timeout = '30s';
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('event-cover-photos','event-cover-photos',false,5242880,array['image/jpeg'])
on conflict (id) do nothing;
do $$ begin
  if not exists (select 1 from storage.buckets where id='event-cover-photos' and not public and file_size_limit=5242880 and allowed_mime_types=array['image/jpeg']) then
    raise exception 'Unexpected event-cover-photos bucket configuration';
  end if;
end $$;
create table public.event_cover_photos (
  event_id uuid primary key references public.events(id) on delete cascade,
  object_path text not null unique,
  constraint event_cover_path_valid check (
    object_path ~ ('^' || event_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$')
  )
);
alter table public.event_cover_photos enable row level security;
revoke all on public.event_cover_photos from public, anon, authenticated;
grant select,insert,delete on public.event_cover_photos to authenticated;
-- Cover identity is immutable; only its object pointer can be replaced.
grant update (object_path) on public.event_cover_photos to authenticated;
-- Keep the scope/ownership boundaries mandatory even if a future permissive
-- policy is added to this metadata table. The authenticated grant alone is
-- not authorization; all four command-specific restrictive policies apply.
create policy event_cover_member_access on public.event_cover_photos for all to authenticated
  using ((select auth.uid()) is not null) with check ((select auth.uid()) is not null);
-- Supabase anonymous sign-ins also use the authenticated role. Match the
-- Edge gateways: explicit false or an absent legacy claim is permitted;
-- true, null and malformed claim values are not. Keep this restrictive.
create policy event_cover_permanent_member on public.event_cover_photos as restrictive
  for all to authenticated using ((select auth.uid()) is not null and coalesce((select auth.jwt()) -> 'is_anonymous', 'false'::jsonb) = 'false'::jsonb)
  with check ((select auth.uid()) is not null and coalesce((select auth.jwt()) -> 'is_anonymous', 'false'::jsonb) = 'false'::jsonb);
create policy event_cover_guest_metadata_denied on public.event_cover_photos as restrictive
  for all to anon using (false) with check (false);
create policy event_cover_read on public.event_cover_photos as restrictive for select to authenticated using (
  (select auth.uid()) is not null and exists (select 1 from public.events e where e.id=event_id and e.group_id is null)
);
create policy event_cover_insert on public.event_cover_photos as restrictive for insert to authenticated with check (
  exists (select 1 from public.events e where e.id=event_id and e.group_id is null and e.organizer_id=(select auth.uid()))
);
create policy event_cover_update on public.event_cover_photos as restrictive for update to authenticated using (
  exists (select 1 from public.events e where e.id=event_id and e.group_id is null and e.organizer_id=(select auth.uid()))
) with check (
  exists (select 1 from public.events e where e.id=event_id and e.group_id is null and e.organizer_id=(select auth.uid()))
);
create policy event_cover_delete on public.event_cover_photos as restrictive for delete to authenticated using (
  exists (select 1 from public.events e where e.id=event_id and e.group_id is null and e.organizer_id=(select auth.uid()))
);
create policy event_cover_object_read on storage.objects for select to authenticated using (
  bucket_id='event-cover-photos' and exists (
    select 1 from public.events e where e.id::text=(storage.foldername(objects.name))[1]
    and e.group_id is null and (e.organizer_id=(select auth.uid()) or exists (
      select 1 from public.event_cover_photos p where p.event_id=e.id and p.object_path=objects.name
    ))
  )
);
create policy event_cover_object_insert on storage.objects for insert to authenticated with check (
  bucket_id='event-cover-photos' and name ~ '^[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'
  and exists (select 1 from public.events e where e.id::text=(storage.foldername(objects.name))[1] and e.group_id is null and e.organizer_id=(select auth.uid()))
);
create policy event_cover_object_delete on storage.objects for delete to authenticated using (
  bucket_id='event-cover-photos' and exists (
    select 1 from public.events e where e.id::text=(storage.foldername(objects.name))[1] and e.group_id is null and e.organizer_id=(select auth.uid())
  ) and not exists (select 1 from public.event_cover_photos p where p.object_path=objects.name)
);
-- No UPDATE policy: immutable object names, replacement creates a new object.

-- A durable state row serializes publication and retirement of each immutable object path.
-- A retired path must NEVER be reused, even after its bytes have been deleted. This avoids
-- a time-of-check/time-of-use race between Postgres metadata and the separate Storage API.
create schema if not exists private;
create table private.event_cover_path_state (
  object_path text primary key,
  state text not null check (state in ('linked','unlinked','retired'))
);
revoke all on private.event_cover_path_state from public, anon, authenticated, service_role;
alter table private.event_cover_path_state enable row level security;

create function private.event_cover_path_valid(p_path text) returns boolean
language sql immutable set search_path='' as $$
  select coalesce(p_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$',false)
$$;
revoke all on function private.event_cover_path_valid(text) from public, anon, authenticated, service_role;

create function private.event_cover_path_retired(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (select 1 from private.event_cover_path_state s
    where s.object_path=p_path and s.state='retired')
$$;
revoke all on function private.event_cover_path_retired(text) from public, anon, authenticated, service_role;
grant execute on function private.event_cover_path_retired(text) to authenticated;

create function private.event_cover_link() returns trigger
language plpgsql security definer set search_path='' as $$
declare linked boolean;
begin
  -- The outer RLS check can observe an older owner/scope. Lock the
  -- qualifying event row and recheck after concurrent updates; retain the
  -- lock through any registry wait and until publication commits.
  perform 1 from public.events e where e.id=new.event_id
      and e.group_id is null and e.organizer_id=(select auth.uid()) for share;
  if not found then
    raise exception 'Cover publication not permitted' using errcode='42501';
  end if;
  if not private.event_cover_path_valid(new.object_path)
     or split_part(new.object_path,'/',1)<>new.event_id::text then
    raise exception 'Invalid cover path' using errcode='23514';
  end if;
  if tg_op='UPDATE' then
    if new.object_path=old.object_path then return new; end if;
  end if;
  -- UPSERT takes the same row lock as retirement. The conditional update is
  -- rechecked after a conflicting transaction; SERIALIZABLE can instead retry.
  insert into private.event_cover_path_state as s(object_path,state)
    values(new.object_path,'linked')
    on conflict(object_path) do update set state='linked' where s.state='unlinked'
    returning true into linked;
  if not coalesce(linked,false) then
    raise exception 'Cover path unavailable; upload a new file' using errcode='23514';
  end if;
  if not exists(select 1 from storage.objects o
      where o.bucket_id='event-cover-photos' and o.name=new.object_path) then
    raise exception 'Cover object missing; upload a new file' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.event_cover_link() from public, anon, authenticated, service_role;
-- AFTER: skipped ON CONFLICT inserts must never mark an unused path linked.
-- An actual upsert fires the UPDATE trigger once. The registry row lock is
-- still held until commit, so publication and retirement remain serialized.
create trigger event_cover_link_guard after insert or update of object_path
  on public.event_cover_photos for each row execute function private.event_cover_link();

create function private.event_cover_unlink() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if new.object_path=old.object_path then return new; end if;
  end if;
  update private.event_cover_path_state set state='unlinked'
    where object_path=old.object_path and state='linked';
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function private.event_cover_unlink() from public, anon, authenticated, service_role;
create trigger event_cover_unlink_guard after update of object_path or delete
  on public.event_cover_photos for each row execute function private.event_cover_unlink();

create function private.event_cover_try_retire(p_path text) returns boolean
language plpgsql security definer set search_path='' as $$
declare claimed boolean;
begin
  -- Defense in depth: do not claim a currently referenced path. The UPSERT is
  -- still required to close the race with a publication after this snapshot.
  if exists(select 1 from public.event_cover_photos p where p.object_path=p_path) then
    return false;
  end if;
  insert into private.event_cover_path_state as s(object_path,state)
    values(p_path,'retired')
    on conflict(object_path) do update set state='retired' where s.state in ('unlinked','retired')
    returning true into claimed;
  return coalesce(claimed,false);
end $$;
revoke all on function private.event_cover_try_retire(text) from public, anon, authenticated, service_role;

-- Organizer cleanup can retire an already unpublished object immediately.
-- Foreign, malformed and nonexistent paths all return false.
create function public.retire_event_cover(p_path text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if not ((select auth.uid()) is not null and coalesce((select auth.jwt()) -> 'is_anonymous', 'false'::jsonb) = 'false'::jsonb) then return false; end if;
  if not private.event_cover_path_valid(p_path) then return false; end if;
  -- Keep ownership/scope valid through the retirement transaction.
  perform 1 from public.events e where e.id=split_part(p_path,'/',1)::uuid
      and e.group_id is null and e.organizer_id=(select auth.uid()) for share;
  if not found then return false; end if;
  if not exists(select 1 from storage.objects o where o.bucket_id='event-cover-photos'
      and o.name=p_path) then return false; end if;
  return private.event_cover_try_retire(p_path);
end $$;
revoke all on function public.retire_event_cover(text) from public, anon, authenticated, service_role;
grant execute on function public.retire_event_cover(text) to authenticated;

-- The direct owner management path must enforce the same member boundary.
-- Other buckets and the service-only gateway remain unaffected.
create policy event_cover_storage_permanent_member on storage.objects as restrictive
  for all to authenticated using (bucket_id<>'event-cover-photos' or ((select auth.uid()) is not null and coalesce((select auth.jwt()) -> 'is_anonymous', 'false'::jsonb) = 'false'::jsonb))
  with check (bucket_id<>'event-cover-photos' or ((select auth.uid()) is not null and coalesce((select auth.jwt()) -> 'is_anonymous', 'false'::jsonb) = 'false'::jsonb));

-- Restrictive guards apply only to the new bucket, and also protect it if a
-- broader permissive Storage policy is added later. No changes to other buckets.
create policy event_cover_no_retired_upload on storage.objects as restrictive
  for insert to authenticated with check (
    bucket_id<>'event-cover-photos' or not private.event_cover_path_retired(name)
  );
-- Require both ownership and retirement even if a future permissive policy
-- allows DELETE. An unfiltered SQL DELETE need not apply SELECT policies.
create policy event_cover_only_retired_delete on storage.objects as restrictive
  for delete to authenticated using (
    bucket_id<>'event-cover-photos' or (
      private.event_cover_path_retired(name) and exists (
        select 1 from public.events e
        where e.id::text=(storage.foldername(objects.name))[1]
          and e.group_id is null and e.organizer_id=(select auth.uid())
      )
    )
  );
-- Guest restriction is separate: anon has no events-table privilege.
create policy event_cover_guest_delete_denied on storage.objects as restrictive
  for delete to anon using (bucket_id<>'event-cover-photos');

-- Service-only discovery is nonmutating and bounded. Candidates include uploads
-- abandoned before publication and files left after event deletion. Fresh uploads
-- are left alone for at least 24h. Already-retired files are safe to retry.
create function public.event_cover_orphan_candidates(p_limit integer default 50)
returns table(object_path text)
language sql stable security definer set search_path='' as $$
  select o.name from storage.objects o
  left join private.event_cover_path_state s on s.object_path=o.name
  where o.bucket_id='event-cover-photos'
    and private.event_cover_path_valid(o.name)
    and (s.state='retired' or o.created_at <= now()-interval '24 hours')
    and coalesce(s.state,'unlinked')<>'linked'
    and not exists(select 1 from public.event_cover_photos p where p.object_path=o.name)
  order by o.created_at,o.name
  limit least(100,greatest(1,coalesce(p_limit,50)))
$$;
revoke all on function public.event_cover_orphan_candidates(integer) from public, anon, authenticated, service_role;
grant execute on function public.event_cover_orphan_candidates(integer) to service_role;

-- Recheck age, object and ownership-independent linkage; claim exactly one path
-- per transaction. Physical deletion must happen through the Storage API after
-- this RPC commits, not by deleting the storage.objects database row.
create function public.claim_event_cover_orphan(p_path text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if not private.event_cover_path_valid(p_path) then return false; end if;
  if not exists(select 1 from storage.objects o where o.bucket_id='event-cover-photos'
      and o.name=p_path and (o.created_at <= now()-interval '24 hours'
        or private.event_cover_path_retired(p_path))) then return false; end if;
  return private.event_cover_try_retire(p_path);
end $$;
revoke all on function public.claim_event_cover_orphan(text) from public, anon, authenticated, service_role;
grant execute on function public.claim_event_cover_orphan(text) to service_role;

commit;
