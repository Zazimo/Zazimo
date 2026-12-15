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
