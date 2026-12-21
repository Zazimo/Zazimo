\set ON_ERROR_STOP on
-- Run ONLY against a fresh disposable PostgreSQL service, never real Storage.
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema storage;
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
create function storage.foldername(name text) returns text[] language sql immutable as $$
 select (string_to_array(name,'/'))[1:cardinality(string_to_array(name,'/'))-1]
$$;
-- Match the reviewed deployed helper contract, including prefix normalization
-- and false on a missing operation. This models API context, not a hosted API.
create function storage.operation() returns text language sql stable as $$
 select current_setting('storage.operation', true)
$$;
create function storage.allow_only_operation(expected_operation text) returns boolean language sql stable as $$
 with normalized as (
 select case when storage.operation() like 'storage.%' then substr(storage.operation(),9) else storage.operation() end as actual,
        case when expected_operation like 'storage.%' then substr(expected_operation,9) else expected_operation end as expected
 ) select case when expected is null or expected='' then false else coalesce(actual=expected,false) end from normalized
$$;
create table storage.buckets(id text primary key, "public" boolean not null,file_size_limit bigint,allowed_mime_types text[]);
insert into storage.buckets values ('event-attachments',false,26214400,array['image/jpeg','image/png','image/webp','video/mp4','application/pdf','application/gpx+xml','application/octet-stream','text/xml','application/xml']),('avatars',true,null,null);
create table storage.objects(bucket_id text not null, name text not null,
 metadata jsonb default '{"mimetype":"image/jpeg"}'::jsonb, primary key(bucket_id,name));
create table public.events(id uuid primary key, organizer_id uuid not null);
create table public.event_participants(event_id uuid not null,user_id uuid not null);
insert into public.events values
 ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001'),
 ('10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002');
insert into public.event_participants values
 ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000003');
grant usage on schema auth,storage to anon,authenticated;
grant select on public.events,public.event_participants to authenticated;
grant select,insert,update,delete on storage.objects to anon,authenticated;
alter table storage.objects enable row level security;
-- Membership policies reproduce the current live predicates; no real user data.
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
create policy avatar_insert on storage.objects for insert to authenticated with check(bucket_id='avatars');
create policy avatar_read on storage.objects for select to authenticated using(bucket_id='avatars');
-- Retain a legacy noncanonical object: this migration never changes existing reads.
insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/legacy/sub/photo.jpg');
-- Negative preflights: the migration transaction must leave no policy
-- behind when the reviewed bucket configuration is unsafe. Deliberately
-- suppress psql's stop-on-error ONLY for these expected failed transactions.
-- Restore settings and run the same migration normally afterward.
update storage.buckets set file_size_limit=null where id='event-attachments';
\set ON_ERROR_STOP off
\ir ../../supabase/drafts/event_attachment_canonical_insert.sql
\set ON_ERROR_STOP on
do $missing_cap$
begin
  if exists(select 1 from pg_policy where polrelid='storage.objects'::regclass
    and polname in ('event_attachment_canonical_insert','event_attachment_member_read',
      'event_attachment_no_overwrite','event_attachment_no_client_delete','event_attachment_anonymous_deny')) then
    raise exception 'Missing size cap did not abort migration atomically';
  end if;
end $missing_cap$;
update storage.buckets set file_size_limit=26214400,
  allowed_mime_types=array_append(allowed_mime_types,'text/html') where id='event-attachments';
\set ON_ERROR_STOP off
\ir ../../supabase/drafts/event_attachment_canonical_insert.sql
\set ON_ERROR_STOP on
do $extra_mime$
begin
  if exists(select 1 from pg_policy where polrelid='storage.objects'::regclass
    and polname in ('event_attachment_canonical_insert','event_attachment_member_read',
      'event_attachment_no_overwrite','event_attachment_no_client_delete','event_attachment_anonymous_deny')) then
    raise exception 'Extra MIME type did not abort migration atomically';
  end if;
end $extra_mime$;
update storage.buckets set allowed_mime_types=array_remove(allowed_mime_types,'text/html') where id='event-attachments';
\ir ../../supabase/drafts/event_attachment_canonical_insert.sql

