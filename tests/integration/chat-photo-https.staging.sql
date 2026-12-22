-- Empty, marked staging project only, after install.sql and before provisioning.
-- Simulated Auth claims and an in-database signer. No real login, HTTP or server.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';
do $smoke$
declare
  admin_role name := current_user;
  organizer uuid := gen_random_uuid();
  participant uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  unenrolled uuid := gen_random_uuid();
  activity uuid := gen_random_uuid();
  request_id uuid := gen_random_uuid();
  image constant text := 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVR4nGMUqfjAwMDAwMDAxAADABoYAYBDiWchAAAAAElFTkSuQmCC';
  caption constant text := 'Staging photo';
  expires bigint;
  proof text;
  receipt jsonb;
  finished boolean := false;
begin
  if to_regclass('private.chat_staging_marker') is null then
    raise exception 'Missing isolated chat staging marker';
  end if;
  if row_security_active('auth.users'::regclass) or row_security_active('public.events'::regclass)
    or row_security_active('private.event_chat_photo_writer'::regclass)
    or exists (select 1 from auth.users) or exists (select 1 from public.events)
    or exists (select 1 from private.event_chat_photo_writer)
    or exists (select 1 from public.event_chat_messages)
    or exists (select 1 from private.event_chat_photo_retractions) then
    raise exception 'Empty staging project with no signer required';
  end if;

  -- Keep the fixture in a subtransaction even if a client commits the outer one.
  begin
    insert into auth.users(id) values (organizer),(participant),(outsider),(unenrolled);
    insert into public.profiles(id) values (organizer),(participant),(outsider);
    insert into public.events(id,organizer_id,title,starts_at)
      values (activity,organizer,'Chat smoke test',now()+interval '1 day');
    insert into public.event_participants(event_id,user_id) values (activity,participant);
    expires := floor(extract(epoch from clock_timestamp()))::bigint+60;
    -- One disposable key, never returned to the caller or to the simulated user.
    insert into private.event_chat_photo_writer(signing_key) values (extensions.gen_random_bytes(32))
      returning encode(extensions.hmac(convert_to(concat_ws(chr(10),'zazimo-chat-v1',
        organizer::text,activity::text,request_id::text,expires::text,
        encode(sha256(convert_to(caption,'UTF8')),'hex'),'image/png',
        encode(sha256(convert_to(image,'UTF8')),'hex')),'UTF8'),signing_key,'sha256'),'hex') into proof;

    set local role authenticated;
    perform set_config('request.jwt.claim.sub',participant::text,true);
    if auth.uid() is distinct from participant then raise exception 'Simulated identity failed'; end if;
    insert into public.event_chat_messages(event_id,author_id,body) values (activity,participant,'Hello');
    perform set_config('request.jwt.claim.sub',organizer::text,true);
    if not exists (select 1 from public.event_chat_messages where event_id=activity
      and author_id=participant and body='Hello') then raise exception 'Missing text'; end if;
    receipt := public.send_event_chat_photo(activity,request_id,caption,'image/png',image,expires,proof);
    if receipt->>'id' is null or receipt is distinct from
      public.send_event_chat_photo(activity,request_id,caption,'image/png',image,expires,proof) then
      raise exception 'Retry did not return the same receipt';
    end if;
    perform set_config('request.jwt.claim.sub',unenrolled::text,true);
    if exists(select from public.profiles) or exists(select from public.events)
      or exists(select from public.event_chat_photos) then raise exception 'Uninvited signup admitted'; end if;
    perform set_config('request.jwt.claim.sub',outsider::text,true);
    if exists (select from public.event_chat_photos) or exists(select from public.event_chat_messages)
      then raise exception 'Outsider saw chat'; end if;
    begin
      insert into public.event_chat_messages(event_id,author_id,body) values (activity,outsider,'Outsider');
      raise exception 'Outsider could post';
    exception when insufficient_privilege then null;
    end;
    perform set_config('request.jwt.claim.sub',participant::text,true);
    if (select count(*) from public.event_chat_messages)<>2 or
      not exists (select 1 from public.event_chat_photos where message_id=(receipt->>'id')::uuid
        and image_base64=image and author_id=organizer) then raise exception 'Missing recipient image'; end if;

    execute format('set local role %I',admin_role);
    insert into private.chat_blocks(blocker_id,blocked_id) values (organizer,participant);
    set local role authenticated;
    if exists(select from public.event_chat_photos) or exists(select from public.event_chat_messages)
      then raise exception 'Blocked member saw chat'; end if;
    execute format('set local role %I',admin_role);
    delete from private.chat_blocks where blocker_id=organizer and blocked_id=participant;
    insert into private.chat_suspensions(user_id,expires_at) values(participant,now()+interval '1 hour');
    set local role authenticated;
    if not exists(select from public.event_chat_photos) then raise exception 'Unblock failed'; end if;
    begin
      insert into public.event_chat_messages(event_id,author_id,body) values (activity,participant,'Suspended');
      raise exception 'Suspended member could post';
    exception when insufficient_privilege then null;
    end;
    execute format('set local role %I',admin_role);
    delete from private.chat_suspensions where user_id=participant;
    insert into public.event_coordinators(event_id,user_id) values(activity,participant);
    delete from public.event_participants where event_id=activity and user_id=participant;
    set local role authenticated;
    if not exists(select from public.event_chat_photos) then raise exception 'Coordinator lost access'; end if;
    execute format('set local role %I',admin_role);
    delete from public.event_coordinators where event_id=activity and user_id=participant;
    set local role authenticated;
    if exists (select 1 from public.event_chat_photos) or exists (select 1 from public.event_chat_messages)
      then raise exception 'Former member retained read access'; end if;
    perform set_config('request.jwt.claim.sub',organizer::text,true);
    delete from public.event_chat_messages where id=(receipt->>'id')::uuid;
    if not found then raise exception 'Organizer could not retract image'; end if;
    begin
      perform public.send_event_chat_photo(activity,request_id,caption,'image/png',image,expires,proof);
      raise exception 'Retracted message replayed';
    exception when insufficient_privilege then
      if sqlerrm<>'Message already removed' then raise; end if;
    end;

    execute format('set local role %I',admin_role);
    delete from private.event_chat_photo_writer where singleton;
    set local role authenticated;
    begin
      perform public.send_event_chat_photo(activity,gen_random_uuid(),caption,'image/png',image,expires,proof);
      raise exception 'Paused upload accepted';
    exception when insufficient_privilege then
      if sqlerrm<>'Photo publication disabled' then raise; end if;
    end;
    execute format('set local role %I',admin_role);
    if (select count(*) from public.event_chat_messages)<>1 or exists (select 1 from public.event_chat_photos)
      or (select count(*) from private.event_chat_photo_retractions)<>1 then
      raise exception 'Unexpected records after retraction or pause';
    end if;
    finished := true;
    raise exception using errcode='ZC001', message='Discard synthetic chat fixture';
  exception when sqlstate 'ZC001' then
    if not finished then raise; end if;
  end;
  if exists (select 1 from auth.users) or exists (select 1 from public.events)
    or exists (select 1 from private.event_chat_photo_writer)
    or exists (select 1 from private.event_chat_photo_retractions)
    or exists (select 1 from public.event_chat_messages) or exists (select 1 from public.event_chat_photos)
    then raise exception 'Fixture cleanup failed'; end if;
end $smoke$;
select 'passed' as simulated_chat_roles_and_rollback;
rollback;
