-- DRAFT ONLY: harden attachment authorization and object paths, not file bytes.
-- Preserve existing organizer/participant access and legacy read paths.
-- Does not deploy a gateway, certify MIME, inspect objects, or rewrite old data.
-- Requires isolated Storage API acceptance before any production application.
-- The deployed bucket already has a 25 MiB limit and a MIME allowlist;
-- fail closed if either reviewed control drifts. MIME is not byte validation.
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
      and file_size_limit=26214400
      and allowed_mime_types @> array['image/jpeg','image/png','image/webp','video/mp4','application/pdf','application/gpx+xml','application/octet-stream','text/xml','application/xml']::text[]
      and allowed_mime_types <@ array['image/jpeg','image/png','image/webp','video/mp4','application/pdf','application/gpx+xml','application/octet-stream','text/xml','application/xml']::text[]
  ) then
    raise exception 'Reviewed private attachment bucket, size/MIME limits and object RLS required';
  end if;
  -- The app uses the direct authenticated Storage POST only. Signed-upload
  -- URLs are authorized at issuance, not on later consumption, so membership
  -- could otherwise change between issuance and upload. Require the reviewed
  -- Storage operation helper; do not silently fall back to path-only checks.
  if pg_catalog.to_regprocedure('storage.allow_only_operation(text)') is null
    or pg_catalog.to_regprocedure('storage.operation()') is null then
    raise exception 'Storage operation authorization helpers required';
  end if;
  if not pg_catalog.has_function_privilege('authenticated','storage.allow_only_operation(text)','EXECUTE')
    or not pg_catalog.has_function_privilege('authenticated','storage.operation()','EXECUTE') then
    raise exception 'Authenticated Storage operation helper access required';
  end if;
  -- The direct upload authorization probe supplies the declared MIME in
  -- metadata.mimetype. This is a header consistency check, NOT byte validation.
  if not exists (
    select 1 from pg_catalog.pg_attribute
    where attrelid='storage.objects'::regclass and attname='metadata'
      and atttypid='pg_catalog.jsonb'::regtype and not attisdropped
  ) then
    raise exception 'Storage upload MIME metadata required';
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
-- another permissive INSERT policy. Repeat the existing membership predicate
-- to guard both identity and activity scope against permissive policy drift.
-- Other buckets are deliberately unaffected.
-- Only canonical event/user UUID folders and one filename segment are accepted.
-- Match the existing app's photo and non-photo extension allowlist.
-- Only direct upload, not signed-upload issuance, copy, or other protocols.
-- Previously issued signed upload URLs are not invalidated by this policy.
-- Verify the actual hosted Storage route and drain old upload capabilities
-- before promotion. This still does not validate the uploaded bytes.
create policy event_attachment_canonical_insert
on storage.objects as restrictive for insert to authenticated
with check (
  bucket_id is distinct from 'event-attachments'
  or (
    (select auth.uid()) is not null
    and (select storage.allow_only_operation('storage.object.upload'))
    and pg_catalog.split_part(name,'/',2)=(select auth.uid())::text
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9._-]{1,255}$'
    and pg_catalog.lower(name) ~ '[.](jpg|jpeg|png|webp|mp4|pdf|gpx|xml)    and exists (
      select 1 from public.events e
      where e.id::text=pg_catalog.split_part(objects.name,'/',1)
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Keep legacy objects readable by the same members as before; do not make
-- read access depend on new filename rules. A signed URL already issued
-- remains usable until its Storage expiry.
create policy event_attachment_member_read
on storage.objects as restrictive for select to authenticated
using (
  bucket_id is distinct from 'event-attachments'
  or (
    (select auth.uid()) is not null
    and exists (
      select 1 from public.events e
      where e.id::text=(storage.foldername(objects.name))[1]
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Existing clients use append-only object uploads (x-upsert:false).
-- Prevent overwrite and moving into/out of this bucket via a future broad
-- permissive UPDATE policy; leave other buckets' existing rules alone.
create policy event_attachment_no_overwrite
on storage.objects as restrictive for update to authenticated
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');

-- Existing deployed attachment policies have no authenticated DELETE path.
-- Preserve that restriction against permissive policy drift; any future
-- moderation/retirement workflow needs separate reviewed authorization.
create policy event_attachment_no_client_delete
on storage.objects as restrictive for delete to authenticated
using (bucket_id is distinct from 'event-attachments');

-- Anonymous Storage requests cannot access this private bucket. Separate
-- from membership checks so anon needs no additional public table grants.
create policy event_attachment_anonymous_deny
on storage.objects as restrictive for all to anon
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');
commit;

    -- Do not let an allowed non-image MIME masquerade as a gallery photo,
    -- or an image MIME use a non-photo extension to bypass photo handling.
    -- The app already sends the canonical image Content-Type. Preserve the
    -- reviewed non-photo MIME allowlist (including generic XML/octet-stream).
    -- The declared MIME can still lie about the underlying bytes.
    and coalesce(case
      when pg_catalog.lower(name) ~ '[.](jpg|jpeg)    and exists (
      select 1 from public.events e
      where e.id::text=pg_catalog.split_part(objects.name,'/',1)
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Keep legacy objects readable by the same members as before; do not make
-- read access depend on new filename rules. A signed URL already issued
-- remains usable until its Storage expiry.
create policy event_attachment_member_read
on storage.objects as restrictive for select to authenticated
using (
  bucket_id is distinct from 'event-attachments'
  or (
    (select auth.uid()) is not null
    and exists (
      select 1 from public.events e
      where e.id::text=(storage.foldername(objects.name))[1]
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Existing clients use append-only object uploads (x-upsert:false).
-- Prevent overwrite and moving into/out of this bucket via a future broad
-- permissive UPDATE policy; leave other buckets' existing rules alone.
create policy event_attachment_no_overwrite
on storage.objects as restrictive for update to authenticated
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');

-- Existing deployed attachment policies have no authenticated DELETE path.
-- Preserve that restriction against permissive policy drift; any future
-- moderation/retirement workflow needs separate reviewed authorization.
create policy event_attachment_no_client_delete
on storage.objects as restrictive for delete to authenticated
using (bucket_id is distinct from 'event-attachments');

-- Anonymous Storage requests cannot access this private bucket. Separate
-- from membership checks so anon needs no additional public table grants.
create policy event_attachment_anonymous_deny
on storage.objects as restrictive for all to anon
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');
commit;

        then pg_catalog.lower(metadata->>'mimetype')='image/jpeg'
      when pg_catalog.lower(name) ~ '[.]png    and exists (
      select 1 from public.events e
      where e.id::text=pg_catalog.split_part(objects.name,'/',1)
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Keep legacy objects readable by the same members as before; do not make
-- read access depend on new filename rules. A signed URL already issued
-- remains usable until its Storage expiry.
create policy event_attachment_member_read
on storage.objects as restrictive for select to authenticated
using (
  bucket_id is distinct from 'event-attachments'
  or (
    (select auth.uid()) is not null
    and exists (
      select 1 from public.events e
      where e.id::text=(storage.foldername(objects.name))[1]
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Existing clients use append-only object uploads (x-upsert:false).
-- Prevent overwrite and moving into/out of this bucket via a future broad
-- permissive UPDATE policy; leave other buckets' existing rules alone.
create policy event_attachment_no_overwrite
on storage.objects as restrictive for update to authenticated
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');

-- Existing deployed attachment policies have no authenticated DELETE path.
-- Preserve that restriction against permissive policy drift; any future
-- moderation/retirement workflow needs separate reviewed authorization.
create policy event_attachment_no_client_delete
on storage.objects as restrictive for delete to authenticated
using (bucket_id is distinct from 'event-attachments');

-- Anonymous Storage requests cannot access this private bucket. Separate
-- from membership checks so anon needs no additional public table grants.
create policy event_attachment_anonymous_deny
on storage.objects as restrictive for all to anon
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');
commit;

        then pg_catalog.lower(metadata->>'mimetype')='image/png'
      when pg_catalog.lower(name) ~ '[.]webp    and exists (
      select 1 from public.events e
      where e.id::text=pg_catalog.split_part(objects.name,'/',1)
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Keep legacy objects readable by the same members as before; do not make
-- read access depend on new filename rules. A signed URL already issued
-- remains usable until its Storage expiry.
create policy event_attachment_member_read
on storage.objects as restrictive for select to authenticated
using (
  bucket_id is distinct from 'event-attachments'
  or (
    (select auth.uid()) is not null
    and exists (
      select 1 from public.events e
      where e.id::text=(storage.foldername(objects.name))[1]
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Existing clients use append-only object uploads (x-upsert:false).
-- Prevent overwrite and moving into/out of this bucket via a future broad
-- permissive UPDATE policy; leave other buckets' existing rules alone.
create policy event_attachment_no_overwrite
on storage.objects as restrictive for update to authenticated
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');

-- Existing deployed attachment policies have no authenticated DELETE path.
-- Preserve that restriction against permissive policy drift; any future
-- moderation/retirement workflow needs separate reviewed authorization.
create policy event_attachment_no_client_delete
on storage.objects as restrictive for delete to authenticated
using (bucket_id is distinct from 'event-attachments');

-- Anonymous Storage requests cannot access this private bucket. Separate
-- from membership checks so anon needs no additional public table grants.
create policy event_attachment_anonymous_deny
on storage.objects as restrictive for all to anon
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');
commit;

        then pg_catalog.lower(metadata->>'mimetype')='image/webp'
      else pg_catalog.lower(metadata->>'mimetype') in
        ('video/mp4','application/pdf','application/gpx+xml','application/octet-stream','text/xml','application/xml')
    end,false)
    and exists (
      select 1 from public.events e
      where e.id::text=pg_catalog.split_part(objects.name,'/',1)
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Keep legacy objects readable by the same members as before; do not make
-- read access depend on new filename rules. A signed URL already issued
-- remains usable until its Storage expiry.
create policy event_attachment_member_read
on storage.objects as restrictive for select to authenticated
using (
  bucket_id is distinct from 'event-attachments'
  or (
    (select auth.uid()) is not null
    and exists (
      select 1 from public.events e
      where e.id::text=(storage.foldername(objects.name))[1]
        and (e.organizer_id=(select auth.uid()) or exists (
          select 1 from public.event_participants p
          where p.event_id=e.id and p.user_id=(select auth.uid())
        ))
    )
  )
);
-- Existing clients use append-only object uploads (x-upsert:false).
-- Prevent overwrite and moving into/out of this bucket via a future broad
-- permissive UPDATE policy; leave other buckets' existing rules alone.
create policy event_attachment_no_overwrite
on storage.objects as restrictive for update to authenticated
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');

-- Existing deployed attachment policies have no authenticated DELETE path.
-- Preserve that restriction against permissive policy drift; any future
-- moderation/retirement workflow needs separate reviewed authorization.
create policy event_attachment_no_client_delete
on storage.objects as restrictive for delete to authenticated
using (bucket_id is distinct from 'event-attachments');

-- Anonymous Storage requests cannot access this private bucket. Separate
-- from membership checks so anon needs no additional public table grants.
create policy event_attachment_anonymous_deny
on storage.objects as restrictive for all to anon
using (bucket_id is distinct from 'event-attachments')
with check (bucket_id is distinct from 'event-attachments');
commit;
