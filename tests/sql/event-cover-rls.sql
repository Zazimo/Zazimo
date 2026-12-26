-- Real PostgreSQL policy checks after applying the unchanged draft migration to the fixture.
do $$ begin
  if current_database() <> 'zazimo_cover_ci' then raise exception 'Disposable database required'; end if;
  if not exists(select 1 from storage.buckets where id='event-cover-photos' and not public and file_size_limit=5242880 and allowed_mime_types=array['image/jpeg']) then raise exception 'Cover bucket not private or incorrectly configured'; end if;
  if not exists(select 1 from storage.buckets where id='event-attachments' and not public and file_size_limit=12345 and allowed_mime_types=array['application/pdf']) then raise exception 'Unrelated bucket was modified'; end if;
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg');
do $$ begin
  if (select count(*) from storage.objects) <> 1 then raise exception 'Owner cannot see unpublished object'; end if;
  begin
    insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000002/aaaaaaaa-0000-4000-8000-000000000002.jpg');
    raise exception 'Group event cover upload unexpectedly permitted';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000001/invalid.png');
    raise exception 'Invalid object path unexpectedly permitted';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$ begin
  if (select count(*) from storage.objects) <> 0 then raise exception 'Unpublished photo leaked to viewer'; end if;
  begin
    insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000003.jpg');
    raise exception 'Foreign upload unexpectedly permitted';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.event_cover_photos(event_id,object_path) values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg');
    raise exception 'Foreign metadata publication unexpectedly permitted';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
insert into public.event_cover_photos values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg');

-- A skipped conflict must not poison the path registry; a real upsert must
-- link exactly the chosen path once. Roll back so later fixtures stay intact.
begin;
insert into storage.objects(bucket_id,name) values
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/12345678-0000-4000-8000-000000000001.jpg'),
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/12345678-0000-4000-8000-000000000002.jpg');
insert into public.event_cover_photos values
 ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/12345678-0000-4000-8000-000000000001.jpg')
 on conflict(event_id) do nothing;
do $$ begin
 if not public.retire_event_cover('10000000-0000-4000-8000-000000000001/12345678-0000-4000-8000-000000000001.jpg') then
   raise exception 'Conflict-skipped upload cannot be retired';
 end if;
 if not exists(select 1 from public.event_cover_photos where object_path like '%/aaaaaaaa-%') then
   raise exception 'Conflict-skipped publication changed cover';
 end if;
end $$;
insert into public.event_cover_photos values
 ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/12345678-0000-4000-8000-000000000002.jpg')
 on conflict(event_id) do update set object_path=excluded.object_path;
-- Idempotent upsert must not relink an already linked path.
insert into public.event_cover_photos values
 ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/12345678-0000-4000-8000-000000000002.jpg')
 on conflict(event_id) do update set object_path=excluded.object_path;
do $$ begin
 if not exists(select 1 from public.event_cover_photos where object_path like '%/12345678-0000-4000-8000-000000000002.jpg') then
   raise exception 'Upsert did not publish chosen cover';
 end if;
 if public.retire_event_cover('10000000-0000-4000-8000-000000000001/12345678-0000-4000-8000-000000000002.jpg') then
   raise exception 'Upsert-linked path could be retired';
 end if;
 if not public.retire_event_cover('10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg') then
   raise exception 'Upsert did not unlink previous cover';
 end if;
end $$;
rollback;
select 'Conflict-skipped and actual cover upsert lifecycle assertions passed' as result;

do $$ declare affected integer; begin
  update storage.objects set name='10000000-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000001.jpg';
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Object overwrite unexpectedly permitted'; end if;
  delete from storage.objects;
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Linked object deletion unexpectedly permitted'; end if;
  if public.retire_event_cover('10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg') then raise exception 'Linked cover retired'; end if;
  begin
    update public.event_cover_photos set event_id='10000000-0000-4000-8000-000000000002';
    raise exception 'Cover event identity update unexpectedly permitted';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.event_cover_photos set object_path='10000000-0000-4000-8000-000000000003/aaaaaaaa-0000-4000-8000-000000000001.jpg';
    raise exception 'Cross-event object path unexpectedly permitted';
  exception when check_violation then null;
  end;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$ declare affected integer; begin
  if (select count(*) from public.event_cover_photos)<>1 or (select count(*) from storage.objects)<>1 then raise exception 'Eligible viewer cannot read published cover'; end if;
  update public.event_cover_photos set object_path='10000000-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000001.jpg';
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Viewer replacement unexpectedly permitted'; end if;
  delete from public.event_cover_photos;
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Viewer metadata deletion unexpectedly permitted'; end if;
  delete from storage.objects;
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Viewer storage deletion unexpectedly permitted'; end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',false);
do $$ begin
  if (select count(*) from public.event_cover_photos)<>0 or (select count(*) from storage.objects)<>0 then raise exception 'Blocked viewer can see cover'; end if;
end $$;

