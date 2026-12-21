-- Disposable Supabase CLI only. No auth.users records are created.
-- Use local JWT subjects and a minimal event/participant schema. Never deploy.
create table public.events(id uuid primary key, organizer_id uuid not null);
create table public.event_participants(event_id uuid not null,user_id uuid not null,primary key(event_id,user_id));
insert into public.events values ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001');
insert into public.event_participants values ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002');
alter table public.events enable row level security;
alter table public.event_participants enable row level security;
grant select on public.events,public.event_participants to authenticated;
grant select,delete on public.event_participants to service_role;
create policy local_event_read on public.events for select to authenticated using(true);
create policy local_participant_read on public.event_participants for select to authenticated using(true);
insert into storage.buckets(id,name,"public",file_size_limit,allowed_mime_types)
values ('event-attachments','event-attachments',false,26214400,array['image/jpeg','image/png','image/webp','video/mp4','application/pdf','application/gpx+xml','application/octet-stream','text/xml','application/xml']),
       ('attachment-test-control','attachment-test-control',false,26214400,array['image/png']);
-- Reproduce the production policy predicates, then deliberately add broad
-- permissive test policies to exercise the draft's restrictive rules.
create policy event_attachment_insert on storage.objects for insert to authenticated
with check (bucket_id='event-attachments'
 and (storage.foldername(name))[2]=(select auth.uid())::text
 and exists (select 1 from public.events e
  where e.id::text=(storage.foldername(objects.name))[1]
    and (e.organizer_id=(select auth.uid()) or exists
     (select 1 from public.event_participants p where p.event_id=e.id and p.user_id=(select auth.uid())))));
create policy event_attachment_read on storage.objects for select to authenticated
using (bucket_id='event-attachments'
 and exists (select 1 from public.events e
  where e.id::text=(storage.foldername(objects.name))[1]
    and (e.organizer_id=(select auth.uid()) or exists
     (select 1 from public.event_participants p where p.event_id=e.id and p.user_id=(select auth.uid())))));
create policy local_deliberately_permissive_test on storage.objects for all to authenticated,anon
using(bucket_id in ('event-attachments','attachment-test-control'))
with check(bucket_id in ('event-attachments','attachment-test-control'));
-- Disposable Auth integration creates a separate event and membership.
grant select,insert on public.events,public.event_participants to service_role;
