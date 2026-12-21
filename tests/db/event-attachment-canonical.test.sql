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
create table storage.buckets(id text primary key, "public" boolean not null);
insert into storage.buckets values ('event-attachments',false),('avatars',true);
create table storage.objects(bucket_id text not null, name text not null, primary key(bucket_id,name));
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
\ir ../../supabase/drafts/event_attachment_canonical_insert.sql

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $organizer$
declare
  prefix constant text:='10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/';
  bad text;
  ext text;
begin
  foreach ext in array array['jpg','JPEG','png','webp','mp4','pdf','gpx','xml'] loop
    insert into storage.objects values ('event-attachments',prefix||'image_01.'||ext);
  end loop;
  if (select count(*) from storage.objects where bucket_id='event-attachments')<>9 then
    raise exception 'Organizer canonical uploads or legacy read failed';
  end if;
  foreach bad in array array[
    prefix||'nested/photo.jpg', prefix||'/photo.jpg', prefix||'../photo.jpg',
    prefix||'photo.jpg/', prefix||'bad name.png', prefix||'bad%2fphoto.png',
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
insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000003/attendee.png');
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
-- Simulate future permissive policy drift. Restrictive path/identity guard
-- must still reject noncanonical writes; membership remains a separate gate.
create policy deliberately_permissive_test on storage.objects for insert to authenticated,anon
with check(bucket_id='event-attachments');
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
end $drift$;
reset role;
set local role anon;
select set_config('request.jwt.claim.sub','',true);
do $anonymous$
begin
  begin
    insert into storage.objects values ('event-attachments','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/anon.jpg');
    raise exception 'Anonymous insert bypassed restriction';
  exception when insufficient_privilege then null;
  end;
end $anonymous$;
reset role;
rollback;
select 'canonical attachment insert RLS regression passed (disposable metadata only)' as result;
