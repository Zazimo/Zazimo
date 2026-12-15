-- Synthetic PostgreSQL fixture only; exercises the separate retirement draft.
do $fixture$ begin
  if current_database() <> 'zazimo_cover_ci' then raise exception 'Disposable database required'; end if;
end $fixture$;
-- The preceding RLS suite removed both of its covers. Create new synthetic
-- objects with controlled age, including an unrelated bucket.
insert into storage.objects(bucket_id,name,created_at) values
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg',now()-interval '48 hours'),
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/dddddddd-0000-4000-8000-000000000001.jpg',now()-interval '72 hours'),
 ('event-cover-photos','10000000-0000-4000-8000-000000000001/eeeeeeee-0000-4000-8000-000000000001.jpg',now()),
 ('event-attachments','10000000-0000-4000-8000-000000000001/ffffffff-0000-4000-8000-000000000001.jpg',now()-interval '96 hours');

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
insert into public.event_cover_photos(event_id,object_path)
values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/dddddddd-0000-4000-8000-000000000001.jpg');
do $owner$ declare affected integer; begin
  delete from storage.objects where name like '%/cccccccc-%';
  get diagnostics affected=row_count;
  if affected<>0 then raise exception 'Unclaimed object could be deleted before retirement'; end if;
  begin
    perform public.claim_event_cover_cleanup(1);
    raise exception 'Authenticated caller could claim cleanup';
  exception when insufficient_privilege then null;
  end;
end $owner$;
set role anon;
do $anon$ begin
  begin
    perform public.claim_event_cover_cleanup(1);
    raise exception 'Anonymous caller could claim cleanup';
  exception when insufficient_privilege then null;
  end;
end $anon$;
set role service_role;
do $service$ declare claimed text[]; begin
  select array_agg(path order by path) into claimed from public.claim_event_cover_cleanup(1);
  if claimed is distinct from array['10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg'] then
    raise exception 'Expected only aged orphan, got %',claimed;
  end if;
  select array_agg(path order by path) into claimed from public.claim_event_cover_cleanup(100);
  if claimed is distinct from array['10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg'] then
    raise exception 'Retry included published, fresh, or unrelated object: %',claimed;
  end if;
end $service$;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
do $other$ begin
  if private.event_cover_owned_retired('10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg') then
    raise exception 'Foreign caller can probe retirement';
  end if;
end $other$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $terminal$ declare affected integer; begin
  begin
    update public.event_cover_photos set object_path='10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg';
    raise exception 'Retired path could be republished';
  exception when check_violation then null;
  end;
  if not exists(select 1 from public.event_cover_photos where object_path='10000000-0000-4000-8000-000000000001/dddddddd-0000-4000-8000-000000000001.jpg') then
    raise exception 'Rejected replacement lost published metadata';
  end if;
  delete from storage.objects where name like '%/cccccccc-%';
  get diagnostics affected=row_count;
  if affected<>1 then raise exception 'Owner cannot remove retired object'; end if;
  begin
    insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000001/cccccccc-0000-4000-8000-000000000001.jpg');
    raise exception 'Retired path could be uploaded again';
  exception when insufficient_privilege then null;
  end;
  delete from public.event_cover_photos where object_path like '%/dddddddd-%';
  get diagnostics affected=row_count;
  if affected<>1 then raise exception 'Metadata removal failed'; end if;
end $terminal$;

-- Deleting an event must also retire its current cover via the cascading FK.
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);
insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000003/aaaaaaaa-0000-4000-8000-000000000003.jpg');
insert into public.event_cover_photos(event_id,object_path)
values ('10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000003/aaaaaaaa-0000-4000-8000-000000000003.jpg');
reset role;
delete from public.events where id='10000000-0000-4000-8000-000000000003';
set role service_role;
do $cascade$ declare claimed text[]; begin
  select array_agg(path order by path) into claimed from public.claim_event_cover_cleanup(100);
  if claimed is distinct from array[
    '10000000-0000-4000-8000-000000000001/dddddddd-0000-4000-8000-000000000001.jpg',
    '10000000-0000-4000-8000-000000000003/aaaaaaaa-0000-4000-8000-000000000003.jpg'
  ] then raise exception 'Expected removed/cascaded covers only: %',claimed; end if;
end $cascade$;
reset role;
select 'Activity cover retirement fixture: all policy assertions passed' as result;