begin;
set local role authenticated;
select set_config('storage.operation','storage.object.upload',true);
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $organizer$
declare
  prefix constant text:='10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/';
  bad text;
  ext text;
  mime text;
begin
  foreach ext in array array['jpg','JPEG','png','webp','mp4','pdf','gpx','xml'] loop
    mime:=case lower(ext)
      when 'jpg' then 'image/jpeg' when 'jpeg' then 'image/jpeg'
      when 'png' then 'image/png' when 'webp' then 'image/webp'
      when 'mp4' then 'video/mp4' when 'pdf' then 'application/pdf'
      when 'gpx' then 'application/gpx+xml' when 'xml' then 'application/xml'
    end;
    insert into storage.objects values ('event-attachments',prefix||'image_01.'||ext,jsonb_build_object('mimetype',mime));
  end loop;
  if (select count(*) from storage.objects where bucket_id='event-attachments')<>9 then
    raise exception 'Organizer canonical uploads or legacy read failed';
  end if;
  foreach bad in array array[
    prefix||'nested/photo.jpg', prefix||'/photo.jpg', prefix||'../photo.jpg',
    prefix||'photo.jpg/', prefix||'bad name.jpg', prefix||'bad%2fphoto.jpg',
    prefix||'photo.html', prefix||'photo.svg', prefix||'photo', prefix||'',
    prefix||repeat('x',256)||'.jpg',
    prefix||E'photo\n.jpg',
    '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000003/photo.jpg',
    '10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000001/photo.jpg'
  ] loop
    begin
      insert into storage.objects values ('event-attachments',bad);
      raise exception 'Unexpected attachment insert success: %',bad;
    exception when insufficient_privilege then null;
    end;
  end loop;
  insert into storage.objects values ('avatars','legacy avatar.any');
  if not exists(select 1 from storage.objects where bucket_id='avatars' and name='legacy avatar.any') then
    raise exception 'Unrelated bucket affected';
  end if;
end $organizer$;

select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000003',true);
insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000003/attendee.png','{"mimetype":"image/png"}');
do $attendee$
begin
  if (select count(*) from storage.objects where bucket_id='event-attachments')<>10 then
    raise exception 'Participant read/upload changed';
  end if;
end $attendee$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000002',true);
do $outsider$
begin
  if exists(select 1 from storage.objects where bucket_id='event-attachments') then
    raise exception 'Nonparticipant can read';
  end if;
  begin
    insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000002/outsider.jpg');
    raise exception 'Nonparticipant can insert';
  exception when insufficient_privilege then null;
  end;
