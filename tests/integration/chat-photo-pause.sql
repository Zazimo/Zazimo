-- Run only after the two isolated Chromium clients exchange real photos.
\set ON_ERROR_STOP on
select (:'HOST'='127.0.0.1' and :'PORT'='54322'
  and to_regclass('public.local_event_chat_recent_direct') is not null
  and (select count(*)=2 from public.event_chat_photos)) as expected_stack \gset
select 1/(:'expected_stack'::boolean::int) as guarded;
-- The preceding storage test explicitly revokes the participant. Only the
-- organizer should retain access to these two messages before and after pause.
select e.organizer_id as actor,m.author_id as former,m.event_id as event
  from public.event_chat_photos f
  join public.event_chat_messages m on f.message_id=m.id
  join public.events e on e.id=m.event_id
  where m.author_id<>e.organizer_id
    and not exists(select 1 from public.event_participants p
      where p.event_id=e.id and p.user_id=m.author_id)
    and not exists(select 1 from public.event_coordinators c
      where c.event_id=e.id and c.user_id=m.author_id) \gset
select encode(sha256(convert_to(string_agg(f.image_base64||m.body,',' order by m.id),'UTF8')),'hex') as snapshot
  from public.event_chat_photos f join public.event_chat_messages m on m.id=f.message_id \gset
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',:'former',true) as local_actor \gset
select 1/((count(*)=0)::int) as former_denied_before from public.event_chat_photos;
select set_config('request.jwt.claim.sub',:'actor',true) as local_actor \gset
select 1/((count(*)=2)::int) as organizer_visible_before from public.event_chat_photos;
rollback;
\ir ../../supabase/chat-photos/pause.sql
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',:'former',true) as local_actor \gset
select 1/((count(*)=0)::int) as former_denied_after from public.event_chat_photos;
select set_config('request.jwt.claim.sub',:'actor',true) as local_actor,
       set_config('zazimo.local_event',:'event',true) as local_event \gset
do $paused$
declare
  image text;
begin
  if has_table_privilege('authenticated','public.event_chat_photos','insert') then
    raise exception 'Direct writes should be denied';
  end if;
  if has_table_privilege('authenticated','private.event_chat_photo_writer','select') then
    raise exception 'Writer keys must remain private';
  end if;
  if has_table_privilege('anon','public.event_chat_photos','select') then
    raise exception 'Anonymous photo access must remain disabled';
  end if;
  if (select count(*) from public.event_chat_photos)<>2 then
    raise exception 'Organizer lost access after pause';
  end if;
  select image_base64 into strict image from public.event_chat_photos limit 1;
  begin
    perform public.send_event_chat_photo(current_setting('zazimo.local_event')::uuid,gen_random_uuid(),
      'Paused','image/png',image,extract(epoch from now())::bigint+50,repeat('0',64));
    raise exception 'Paused upload succeeded';
  exception when insufficient_privilege then
    if sqlerrm<>'Photo publication disabled' then raise; end if;
  end;
  if (select count(*) from public.event_chat_messages)<>2 then raise exception 'Orphan after pause'; end if;
end $paused$;
select 1 / ((encode(sha256(convert_to(string_agg(f.image_base64||m.body,',' order by m.id),'UTF8')),'hex')
    is not distinct from :'snapshot')::int) as unchanged
  from public.event_chat_photos f join public.event_chat_messages m on m.id=f.message_id;
rollback;
\echo 'Paused writes rejected. Organizer retains identical messages and images. Former member still denied.'
