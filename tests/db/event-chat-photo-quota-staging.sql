-- On empty, isolated staging only. Use the same connection to set
-- zazimo.chat_quota_test to 'isolated-staging' before running this script.
-- Fixtures exercise the retention trigger as postgres and the public quota
-- as authenticated. No session, upload endpoint or writer key is created.
begin isolation level read committed;
set local lock_timeout='2s';
set local statement_timeout='15s';
set local search_path=pg_catalog;
do $quota$
declare
 host_id uuid:=gen_random_uuid();
 member_id uuid:=gen_random_uuid();
 outsider uuid:=gen_random_uuid();
 trip uuid:=gen_random_uuid();
 other_trip uuid:=gen_random_uuid();
 actor uuid;
 msg uuid;
 first_msg uuid;
 slots integer;
 actual jsonb;
 -- Same tiny JPEG as the offline event chat browser test.
 jpeg constant text:='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8ADf/Z';
begin
 if current_user<>'postgres'
    or current_setting('zazimo.chat_quota_test',true) is distinct from 'isolated-staging'
    or to_regclass('private.chat_staging_marker') is null
    or to_regclass('public.direct_messages') is not null
    or to_regclass('public.friendships') is not null
    or not exists(select from supabase_migrations.schema_migrations
      where version='20261222154654' and name='activity_chat_member_photo_quota')
    or exists(select from private.event_chat_photo_writer)
    or exists(select from auth.users) or exists(select from public.profiles)
    or exists(select from public.events) or exists(select from public.event_chat_messages)
    or exists(select from public.event_chat_photos)
    or exists(select from pg_trigger where not tgisinternal
      and tgrelid in ('auth.users'::regclass,'public.profiles'::regclass)) then
  raise exception 'Empty isolated chat staging with paused writer required';
 end if;

 insert into auth.users(id) values(host_id),(member_id),(outsider);
 insert into public.profiles(id) values(host_id),(member_id),(outsider);
 insert into public.premium_entitlements(user_id,valid_until) values(member_id,now()+interval '1 day');
 insert into public.events(id,organizer_id,title,starts_at) values
   (trip,host_id,'Fixture A',now()+interval '1 day'),
   (other_trip,host_id,'Fixture B',now()+interval '2 days');
 insert into public.event_participants(event_id,user_id) values(trip,member_id),(other_trip,member_id);

 foreach actor in array array[host_id,member_id,outsider] loop
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  set local role authenticated;
  if auth.uid() is distinct from actor then raise exception 'Test identity mismatch'; end if;
  if actor=outsider then
   begin
    perform public.my_event_chat_photo_quota(trip);
    raise exception 'Non-member received a quota';
   exception when insufficient_privilege then
    if sqlerrm<>'Chat publication denied' then raise; end if;
   end;
   set local role postgres;
   continue;
  end if;

  slots:=case when actor=host_id then 5 else 20 end;
  actual:=public.my_event_chat_photo_quota(trip);
  if actual is distinct from jsonb_build_object('used',0,'max_photos',slots) then
   raise exception 'Incorrect opening quota: %',actual;
  end if;
  set local role postgres;
  for i in 1..slots+1 loop
   -- Keep the writer paused. Seed synthetic retained rows only, with the
   -- authenticated subject still set for the message rate trigger.
   msg:=gen_random_uuid();
   if i=1 then first_msg:=msg; end if;
   insert into public.event_chat_messages(id,event_id,author_id,body) values(msg,trip,actor,'Fixture');
   begin
    insert into public.event_chat_photos(message_id,author_id,request_id,mime,image_base64)
     values(msg,actor,gen_random_uuid(),'image/jpeg',jpeg);
    if i>slots then raise exception 'Extra retained photo was accepted'; end if;
   exception when raise_exception then
    if i<>slots+1 or sqlerrm<>'chat_photo_limit' then raise; end if;
   end;
   if i=1 or i=slots+1 then
    set local role authenticated;
    actual:=public.my_event_chat_photo_quota(trip);
    if actual is distinct from jsonb_build_object('used',least(i,slots),'max_photos',slots) then
     raise exception 'Incorrect retained count: %',actual;
    end if;
    set local role postgres;
   end if;
  end loop;

  set local role authenticated;
  if public.my_event_chat_photo_quota(other_trip) is distinct from jsonb_build_object('used',0,'max_photos',slots) then
   raise exception 'Different chats shared an allowance';
  end if;
  set local role postgres;
  delete from public.event_chat_messages where id=first_msg and author_id=actor;
  set local role authenticated;
  if public.my_event_chat_photo_quota(trip) is distinct from jsonb_build_object('used',slots-1,'max_photos',slots) then
   raise exception 'Deletion did not free one slot';
  end if;
  set local role postgres;
  insert into public.event_chat_photos(message_id,author_id,request_id,mime,image_base64)
   values(msg,actor,gen_random_uuid(),'image/jpeg',jpeg);
  set local role authenticated;
  if public.my_event_chat_photo_quota(trip) is distinct from jsonb_build_object('used',slots,'max_photos',slots) then
   raise exception 'Replacement did not fill the slot';
  end if;
  set local role postgres;
 end loop;
 if exists(select from private.event_chat_photo_writer) then raise exception 'Writer must stay paused'; end if;
end $quota$;
select 'event_chat_photo_quota_checks_passed' as result;
rollback;
