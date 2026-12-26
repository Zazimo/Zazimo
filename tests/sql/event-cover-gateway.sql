do $$ begin
  if has_function_privilege('authenticated','public.reserve_event_cover_upload(uuid,uuid)','EXECUTE') or
     has_function_privilege('anon','public.reserve_event_cover_upload(uuid,uuid)','EXECUTE') or
     has_table_privilege('authenticated','private.event_cover_upload_limits','SELECT') then
    raise exception 'Upload reservation or counters exposed';
  end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ begin
  begin
    insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000001/33333333-0000-4000-8000-000000000001.jpg');
    raise exception 'Owner bypassed image gateway';
  exception when insufficient_privilege then null; end;
end $$;
-- Restrictive rules must not break uploads to an unrelated bucket.
insert into storage.objects(bucket_id,name) values ('event-attachments','synthetic-file.pdf');
set role service_role;
do $$ declare p text; begin
 if public.reserve_event_cover_upload('00000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001') is not null then raise exception 'Foreign reservation granted'; end if;
 if public.reserve_event_cover_upload('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002') is not null then raise exception 'Group event reservation granted'; end if;
 for i in 1..5 loop
  p:=public.reserve_event_cover_upload('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001');
  if p is null or p !~ '^10000000-0000-4000-8000-000000000001/[0-9a-f-]{36}[.]jpg$' then raise exception 'Valid reservation denied'; end if;
 end loop;
 if public.reserve_event_cover_upload('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001') is not null then raise exception 'Burst quota exceeded'; end if;
end $$;
reset role;
update private.event_cover_upload_limits set burst_started_at=now()-interval '16 minutes';
set role service_role;
do $$ begin
 if public.reserve_event_cover_upload('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001') is null then raise exception 'Burst quota did not reset'; end if;
end $$;
reset role;
update private.event_cover_upload_limits set burst_started_at=now()-interval '16 minutes',day_count=20;
set role service_role;
do $$ begin
 if public.reserve_event_cover_upload('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001') is not null then raise exception 'Daily quota exceeded'; end if;
end $$;
reset role;
update private.event_cover_upload_limits set burst_started_at=now()-interval '16 minutes',day_started_at=now()-interval '25 hours';
set role service_role;
do $$ begin
 if public.reserve_event_cover_upload('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001') is null then raise exception 'Daily quota did not reset'; end if;
end $$;
reset role;
-- Simulate a trusted service upload: a valid object still needs owner publication.
insert into storage.objects(bucket_id,name) values ('event-cover-photos','10000000-0000-4000-8000-000000000001/33333333-0000-4000-8000-000000000001.jpg');
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
update public.event_cover_photos set object_path='10000000-0000-4000-8000-000000000001/33333333-0000-4000-8000-000000000001.jpg';
do $$ begin
 if not exists(select 1 from public.event_cover_photos where object_path like '%/33333333-%') then raise exception 'Owner cannot publish trusted upload'; end if;
end $$;
reset role;
delete from auth.users where id='00000000-0000-4000-8000-000000000001';
do $$ begin
 if exists(select 1 from private.event_cover_upload_limits where user_id='00000000-0000-4000-8000-000000000001') then raise exception 'Quota record not removed on account deletion'; end if;
end $$;
select 'Activity cover gateway SQL authorization and quota assertions passed' as result;