set role anon;
select set_config('request.jwt.claim.sub','',false);
do $$ begin
  if (select count(*) from storage.objects)<>0 then raise exception 'Guest can see cover object'; end if;
  begin
    perform count(*) from public.event_cover_photos;
    raise exception 'Guest metadata access unexpectedly permitted';
  exception when insufficient_privilege then null;
  end;
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000001.jpg');
do $$ declare affected integer; begin
  update public.event_cover_photos set object_path='10000000-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000001.jpg'
  where object_path='10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg';
  get diagnostics affected=row_count;
  if affected<>1 then raise exception 'Owner replacement did not update exactly one row'; end if;
  delete from public.event_cover_photos where object_path='10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg';
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Stale deletion removed new cover'; end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $$ begin
  if (select count(*) from storage.objects)<>1 or exists(select 1 from storage.objects where name like '%/aaaaaaaa-%') then raise exception 'Obsolete cover still visible to viewer'; end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ declare affected integer; begin
  delete from storage.objects where name like '%/aaaaaaaa-%';
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Unretired obsolete object deleted'; end if;
  if not public.retire_event_cover('10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg') then raise exception 'Retirement failed'; end if;
  begin
    update public.event_cover_photos set object_path='10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg';
    raise exception 'Retired path republished';
  exception when check_violation then null; end;
  delete from storage.objects where name like '%/aaaaaaaa-%';
  get diagnostics affected=row_count;
  if affected<>1 then raise exception 'Obsolete cover cleanup failed'; end if;
  begin
    insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg');
    raise exception 'Retired path reused';
  exception when insufficient_privilege then null; end;
  delete from public.event_cover_photos;
  get diagnostics affected=row_count;
  if affected<>1 then raise exception 'Owner metadata removal failed'; end if;
  if not public.retire_event_cover('10000000-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000001.jpg') then raise exception 'Unpublished path retirement failed'; end if;
  delete from storage.objects where name like '%/bbbbbbbb-%';
  get diagnostics affected=row_count;
  if affected<>1 then raise exception 'Removed cover cleanup failed'; end if;
end $$;

reset role;
select 'Activity cover PostgreSQL fixture: all policy assertions passed' as result;


-- Privileged orphan discovery and claim: old objects and previously retired paths
-- only, never linked or fresh uploads. Production Storage bytes are NOT deleted here.
do $$ begin
  if has_function_privilege('authenticated','public.event_cover_orphan_candidates(integer)','EXECUTE') or
     has_function_privilege('authenticated','public.claim_event_cover_orphan(text)','EXECUTE') or
     has_function_privilege('anon','public.retire_event_cover(text)','EXECUTE') or
     has_table_privilege('authenticated','private.event_cover_path_state','SELECT') then
    raise exception 'Excessive registry or cleanup privileges';
  end if;
end $$;
insert into storage.objects(bucket_id,name,created_at) values
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg',now()-interval '25 hours'),
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/dddddddd-0000-4000-8000-000000000001.jpg',now()),
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/eeeeeeee-0000-4000-8000-000000000001.jpg',now()-interval '25 hours'),
 ('event-cover-photos','10000000-0000-4000-8000-000000000003/ffffffff-0000-4000-8000-000000000001.jpg',now()-interval '25 hours');
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ begin
  if public.retire_event_cover('10000000-0000-4000-8000-000000000003/ffffffff-0000-4000-8000-000000000001.jpg') then raise exception 'Foreign object retired'; end if;
  begin
    insert into public.event_cover_photos values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/99999999-0000-4000-8000-000000000001.jpg');
    raise exception 'Missing object published';
  exception when check_violation then null; end;
end $$;
insert into public.event_cover_photos values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/eeeeeeee-0000-4000-8000-000000000001.jpg');
reset role;
delete from public.events where id='10000000-0000-4000-8000-000000000003';
set role service_role;
do $$ begin
  if (select count(*) from public.event_cover_orphan_candidates(100))<>2 then raise exception 'Candidate selection missed deleted event or included fresh/linked object'; end if;
  if (select count(*) from public.event_cover_orphan_candidates(1))<>1 then raise exception 'Candidate limit failed'; end if;
  if public.claim_event_cover_orphan('10000000-0000-4000-8000-000000000001/dddddddd-0000-4000-8000-000000000001.jpg') then raise exception 'Fresh upload claimed'; end if;
  if public.claim_event_cover_orphan('10000000-0000-4000-8000-000000000001/eeeeeeee-0000-4000-8000-000000000001.jpg') then raise exception 'Linked upload claimed'; end if;
  if not public.claim_event_cover_orphan('10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg') then raise exception 'Old orphan not claimed'; end if;
  if not public.claim_event_cover_orphan('10000000-0000-4000-8000-000000000003/ffffffff-0000-4000-8000-000000000001.jpg') then raise exception 'Deleted-event orphan not claimed'; end if;
  if not public.claim_event_cover_orphan('10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg') then raise exception 'Retired retry failed'; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ begin
  begin
    update public.event_cover_photos set object_path='10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg';
    raise exception 'Claimed path published before bytes deleted';
  exception when check_violation then null; end;
end $$;
reset role;
-- Leave event 1 available for the two-session race fixture.
delete from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000001';
select 'Activity cover retirement and orphan SQL assertions passed' as result;
