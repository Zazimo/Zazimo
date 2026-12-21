-- DRAFT ONLY: harden new event attachment object paths, not file bytes.
-- Existing organizer/participant authorization and read policies remain intact.
-- Does not deploy a gateway, certify MIME, inspect objects, or rewrite old data.
-- Requires isolated Storage API acceptance before any production application.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
lock table storage.objects in access exclusive mode nowait;
do $preflight$
begin
  if not exists (
    select 1 from pg_catalog.pg_class
    where oid='storage.objects'::regclass and relrowsecurity
  ) or not exists (
    select 1 from storage.buckets where id='event-attachments' and "public" is false
  ) then
    raise exception 'Private event-attachments bucket and object RLS required';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_policy
    where polrelid='storage.objects'::regclass
      and polname='event_attachment_insert' and polcmd='a' and polpermissive
      and 'authenticated'::regrole::oid=any(polroles)
  ) or not exists (
    select 1 from pg_catalog.pg_policy
    where polrelid='storage.objects'::regclass
      and polname='event_attachment_read' and polcmd='r' and polpermissive
      and 'authenticated'::regrole::oid=any(polroles)
  ) then
    raise exception 'Reviewed event attachment membership policies required';
  end if;
end $preflight$;

-- Restrictive: cannot grant access on its own and cannot be bypassed by
-- another permissive INSERT policy. Other buckets are deliberately unaffected.
-- Only canonical event/user UUID folders and one filename segment are accepted.
-- Match the existing app's photo and non-photo extension allowlist.
create policy event_attachment_canonical_insert
on storage.objects as restrictive for insert to anon, authenticated
with check (
  bucket_id is distinct from 'event-attachments'
  or (
    (select auth.uid()) is not null
    and pg_catalog.split_part(name,'/',2)=(select auth.uid())::text
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9._-]{1,255}$'
    and pg_catalog.lower(name) ~ '[.](jpg|jpeg|png|webp|mp4|pdf|gpx|xml)$'
  )
);
commit;
