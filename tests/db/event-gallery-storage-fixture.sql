-- Disposable fixture only, derived from read-only production catalog policy bodies.
-- Real storage service tables and auth.uid() supplied by local Supabase.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('event-attachments','event-attachments',false,26214400,
 ARRAY['image/jpeg','image/png','image/webp','video/mp4','application/pdf','application/gpx+xml','application/octet-stream','text/xml','application/xml']);
create policy event_attachment_insert on storage.objects for INSERT to authenticated
with check (((bucket_id = 'event-attachments'::text) AND ((storage.foldername(name))[2] = (( SELECT auth.uid() AS uid))::text) AND (EXISTS ( SELECT 1
   FROM events e
  WHERE (((e.id)::text = (storage.foldername(objects.name))[1]) AND ((e.organizer_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
           FROM event_participants p
          WHERE ((p.event_id = e.id) AND (p.user_id = ( SELECT auth.uid() AS uid)))))))))));
create policy event_attachment_read on storage.objects for SELECT to authenticated
using (((bucket_id = 'event-attachments'::text) AND (EXISTS ( SELECT 1
   FROM events e
  WHERE (((e.id)::text = (storage.foldername(objects.name))[1]) AND ((e.organizer_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
           FROM event_participants p
          WHERE ((p.event_id = e.id) AND (p.user_id = ( SELECT auth.uid() AS uid)))))))))));
