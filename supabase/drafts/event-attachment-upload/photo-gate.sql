-- Disposable psql overlay AFTER event_attachment_canonical_insert.sql.
-- Supply only the SHA-256 digest of a fresh local 32-byte random value
-- represented as lowercase hex. No raw bearer secret in the policy or repo.
-- Requires the Storage request.headers context. Missing proof denies photos.
-- Never apply to live clients; see README for unverified rollout conditions.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
lock table storage.objects in access exclusive mode nowait;
select pg_catalog.set_config('zazimo.local_gate_digest', :'photo_gate_digest', true) as digest \gset
do $guard$
begin
  if current_setting('zazimo.local_gate_digest') !~ '^[0-9a-f]{64}$' or
     not exists (select 1 from pg_catalog.pg_class where oid='storage.objects'::regclass and relrowsecurity) or
     not exists (select 1 from pg_catalog.pg_policy where polrelid='storage.objects'::regclass
       and polname='event_attachment_canonical_insert' and polcmd='a' and not polpermissive
       and 'authenticated'::regrole::oid=any(polroles)) then
    raise exception 'Reviewed canonical insert, RLS and local gate digest are required';
  end if;
end $guard$;
create policy event_attachment_photo_gateway
on storage.objects as restrictive for insert to authenticated
with check (
  bucket_id is distinct from 'event-attachments'
  or (
    pg_catalog.lower(name) ~ '[.](mp4|pdf|gpx|xml)$'
    and pg_catalog.lower(metadata->>'mimetype') in
      ('video/mp4','application/pdf','application/gpx+xml','application/octet-stream','text/xml','application/xml')
  )
  or (
    pg_catalog.lower(name) ~ '[.](jpg|jpeg|png|webp)$'
    and pg_catalog.sha256(pg_catalog.convert_to(
      nullif(pg_catalog.current_setting('request.headers',true),'')::jsonb->>'x-zazimo-photo-gate',
      'UTF8')) = pg_catalog.decode(:'photo_gate_digest','hex')
  )
);
commit;