end $outsider$;
reset role;
-- Simulate permissive policy drift in an isolated transaction. The new
-- restrictive rules must preserve activity membership, identity and immutability.
create policy deliberately_permissive_test on storage.objects for all to authenticated,anon
using(true) with check(true);
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $drift$
begin
  begin
    insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/deep/file.jpg');
    raise exception 'Permissive policy bypassed path restriction';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000003/spoof.jpg');
    raise exception 'Permissive policy bypassed uploader identity';
  exception when insufficient_privilege then null;
  end;
  -- Canonical path but no membership in the second event.
  begin
    insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000001/drift.jpg');
    raise exception 'Permissive policy bypassed event membership';
  exception when insufficient_privilege then null;
  end;
  -- Even an authorized organizer with a canonical path cannot mint a signed
  -- upload capability, copy an object, or use a missing/unknown operation.
  -- These paths would otherwise bypass the intended direct-upload contract.
  -- The signed-upload consumption route itself may skip RLS in real Storage;
  -- the critical guard here is rejection at signed-upload issuance.
  -- Restore the direct route before subsequent authorized tests.
  declare
    op text;
    path constant text:='10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/operation-test.jpg';
  begin
    foreach op in array array['storage.object.sign_upload_url','object.sign_upload_url',
      'storage.object.upload_signed','storage.object.copy','storage.object.upload_update',
      'storage.tus.upload','unknown',''] loop
      perform set_config('storage.operation',op,true);
      begin
        insert into storage.objects values ('event-attachments',path);
        raise exception 'Unexpected attachment insert for operation %',op;
      exception when insufficient_privilege then null;
      end;
    end loop;
    -- The operation restriction is scoped to event-attachments only.
    insert into storage.objects values ('avatars','unrelated-operation.any');
    delete from storage.objects where bucket_id='avatars' and name='unrelated-operation.any';
    perform set_config('storage.operation','object.upload',true);
    insert into storage.objects values ('event-attachments',path);
    -- Verify the alternate normalized direct operation; later count checks
    -- include this additional row. All rows are rolled back.
    if not exists(select 1 from storage.objects where bucket_id='event-attachments' and name=path) then
      raise exception 'Normalized direct upload operation failed';
    end if;
    perform set_config('storage.operation','storage.object.upload',true);
  end;
  -- Declared MIME must match photo extensions, even under permissive drift.
  -- Missing/malformed metadata fails closed. These fixtures do not inspect bytes.
  declare
    item record;
    prefix constant text:='10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/';
  begin
    for item in select * from (values
      ('wrong.jpg','{"mimetype":"image/png"}'::jsonb),
      ('wrong.png','{"mimetype":"application/octet-stream"}'::jsonb),
      ('wrong.webp','{"mimetype":"image/jpeg"}'::jsonb),
      ('photo-as.pdf','{"mimetype":"image/png"}'::jsonb),
      ('photo-as.xml','{"mimetype":"image/webp"}'::jsonb),
      ('missing.png','{}'::jsonb),
      ('null.jpg',null::jsonb),
      ('nonstring.jpg','{"mimetype":7}'::jsonb),
      ('html.xml','{"mimetype":"text/html"}'::jsonb)
    ) v(filename,meta) loop
      begin
        insert into storage.objects values ('event-attachments',prefix||item.filename,item.meta);
        raise exception 'MIME drift accepted: %',item.filename;
      exception when insufficient_privilege then null;
      end;
    end loop;
    -- Existing non-photo XML variants and octet-stream remain supported.
    -- Use a savepoint via an exception subtransaction to keep fixture counts.
    begin
      insert into storage.objects values
        ('event-attachments',prefix||'legacy.gpx','{"mimetype":"text/xml"}'),
        ('event-attachments',prefix||'legacy.pdf','{"mimetype":"application/octet-stream"}');
      raise exception using errcode='ZX001',message='Rollback positive MIME controls';
    exception when sqlstate 'ZX001' then null;
    end;
  end;
  -- Neither the owner nor any other member can delete an existing original
  -- through a future permissive policy. Unrelated buckets remain unaffected.
  delete from storage.objects where bucket_id='event-attachments';
  if found then raise exception 'Permissive delete bypassed attachment immutability'; end if;
  -- Direct mutation or movement must not overwrite attachment originals.
  update storage.objects set name='renamed.jpg' where bucket_id='event-attachments';
  if found then raise exception 'Permissive update bypassed attachment immutability'; end if;
  begin
    update storage.objects set bucket_id='event-attachments',
      name='10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/moved.jpg'
    where bucket_id='avatars';
    raise exception 'Permissive update moved object into attachment bucket';
  exception when insufficient_privilege then null;
  end;
  update storage.objects set name='other-avatar.any' where bucket_id='avatars';
  if not found then raise exception 'Other bucket UPDATE affected'; end if;
  if (select count(*) from storage.objects where bucket_id='event-attachments')<>11 then
    raise exception 'Authorized member lost legacy reads under drift';
  end if;
end $drift$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000002',true);
do $drift_read$
begin
  if exists(select 1 from storage.objects where bucket_id='event-attachments') then
    raise exception 'Permissive SELECT bypassed event membership';
  end if;
end $drift_read$;
reset role;
-- A former attendee must lose both reads and new uploads immediately after
-- membership is removed, even with a permissive policy present.
delete from public.event_participants where event_id='10000000-0000-0000-0000-000000000001' and user_id='20000000-0000-0000-0000-000000000003';
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000003',true);
do $former_attendee$
begin
  if exists(select 1 from storage.objects where bucket_id='event-attachments') then
    raise exception 'Former attendee can read after membership removal';
  end if;
  begin
    insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000003/former.jpg');
    raise exception 'Former attendee can upload after membership removal';
  exception when insufficient_privilege then null;
  end;
  delete from storage.objects where bucket_id='event-attachments';
  if found then raise exception 'Former attendee can delete attachment'; end if;
