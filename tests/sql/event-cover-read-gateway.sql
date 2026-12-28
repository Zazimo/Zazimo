-- Synthetic database only, after the base and upload gateway assertions.
do $$ begin
  if current_database()<>'zazimo_cover_ci' then raise exception 'Disposable database required'; end if;
end $$;
-- Simulate an overly broad future permissive policy; the restrictive cover guard
-- must still exclude all non-owner direct Storage reads without affecting other buckets.
create policy fixture_broad_read on storage.objects for select to authenticated,anon using(true);
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$ begin
 if not exists(select 1 from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000001') then raise exception 'Eligible viewer lost metadata access'; end if;
 if exists(select 1 from storage.objects where bucket_id='event-cover-photos' and name like '10000000-0000-4000-8000-000000000001/%') then raise exception 'Viewer retained direct cover storage read'; end if;
 if not exists(select 1 from storage.objects where bucket_id='event-attachments' and name='synthetic-file.pdf') then raise exception 'Unrelated read policy changed'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ begin
 if not exists(select 1 from storage.objects where bucket_id='event-cover-photos' and name like '%/33333333-%') then raise exception 'Organizer lost direct management access'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',false);
do $$ begin
 if exists(select 1 from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000001') then raise exception 'Blocked viewer retained metadata access'; end if;
 if exists(select 1 from storage.objects where bucket_id='event-cover-photos') then raise exception 'Blocked viewer retained direct Storage access'; end if;
end $$;
set role anon;
select set_config('request.jwt.claim.sub','',false);
do $$ begin
 if exists(select 1 from storage.objects where bucket_id='event-cover-photos') then raise exception 'Guest can read cover through broad policy'; end if;
 if not exists(select 1 from storage.objects where bucket_id='event-attachments' and name='synthetic-file.pdf') then raise exception 'Unrelated guest read policy changed'; end if;
end $$;
reset role;
select 'Activity cover read gateway restrictive policy assertions passed' as result;

-- The gateway relies on metadata RLS for its service-signed read. A new
-- permissive policy must not make blocked/group metadata visible, nor let
-- an eligible viewer remove another member's cover. All deliberate policy,
-- grant and data changes in this disposable fixture are rolled back.
begin;
create policy fixture_broad_metadata on public.event_cover_photos
  for all to authenticated,anon using(true) with check(true);
grant select,insert,update,delete on public.event_cover_photos to anon;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $cover_metadata_assert$ declare affected integer; begin
 if not exists(select 1 from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000001') then
  raise exception 'Eligible viewer lost metadata access under broad policy'; end if;
 update public.event_cover_photos set object_path=object_path;
 get diagnostics affected=row_count;
 if affected<>0 then raise exception 'Viewer updated cover metadata under broad policy'; end if;
 delete from public.event_cover_photos;
 get diagnostics affected=row_count;
 if affected<>0 then raise exception 'Viewer deleted cover metadata under broad policy'; end if;
end $cover_metadata_assert$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
do $cover_metadata_assert$ begin
 if exists(select 1 from public.event_cover_photos) then raise exception 'Blocked viewer read cover metadata under broad policy'; end if;
end $cover_metadata_assert$;
select set_config('request.jwt.claim.sub','',true);
do $cover_metadata_assert$ begin
 if exists(select 1 from public.event_cover_photos) then raise exception 'Authenticated role without subject read cover metadata'; end if;
end $cover_metadata_assert$;
set local role anon;
do $cover_metadata_assert$ declare affected integer; begin
 if exists(select 1 from public.event_cover_photos) then raise exception 'Guest read cover metadata under accidental grant'; end if;
 delete from public.event_cover_photos;
 get diagnostics affected=row_count;
 if affected<>0 then raise exception 'Guest deleted cover metadata under accidental grant'; end if;
end $cover_metadata_assert$;
reset role;
-- Simulate later group scope on the existing event; no new identities.
update public.events set group_id='20000000-0000-4000-8000-000000000001'
 where id='10000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $cover_metadata_assert$ declare affected integer; begin
 if exists(select 1 from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000001') then
  raise exception 'Group cover metadata visible under broad policy'; end if;
 delete from public.event_cover_photos;
 get diagnostics affected=row_count;
 if affected<>0 then raise exception 'Group cover deleted through broad policy'; end if;
end $cover_metadata_assert$;
reset role;
update public.events set group_id=null where id='10000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $cover_metadata_assert$ declare affected integer; begin
 if not exists(select 1 from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000001') then
  raise exception 'Owner lost eligible cover metadata'; end if;
 delete from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000001';
 get diagnostics affected=row_count;
 if affected<>1 then raise exception 'Owner could not remove own cover metadata'; end if;
end $cover_metadata_assert$;
rollback;
select 'Activity cover metadata broad policy isolation assertions passed' as result;

-- Anonymous Auth sessions carry a real subject and the authenticated role.
-- Model that claim on existing identities, never create hosted accounts.
begin;
create policy fixture_broad_member_metadata on public.event_cover_photos
  for all to authenticated using(true) with check(true);
create policy fixture_broad_member_delete on storage.objects
  for delete to authenticated using(true);
insert into storage.objects(bucket_id,name) values
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000013.jpg'),
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000014.jpg');
insert into private.event_cover_path_state(object_path,state) values
 ('10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000014.jpg','retired');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $cover_anonymous_claim$ declare claim text; affected integer; begin
 for claim in select unnest(array['{"is_anonymous":true}','{"is_anonymous":null}','{"is_anonymous":"false"}']) loop
  perform set_config('request.jwt.claims',claim,true);
  if exists(select 1 from public.event_cover_photos) then raise exception 'Non-permanent owner read cover metadata'; end if;
  if exists(select 1 from storage.objects where bucket_id='event-cover-photos') then raise exception 'Non-permanent owner read cover Storage'; end if;
  if not exists(select 1 from storage.objects where bucket_id='event-attachments' and name='synthetic-file.pdf') then raise exception 'Unrelated bucket unexpectedly restricted'; end if;
  update public.event_cover_photos set object_path=object_path;
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Non-permanent owner updated metadata'; end if;
  delete from public.event_cover_photos;
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Non-permanent owner deleted metadata'; end if;
  begin
   insert into public.event_cover_photos values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000013.jpg');
   raise exception 'Non-permanent owner published metadata';
  exception when insufficient_privilege then null; end;
  if public.retire_event_cover('10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000013.jpg') then raise exception 'Non-permanent owner retired object'; end if;
  delete from storage.objects where bucket_id='event-cover-photos' and name like '%/aaaaaaaa-0000-4000-8000-000000000014.jpg';
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Non-permanent owner removed retired object'; end if;
 end loop;
 perform set_config('request.jwt.claims','{"is_anonymous":false}',true);
 if not exists(select 1 from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000001') then raise exception 'Permanent owner lost metadata'; end if;
 if not exists(select 1 from storage.objects where name like '%/aaaaaaaa-0000-4000-8000-000000000013.jpg') then raise exception 'Permanent owner lost Storage access'; end if;
 if not public.retire_event_cover('10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000013.jpg') then raise exception 'Permanent owner could not retire object'; end if;
 delete from storage.objects where bucket_id='event-cover-photos' and name like '%/aaaaaaaa-0000-4000-8000-000000000014.jpg';
 get diagnostics affected=row_count;
 if affected<>1 then raise exception 'Permanent owner could not remove retired object'; end if;
end $cover_anonymous_claim$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"is_anonymous":true}',true);
do $cover_anonymous_claim$ begin
 if exists(select 1 from public.event_cover_photos) then raise exception 'Anonymous viewer read cover metadata'; end if;
end $cover_anonymous_claim$;
select set_config('request.jwt.claims','{"is_anonymous":false}',true);
do $cover_anonymous_claim$ begin
 if not exists(select 1 from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000001') then raise exception 'Permanent viewer lost metadata'; end if;
end $cover_anonymous_claim$;
rollback;
select 'Activity cover permanent member boundary assertions passed' as result;

-- Even a broad permissive DELETE policy must not permit cross-account or
-- guest removal. Use unqualified DELETE so SELECT-policy filtering cannot
-- accidentally mask a missing DELETE guard. All test writes roll back.
begin;
create policy fixture_broad_delete on storage.objects for delete to authenticated,anon using(true);
-- Earlier orphan fixture deletes event 003. Create an independent live
-- event for the second owner within this rollback-only transaction.
insert into public.events(id,organizer_id,group_id) values
 ('10000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000002',null);
insert into storage.objects(bucket_id,name) values
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000011.jpg'),
 ('event-cover-photos','10000000-0000-4000-8000-000000000005/aaaaaaaa-0000-4000-8000-000000000012.jpg');
insert into private.event_cover_path_state(object_path,state) values
 ('10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000011.jpg','retired'),
 ('10000000-0000-4000-8000-000000000005/aaaaaaaa-0000-4000-8000-000000000012.jpg','retired');
set local role anon;
select set_config('request.jwt.claim.sub','',true);
delete from storage.objects;
reset role;
do $cover_delete_assert$ begin
 if (select count(*) from storage.objects where bucket_id='event-cover-photos' and name in ('10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000011.jpg','10000000-0000-4000-8000-000000000005/aaaaaaaa-0000-4000-8000-000000000012.jpg'))<>2 then
  raise exception 'Guest deleted a retired cover'; end if;
 if not exists(select 1 from storage.objects where name like '%/33333333-%' and bucket_id='event-cover-photos') then
  raise exception 'Guest deleted a published cover'; end if;
 if exists(select 1 from storage.objects where bucket_id='event-attachments' and name='synthetic-file.pdf') then
  raise exception 'Unrelated bucket DELETE unexpectedly restricted'; end if;
end $cover_delete_assert$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
delete from storage.objects;
reset role;
do $cover_delete_assert$ begin
 if not exists(select 1 from storage.objects where name='10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000011.jpg') then
  raise exception 'Foreign organizer deleted retired cover'; end if;
 if exists(select 1 from storage.objects where name='10000000-0000-4000-8000-000000000005/aaaaaaaa-0000-4000-8000-000000000012.jpg') then
  raise exception 'Organizer could not delete own retired cover'; end if;
 if not exists(select 1 from storage.objects where name like '%/33333333-%' and bucket_id='event-cover-photos') then
  raise exception 'Published cover was deleted'; end if;
end $cover_delete_assert$;
rollback;
select 'Activity cover broad DELETE isolation assertions passed' as result;

-- Reservation is not a public API, and is shared across authenticated requests.
-- The preceding upload quota fixture deliberately deleted the organizer's auth row.
-- Recreate synthetic identities only in this disposable database.
insert into auth.users(id) values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002') on conflict do nothing;
do $$ begin
  if has_function_privilege('authenticated','public.reserve_event_cover_read(uuid)','execute')
    or has_function_privilege('anon','public.reserve_event_cover_read(uuid)','execute') then
    raise exception 'Client can invoke cover read reservation';
  end if;
  if has_table_privilege('authenticated','private.event_cover_read_limits','select')
    or has_table_privilege('service_role','private.event_cover_read_limits','update') then
    raise exception 'Cover read counters accessible outside definer';
  end if;
end $$;
set role service_role;
do $$
declare
  a uuid:='00000000-0000-4000-8000-000000000001';
  b uuid:='00000000-0000-4000-8000-000000000002';
begin
  if public.reserve_event_cover_read(null) is distinct from false then raise exception 'Null account accepted'; end if;
  for i in 1..120 loop
    if public.reserve_event_cover_read(a) is distinct from true then raise exception 'Early rejection at %',i; end if;
  end loop;
  if public.reserve_event_cover_read(a) is distinct from false then raise exception '121st attempt accepted'; end if;
  if public.reserve_event_cover_read(b) is distinct from true then raise exception 'Other account shared quota'; end if;
end $$;
reset role;
update private.event_cover_read_limits set window_started_at=clock_timestamp()-interval '61 seconds'
  where user_id='00000000-0000-4000-8000-000000000001';
set role service_role;
do $$ begin
  if public.reserve_event_cover_read('00000000-0000-4000-8000-000000000001') is distinct from true then raise exception 'Expired window did not reset'; end if;
end $$;
reset role;
do $$ begin
  if (select attempt_count from private.event_cover_read_limits where user_id='00000000-0000-4000-8000-000000000001') is distinct from 1 then raise exception 'Window count did not reset'; end if;
end $$;
select 'Activity cover read quota assertions passed' as result;
