-- Empty, marked staging project only, after install.sql and staging-chat.sql, before provisioning.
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
  other_activity uuid := gen_random_uuid();
  text_id uuid;
  photo_id uuid;
  request_id uuid := gen_random_uuid();
  image constant text := 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVR4nGMUqfjAwMDAwMDAxAADABoYAYBDiWchAAAAAElFTkSuQmCC';
  caption constant text := 'Staging photo';
  expires bigint;
  proof text;
  receipt jsonb;
  finished boolean := false;
  self_leave boolean := has_table_privilege('authenticated','public.event_participants','DELETE');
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
      values (activity,organizer,'Chat smoke test',now()+interval '1 day'),
             (other_activity,organizer,'Different activity',now()+interval '1 day');
    insert into public.event_participants(event_id,user_id)
      values (activity,participant),(other_activity,participant);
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
    insert into public.event_chat_messages(event_id,author_id,body) values (activity,participant,'Hello') returning id into text_id;
    perform set_config('request.jwt.claim.sub',organizer::text,true);
    if self_leave then
      if not exists(select from public.event_participants where event_id=activity and user_id=participant)
        then raise exception 'Attendance missing before cross-account delete'; end if;
      delete from public.event_participants where event_id=activity and user_id=participant;
      if found then raise exception 'Organizer removed another attendee'; end if;
    end if;
    if not exists (select 1 from public.event_chat_messages where event_id=activity
      and author_id=participant and body='Hello') then raise exception 'Missing text'; end if;
    receipt := public.send_event_chat_photo(activity,request_id,caption,'image/png',image,expires,proof);
    if receipt->>'id' is null or receipt is distinct from
      public.send_event_chat_photo(activity,request_id,caption,'image/png',image,expires,proof) then
      raise exception 'Retry did not return the same receipt';
    end if;
    photo_id := (receipt->>'id')::uuid;
    -- In the disposable CI database there is no billing authority. Exercise
    -- the real activity RPC up to five, then retract and reuse the freed slot.
    if current_database()='zazimo_chat_staging_test' then
      declare
        extra_request uuid; extra_proof text; extra_message uuid;
      begin
        for i in 2..6 loop
          execute format('set local role %I',admin_role);
          extra_request:=gen_random_uuid();
          select encode(extensions.hmac(convert_to(concat_ws(chr(10),'zazimo-chat-v1',
            organizer::text,activity::text,extra_request::text,expires::text,
            encode(sha256(convert_to(caption,'UTF8')),'hex'),'image/png',
            encode(sha256(convert_to(image,'UTF8')),'hex')),'UTF8'),signing_key,'sha256'),'hex')
            into strict extra_proof from private.event_chat_photo_writer where singleton;
          set local role authenticated;
          if i=6 then
            if receipt is distinct from public.send_event_chat_photo(activity,request_id,caption,'image/png',image,expires,proof)
              then raise exception 'Idempotent photo retry failed at quota'; end if;
            begin
              perform public.send_event_chat_photo(activity,extra_request,caption,'image/png',image,expires,extra_proof);
              raise exception 'Free activity RPC accepted photo 6';
            exception when sqlstate 'P0001' then
              if sqlerrm<>'chat_photo_limit' then raise; end if;
            end;
            if (select count(*) from public.event_chat_messages)<>6 or (select count(*) from public.event_chat_photos)<>5
              then raise exception 'Activity photo rejection did not roll back its caption'; end if;
            delete from public.event_chat_messages where id=extra_message;
            if not found then raise exception 'Activity retraction at limit failed'; end if;
          end if;
          extra_message := (public.send_event_chat_photo(activity,extra_request,caption,'image/png',image,expires,extra_proof)->>'id')::uuid;
        end loop;
        if (select count(*) from public.event_chat_photos)<>5 then raise exception 'Freed activity slot not reused'; end if;
        raise exception using errcode='ZC005', message='Discard activity quota rows';
      exception when sqlstate 'ZC005' then null;
      end;
    end if;
    begin
      insert into public.event_chat_pins(event_id,message_id) values (other_activity,photo_id);
      raise exception 'Cross-event pin accepted for organizer of both activities';
    exception when insufficient_privilege or foreign_key_violation then null;
    end;
    insert into public.event_chat_pins(event_id,message_id) values (activity,photo_id);
    perform set_config('request.jwt.claim.sub',unenrolled::text,true);
    if exists(select from public.profiles) or exists(select from public.events)
      or exists(select from public.event_chat_photos) or exists(select from public.event_chat_pins)
      then raise exception 'Uninvited signup admitted'; end if;
    perform set_config('request.jwt.claim.sub',outsider::text,true);
    if exists (select from public.event_chat_photos) or exists(select from public.event_chat_messages)
      or exists(select from public.event_chat_pins) then raise exception 'Outsider saw chat'; end if;
    begin
      insert into public.event_announcement_reads(user_id,message_id) values (outsider,photo_id);
      raise exception 'Outsider acknowledged a hidden pin';
    exception when insufficient_privilege then null;
    end;
    begin
      insert into public.event_chat_mutes(user_id,event_id) values (outsider,activity);
      raise exception 'Outsider muted a hidden chat';
    exception when insufficient_privilege then null;
    end;
    begin
      insert into public.event_chat_messages(event_id,author_id,body) values (activity,outsider,'Outsider');
      raise exception 'Outsider could post';
    exception when insufficient_privilege then null;
    end;
    perform set_config('request.jwt.claim.sub',participant::text,true);
    if self_leave then
      -- A participant without any other role immediately loses membership in
      -- that event only. The client cannot restore attendance or grant roles.
      delete from public.event_participants where event_id=other_activity and user_id=participant;
      if not found or private.chat_member(other_activity) or not private.chat_member(activity)
        then raise exception 'Leaving as participant did not isolate the selected activity'; end if;
      begin
        insert into public.event_participants(event_id,user_id) values(other_activity,participant);
        raise exception 'Participant could re-enroll without an invitation';
      exception when insufficient_privilege then null;
      end;
      begin
        insert into public.event_coordinators(event_id,user_id) values(other_activity,participant);
        raise exception 'Participant assigned a coordinator role';
      exception when insufficient_privilege then null;
      end;
    end if;
    if (select count(*) from public.event_chat_messages)<>2 or
      not exists (select 1 from public.event_chat_photos where message_id=(receipt->>'id')::uuid
        and image_base64=image and author_id=organizer) then raise exception 'Missing recipient image'; end if;

    if not exists(select from public.event_chat_pins where event_id=activity and message_id=photo_id)
      then raise exception 'Participant missing visible pin'; end if;
    begin
      insert into public.event_chat_pins(event_id,message_id) values (activity,text_id)
        on conflict(event_id) do update set event_id=excluded.event_id,message_id=excluded.message_id;
      raise exception 'Participant replaced a pin';
    exception when insufficient_privilege then null;
    end;
    delete from public.event_chat_pins where event_id=activity;
    if found then raise exception 'Participant removed a pin'; end if;
    begin
      insert into public.event_announcement_reads(user_id,message_id) values (organizer,photo_id);
      raise exception 'Participant acknowledged on behalf of someone else';
    exception when insufficient_privilege then null;
    end;
    begin
      insert into public.event_announcement_reads(user_id,message_id) values (participant,text_id);
      raise exception 'Participant acknowledged an unpinned message';
    exception when insufficient_privilege then null;
    end;
    insert into public.event_announcement_reads(user_id,message_id) values (participant,photo_id);
    insert into public.event_announcement_reads(user_id,message_id) values (participant,photo_id)
      on conflict (user_id,message_id) do nothing;
    insert into public.event_chat_mutes(user_id,event_id,muted) values(participant,activity,true);
    insert into public.event_chat_mutes(user_id,event_id,muted) values(participant,activity,false)
      on conflict (user_id,event_id) do update set user_id=excluded.user_id,
        event_id=excluded.event_id, muted=excluded.muted;
    if (select count(*) from public.event_announcement_reads)<>1 or
      not exists(select from public.event_chat_mutes where not muted)
      then raise exception 'Own acknowledgement or mute missing'; end if;
    perform set_config('request.jwt.claim.sub',organizer::text,true);
    if exists(select from public.event_announcement_reads) or exists(select from public.event_chat_mutes)
      then raise exception 'Organizer saw another account preference'; end if;
    perform set_config('request.jwt.claim.sub',participant::text,true);

    execute format('set local role %I',admin_role);
    insert into private.chat_blocks(blocker_id,blocked_id) values (organizer,participant);
    set local role authenticated;
    if exists(select from public.event_chat_photos) or exists(select from public.event_chat_messages)
      or exists(select from public.event_chat_pins) or exists(select from public.event_announcement_reads)
      or exists(select from public.event_chat_mutes) then raise exception 'Blocked member saw chat'; end if;
    execute format('set local role %I',admin_role);
    delete from private.chat_blocks where blocker_id=organizer and blocked_id=participant;
    insert into public.event_coordinators(event_id,user_id) values(activity,participant);
    insert into private.chat_suspensions(user_id,expires_at) values(participant,now()+interval '1 hour');
    set local role authenticated;
    if not exists(select from public.event_chat_photos) or not exists(select from public.event_chat_pins)
      then raise exception 'Unblock failed'; end if;
    delete from public.event_chat_pins where event_id=activity;
    if found then raise exception 'Suspended coordinator unpinned a message'; end if;
    begin
      insert into public.event_chat_messages(event_id,author_id,body) values (activity,participant,'Suspended');
      raise exception 'Suspended member could post';
    exception when insufficient_privilege then null;
    end;
    execute format('set local role %I',admin_role);
    delete from private.chat_suspensions where user_id=participant;
    if self_leave then
      set local role authenticated;
      delete from public.event_participants where event_id=activity and user_id=participant;
      if not found or exists(select from public.event_participants where event_id=activity and user_id=participant)
        or not exists(select from public.event_coordinators where event_id=activity and user_id=participant)
        then raise exception 'Leaving changed the independent coordinator assignment'; end if;
      delete from public.event_participants where event_id=activity and user_id=participant;
      if found then raise exception 'Duplicate leave removed another row'; end if;
    else
      -- Hosted staging keeps enrollment and withdrawal administrator-only.
      delete from public.event_participants where event_id=activity and user_id=participant;
      set local role authenticated;
    end if;
    if not exists(select from public.event_chat_photos) then raise exception 'Coordinator lost access'; end if;
    insert into public.event_chat_pins(event_id,message_id) values (activity,text_id)
      on conflict(event_id) do update set event_id=excluded.event_id,message_id=excluded.message_id;
    if not exists(select from public.event_chat_pins where message_id=text_id)
      or exists(select from public.event_announcement_reads)
      then raise exception 'Pin replacement did not update announcement visibility'; end if;
    delete from public.event_chat_pins where event_id=activity;
    if not found then raise exception 'Coordinator could not unpin'; end if;
    insert into public.event_chat_pins(event_id,message_id) values (activity,photo_id);
    execute format('set local role %I',admin_role);
    delete from public.event_coordinators where event_id=activity and user_id=participant;
    set local role authenticated;
    if private.chat_member(activity) then raise exception 'Membership persisted after last role removal'; end if;
    if exists (select 1 from public.event_chat_photos) or exists (select 1 from public.event_chat_messages)
      or exists(select from public.event_chat_pins) or exists(select from public.event_announcement_reads)
      or exists(select from public.event_chat_mutes)
      then raise exception 'Former member retained read access'; end if;
    delete from public.event_chat_pins where event_id=activity;
    if found then raise exception 'Former coordinator removed a pin'; end if;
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
      or exists(select from public.event_chat_pins) or exists(select from public.event_announcement_reads)
      or (select count(*) from private.event_chat_photo_retractions)<>1 then
      raise exception 'Unexpected records after retraction or pause';
    end if;
    finished := true;
    raise exception using errcode='ZC001', message='Discard synthetic chat fixture';
  exception when sqlstate 'ZC001' then
    if not finished then raise; end if;
  end;
  if exists (select 1 from auth.users) or exists (select 1 from public.events)
    or exists(select from public.event_participants) or exists(select from public.event_coordinators)
    or exists (select 1 from private.event_chat_photo_writer)
    or exists (select 1 from private.event_chat_photo_retractions)
    or exists (select 1 from public.event_chat_messages) or exists (select 1 from public.event_chat_photos)
    or exists(select from public.event_chat_pins) or exists(select from public.event_announcement_reads)
    or exists(select from public.event_chat_mutes)
    then raise exception 'Fixture cleanup failed'; end if;
end $smoke$;
select 'passed' as simulated_chat_roles_and_rollback;
rollback;