end $former_attendee$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $remaining_owner$
begin
  if (select count(*) from storage.objects where bucket_id='event-attachments')<>11 then
    raise exception 'Organizer lost access after attendee removal';
  end if;
  insert into storage.objects values ('avatars','unrelated-delete-test.any');
  delete from storage.objects where bucket_id='avatars' and name='unrelated-delete-test.any';
  if not found then raise exception 'Unrelated bucket DELETE affected'; end if;
end $remaining_owner$;
reset role;
set local role anon;
select set_config('request.jwt.claim.sub','',true);
do $anonymous$
begin
  if exists(select 1 from storage.objects where bucket_id='event-attachments') then
    raise exception 'Anonymous read bypassed restriction';
  end if;
  if not exists(select 1 from storage.objects where bucket_id='avatars') then
    raise exception 'Anonymous unrelated bucket read affected by restrictive policy';
  end if;
  begin
    insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/anon.jpg');
    raise exception 'Anonymous insert bypassed restriction';
  exception when insufficient_privilege then null;
  end;
  update storage.objects set name='anon-moved.jpg' where bucket_id='event-attachments';
  if found then raise exception 'Anonymous update bypassed restriction'; end if;
  delete from storage.objects where bucket_id='event-attachments';
  if found then raise exception 'Anonymous delete bypassed restriction'; end if;
end $anonymous$;
reset role;
rollback;
select 'attachment direct-operation, declared MIME, insert/read/update/delete and membership revocation RLS regression passed (disposable metadata only)' as result;

-- Second phase: require the photo gateway even under permissive policy drift.
-- The fixed header is exclusive to this disposable PostgreSQL simulation.
select encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex') as photo_gate_digest \gset
\ir ../../supabase/drafts/event-attachment-upload/photo-gate.sql
begin;
create policy permissive_gate_test on storage.objects for insert to authenticated with check(true);
set local role authenticated;
select set_config('storage.operation','storage.object.upload',true);
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000003',true);
do $gateway$
declare
  prefix constant text:='10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000003/';
  item record;
  headers text;
  bad text;
begin
  -- Direct uploads outside the gallery still work without request headers.
  insert into storage.objects values ('avatars','unrelated.jpg',default),
    ('event-attachments',prefix||'route.gpx','{"mimetype":"application/gpx+xml"}'),
    ('event-attachments',prefix||'route.pdf','{"mimetype":"application/pdf"}');
  begin
    insert into storage.objects values ('event-attachments',prefix||'no-context.jpg');
    raise exception 'Direct photo insert without request context succeeded';
  exception when insufficient_privilege then null;
  end;
  for item in select * from (values ('jpg','image/jpeg'),('JPEG','image/jpeg'),
    ('png','image/png'),('WebP','image/webp')) v(ext,mime) loop
    foreach headers in array array['{}',json_build_object('x-zazimo-photo-gate',repeat('b',64))::text] loop
      perform set_config('request.headers',headers,true);
      begin
        insert into storage.objects values ('event-attachments',prefix||'photo.'||item.ext,
          jsonb_build_object('mimetype',item.mime));
        raise exception 'Direct photo insert bypassed gateway for %',item.ext;
      exception when insufficient_privilege then null;
      end;
    end loop;
    perform set_config('request.headers',json_build_object('x-zazimo-photo-gate',repeat('a',64))::text,true);
    insert into storage.objects values ('event-attachments',prefix||'photo.'||item.ext,
      jsonb_build_object('mimetype',item.mime));
  end loop;
  -- A valid header never substitutes for the participant's identity or membership.
  foreach bad in array array[
    '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/spoof.jpg',
    '10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000003/outsider.jpg'
  ] loop
    begin
      insert into storage.objects values ('event-attachments',bad);
      raise exception 'Gateway bypassed attachment authorization for %',bad;
    exception when insufficient_privilege then null;
    end;
  end loop;
end $gateway$;
rollback;
select 'attachment gateway header, membership and direct non-photo controls passed (disposable metadata only)' as result;
