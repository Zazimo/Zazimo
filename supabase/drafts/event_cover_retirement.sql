-- DRAFT ONLY: apply after event_cover_photos.sql, on isolated staging first.
-- The registry makes retirement terminal and serializes publication with cleanup.
-- Never delete storage.objects rows directly: delete claimed paths via Storage API.
begin;
create schema if not exists private;
lock table public.event_cover_photos in share row exclusive mode;
create table private.event_cover_lifecycle (
  object_path text primary key,
  state text not null check (state in ('published','retired')),
  retired_at timestamptz,
  constraint event_cover_lifecycle_state_valid check ((state='retired')=(retired_at is not null))
);
revoke all on private.event_cover_lifecycle from public, anon, authenticated, service_role;
insert into private.event_cover_lifecycle(object_path,state)
select object_path,'published' from public.event_cover_photos;

-- This trigger is reached only after metadata row authorization. No elevated
-- client-facing write API is added. A primary-key conflict with a cleanup
-- claim aborts publication rather than creating a broken cover.
create function private.event_cover_track_lifecycle()
returns trigger language plpgsql security definer set search_path = '' as $lifecycle$
begin
  if tg_op='UPDATE' then
    if new.object_path=old.object_path then return null; end if;
  end if;
  if tg_op in ('INSERT','UPDATE') then
    insert into private.event_cover_lifecycle(object_path,state)
    values (new.object_path,'published') on conflict(object_path) do nothing;
    if not found then
      raise exception using errcode='23514', message='Cover object path is no longer publishable';
    end if;
  end if;
  if tg_op in ('DELETE','UPDATE') then
    update private.event_cover_lifecycle
    set state='retired',retired_at=pg_catalog.now()
    where object_path=old.object_path and state='published';
    if not found then
      raise exception using errcode='23514', message='Cover lifecycle is inconsistent';
    end if;
  end if;
  return null;
end;
$lifecycle$;
revoke all on function private.event_cover_track_lifecycle() from public, anon, authenticated, service_role;
create trigger event_cover_track_lifecycle
after insert or update of object_path or delete on public.event_cover_photos
for each row execute function private.event_cover_track_lifecycle();

-- The helper cannot disclose another organizer's retired paths. The original
-- storage policy still requires ownership and a non-group event.
create function private.event_cover_owned_retired(candidate text)
returns boolean language sql stable security definer set search_path = '' as $owned$
  select exists (
    select 1 from private.event_cover_lifecycle l
    join public.events e on e.id::text=pg_catalog.split_part(l.object_path,'/',1)
    where l.object_path=candidate and l.state='retired'
      and e.organizer_id=(select auth.uid()) and e.group_id is null
  );
$owned$;
revoke all on function private.event_cover_owned_retired(text) from public, anon, authenticated, service_role;
grant execute on function private.event_cover_owned_retired(text) to authenticated;

alter policy event_cover_object_insert on storage.objects with check (
  bucket_id='event-cover-photos'
  and name ~ '^[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'
  and exists (select 1 from public.events e where e.id::text=(storage.foldername(objects.name))[1]
    and e.group_id is null and e.organizer_id=(select auth.uid()))
  and not private.event_cover_owned_retired(name)
);
alter policy event_cover_object_delete on storage.objects using (
  bucket_id='event-cover-photos'
  and exists (select 1 from public.events e where e.id::text=(storage.foldername(objects.name))[1]
    and e.group_id is null and e.organizer_id=(select auth.uid()))
  and private.event_cover_owned_retired(name)
  and not exists (select 1 from public.event_cover_photos p where p.object_path=objects.name)
);

-- Service-role-only bounded claim. Published paths cannot transition here.
-- Existing retired files can be retried immediately. Unregistered objects
-- receive a 24h grace period. A concurrent publisher and this claim contend
-- on the same unique key, so only one can make its transition.
-- The caller must delete only returned paths via the Storage API after commit.
create function public.claim_event_cover_cleanup(batch_limit integer default 50)
returns table(path text) language sql volatile security definer set search_path = '' as $claim$
  with candidates as (
    select o.name
    from storage.objects o
    left join private.event_cover_lifecycle l on l.object_path=o.name
    where o.bucket_id='event-cover-photos'
      and o.name ~ '^[0-9a-f-]{36}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'
      and (l.state='retired' or (l.state is null and o.created_at < pg_catalog.now()-interval '24 hours'))
    order by o.created_at nulls last,o.name
    limit greatest(1,least(coalesce(batch_limit,50),100))
  )
  insert into private.event_cover_lifecycle as lifecycle(object_path,state,retired_at)
  select name,'retired',pg_catalog.now() from candidates order by name
  on conflict(object_path) do update set state='retired'
    where lifecycle.state='retired'
  returning lifecycle.object_path;
$claim$;
revoke all on function public.claim_event_cover_cleanup(integer) from public, anon, authenticated, service_role;
grant execute on function public.claim_event_cover_cleanup(integer) to service_role;
commit;
