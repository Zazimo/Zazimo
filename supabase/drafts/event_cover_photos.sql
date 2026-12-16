-- Draft migration: apply only after staging RLS and Storage API tests.
-- Existing event-attachments remains private and unchanged.
begin;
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
create policy event_cover_read on public.event_cover_photos for select to authenticated using (
  exists (select 1 from public.events e where e.id=event_id and e.group_id is null)
);
create policy event_cover_insert on public.event_cover_photos for insert to authenticated with check (
  exists (select 1 from public.events e where e.id=event_id and e.group_id is null and e.organizer_id=(select auth.uid()))
);
create policy event_cover_update on public.event_cover_photos for update to authenticated using (
  exists (select 1 from public.events e where e.id=event_id and e.group_id is null and e.organizer_id=(select auth.uid()))
) with check (
  exists (select 1 from public.events e where e.id=event_id and e.group_id is null and e.organizer_id=(select auth.uid()))
);
create policy event_cover_delete on public.event_cover_photos for delete to authenticated using (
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
-- Verify publication against an actual object row, with the caller's own RLS.
-- AFTER avoids disclosing object presence to callers whose metadata write is denied.
-- This does not certify image bytes or serialize external Storage API deletion.
create function public.ensure_event_cover_object_exists()
returns trigger language plpgsql security invoker set search_path = '' as $cover_guard$
begin
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id='event-cover-photos' and o.name=new.object_path
  ) then
    raise exception using errcode='23514', message='Cover object must exist before publication';
  end if;
  return null;
end;
$cover_guard$;
revoke all on function public.ensure_event_cover_object_exists() from public, anon, authenticated;
create trigger event_cover_existing_object
after insert or update of object_path on public.event_cover_photos
for each row execute function public.ensure_event_cover_object_exists();
commit;
