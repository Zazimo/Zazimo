-- DRAFT ONLY. Apply after the stacked cover and upload gateway migrations.
-- Ordinary viewers must use the read gateway: Storage SELECT also permits
-- direct signed URL creation with a caller-chosen expiry.
-- Owners retain direct access to their own bytes for retirement/deletion;
-- their ability to distribute their own original image is not revocable.
begin;
create policy event_cover_viewer_read_gateway on storage.objects as restrictive
  for select to authenticated using (
    bucket_id <> 'event-cover-photos' or exists (
      select 1 from public.events e
      where e.id::text = (storage.foldername(objects.name))[1]
        and e.group_id is null
        and e.organizer_id = (select auth.uid())
    )
  );
-- Guests have no events-table grant; keep their restrictive expression independent.
create policy event_cover_guest_read_denied on storage.objects as restrictive
  for select to anon using (bucket_id <> 'event-cover-photos');
commit;
