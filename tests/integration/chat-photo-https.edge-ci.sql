-- Disposable PostgreSQL only. No external auth, credentials, or user files.
\set ON_ERROR_STOP on
select (current_database()='zazimo_chat_staging_test' and :'HOST'='127.0.0.1'
    and current_user='postgres' and :'zazimo_disposable_pair'='local-only'
    and (select scope from private.chat_staging_marker)='activity-chat-v1'
    and not exists(select from auth.users) and not exists(select from public.events)
    and not exists(select from private.event_chat_photo_writer)
    and to_regclass('public.premium_entitlements') is null) as isolated \gset
select 1/(:'isolated'::boolean::int) as guarded;
begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';
do $test$
declare
  host_id uuid := gen_random_uuid();
  sender uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  activity uuid := gen_random_uuid();
  other_activity uuid := gen_random_uuid();
  request_id uuid := gen_random_uuid();
  last_request uuid;
  -- Same 3x2 synthetic JPEG as photo-test-fixtures.mjs.
  image constant text := '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8ADf/Z';
  caption constant text := '  Výlet 📷  ';
  ticket jsonb;
  last_ticket jsonb;
  receipt jsonb;
  last_receipt jsonb;
  api_role name;
  signing_rpc constant regprocedure := 'public.authorize_event_chat_jpeg(uuid,uuid,uuid,text,text)'::regprocedure;
  signing_helper constant regprocedure := 'private.authorize_event_chat_jpeg(uuid,uuid,uuid,text,text)'::regprocedure;
  quota_rpc constant regprocedure := 'public.my_event_chat_photo_quota(uuid)'::regprocedure;
begin
  foreach api_role in array array['anon','authenticated','service_role']::name[] loop
    if has_function_privilege(api_role,signing_rpc,'execute') is distinct from (api_role='service_role')
      or has_function_privilege(api_role,signing_helper,'execute') is distinct from (api_role='service_role')
      or has_function_privilege(api_role,quota_rpc,'execute') is distinct from (api_role='authenticated')
      or has_function_privilege(api_role,'private.chat_photo_limit_for(uuid)','execute')
      or has_table_privilege(api_role,'private.event_chat_photo_writer','SELECT,INSERT,UPDATE,DELETE') then
      raise exception 'Unexpected photo privileges for %',api_role;
    end if;
  end loop;

  insert into auth.users(id) values(host_id),(sender),(outsider);
  insert into public.profiles(id) values(host_id),(sender),(outsider);
  insert into public.events(id,organizer_id,title,starts_at) values
    (activity,host_id,'Fixture',now()+interval '1 day'),
    (other_activity,host_id,'Separate fixture',now()+interval '1 day');
  insert into public.event_participants(event_id,user_id) values(activity,sender);
  insert into public.event_coordinators(event_id,user_id) values(other_activity,sender);
  insert into private.event_chat_photo_writer(signing_key) values(extensions.gen_random_bytes(32));

  perform set_config('request.jwt.claim.sub',sender::text,true);
  foreach api_role in array array['anon','authenticated']::name[] loop
    execute format('set local role %I',api_role);
    begin
      perform public.authorize_event_chat_jpeg(sender,activity,request_id,caption,image);
      raise exception 'Browser role minted a receipt';
    exception when insufficient_privilege then null;
    end;
  end loop;
  if public.my_event_chat_photo_quota(activity) is distinct from '{"used":0,"max_photos":5}'::jsonb then
    raise exception 'Isolated activity without a plan authority must default to Free';
  end if;
  perform set_config('request.jwt.claim.sub',outsider::text,true);
  begin
    perform public.my_event_chat_photo_quota(activity);
    raise exception 'Unenrolled member read quota';
  exception when insufficient_privilege then
    if sqlerrm<>'Chat publication denied' then raise; end if;
  end;

  perform set_config('request.jwt.claim.sub',sender::text,true);
  set local role postgres;
  insert into private.chat_suspensions(user_id,expires_at) values(sender,now()+interval '1 hour');
  set local role authenticated;
  begin
    perform public.my_event_chat_photo_quota(activity);
    raise exception 'Suspended member read quota';
  exception when insufficient_privilege then
    if sqlerrm<>'Chat publication denied' then raise; end if;
  end;
  set local role postgres;
  delete from private.chat_suspensions where user_id=sender;
  insert into private.chat_blocks(blocker_id,blocked_id) values(host_id,sender);
  set local role authenticated;
  begin
    perform public.my_event_chat_photo_quota(activity);
    raise exception 'Blocked member read quota';
  exception when insufficient_privilege then
    if sqlerrm<>'Chat publication denied' then raise; end if;
  end;
  set local role postgres;
  delete from private.chat_blocks where blocked_id=sender;

  -- Mirror the server-owned plan source in this transaction only. Giving
  -- Premium to the organizer must leave the sender's allowance at five.
  create table public.premium_entitlements(user_id uuid primary key,valid_until timestamptz not null);
  alter table public.premium_entitlements enable row level security;
  revoke all on public.premium_entitlements from public,anon,authenticated,service_role;
  grant select on public.premium_entitlements to authenticated;
  create policy entitlement_own on public.premium_entitlements for select to authenticated
    using (user_id=(select auth.uid()));
  insert into public.premium_entitlements values(host_id,now()+interval '1 hour');

  -- Each send crosses both real RPC boundaries and all member policies.
  for i in 1..21 loop
    request_id:=gen_random_uuid();
    set local role service_role;
    ticket:=public.authorize_event_chat_jpeg(sender,activity,request_id,caption,image);
    if not (ticket ?& array['mac','expires']) or ticket - 'mac' - 'expires' <> '{}'::jsonb then
      raise exception 'Unexpected server receipt shape';
    end if;
    set local role authenticated;
    if i=1 then
      perform set_config('request.jwt.claim.sub',outsider::text,true);
      begin
        perform public.send_event_chat_photo(activity,request_id,caption,'image/jpeg',image,
          (ticket->>'expires')::bigint,ticket->>'mac');
        raise exception 'Unenrolled member posted with a receipt';
      exception when insufficient_privilege then
        if sqlerrm<>'Chat publication denied' then raise; end if;
      end;
      perform set_config('request.jwt.claim.sub',sender::text,true);
    end if;
    if i in (6,21) then
      if public.my_event_chat_photo_quota(activity) is distinct from
        jsonb_build_object('used',i-1,'max_photos',i-1) then
        raise exception 'Unexpected quota on attempt %',i;
      end if;
      if last_receipt is distinct from public.send_event_chat_photo(activity,last_request,caption,
          'image/jpeg',image,(last_ticket->>'expires')::bigint,last_ticket->>'mac') then
        raise exception 'Retry failed at capacity';
      end if;
      begin
        perform public.send_event_chat_photo(activity,request_id,caption,'image/jpeg',image,
          (ticket->>'expires')::bigint,ticket->>'mac');
        raise exception 'Accepted excess photo %',i;
      exception when sqlstate 'P0001' then
        if sqlerrm<>'chat_photo_limit' then raise; end if;
      end;
      if (select count(*) from public.event_chat_messages)<>i-1
          or (select count(*) from public.event_chat_photos)<>i-1 then
        raise exception 'Failed photo left a message or payload';
      end if;
      exit when i=21;
      set local role postgres;
      insert into public.premium_entitlements values(sender,now()+interval '1 hour');
      set local role authenticated;
      if public.my_event_chat_photo_quota(activity) is distinct from '{"used":5,"max_photos":20}'::jsonb then
        raise exception 'Existing photos missing after upgrade';
      end if;
    end if;
    receipt:=public.send_event_chat_photo(activity,request_id,caption,'image/jpeg',image,
      (ticket->>'expires')::bigint,ticket->>'mac');
    if receipt->>'id' is null or (receipt->>'author_id')::uuid is distinct from sender
        or (receipt->>'event_id')::uuid is distinct from activity then
      raise exception 'Unexpected member receipt';
    end if;
    last_request:=request_id;
    last_ticket:=ticket;
    last_receipt:=receipt;
  end loop;

  -- A coordinator's other conversation and another author's count are independent.
  if public.my_event_chat_photo_quota(other_activity) is distinct from '{"used":0,"max_photos":20}'::jsonb
    then raise exception 'Mixed activities'; end if;
  perform set_config('request.jwt.claim.sub',host_id::text,true);
  if (select count(*) from public.event_chat_photos)<>20
    or public.my_event_chat_photo_quota(activity) is distinct from '{"used":0,"max_photos":20}'::jsonb
    then raise exception 'Mixed authors'; end if;
  perform set_config('request.jwt.claim.sub',sender::text,true);

  set local role postgres;
  update public.premium_entitlements set valid_until=clock_timestamp()-interval '1 minute' where user_id=sender;
  set local role authenticated;
  if public.my_event_chat_photo_quota(activity) is distinct from '{"used":20,"max_photos":5}'::jsonb
    then raise exception 'Expired member lost history or retained a Premium cap'; end if;
  delete from public.event_chat_messages where id=(last_receipt->>'id')::uuid;
  if not found then raise exception 'Unable to retract own photo'; end if;
  begin
    perform public.send_event_chat_photo(activity,last_request,caption,'image/jpeg',image,
      (last_ticket->>'expires')::bigint,last_ticket->>'mac');
    raise exception 'Retracted photo was recreated';
  exception when insufficient_privilege then
    if sqlerrm<>'Message already removed' then raise; end if;
  end;
  -- The signed request for photo 21 still cannot fill a Premium slot after expiry.
  begin
    perform public.send_event_chat_photo(activity,request_id,caption,'image/jpeg',image,
      (ticket->>'expires')::bigint,ticket->>'mac');
    raise exception 'Expired member filled a Premium slot';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'chat_photo_limit' then raise; end if;
  end;
  delete from public.event_chat_messages where id in
    (select id from public.event_chat_messages where author_id=sender order by id limit 15);
  if public.my_event_chat_photo_quota(activity) is distinct from '{"used":4,"max_photos":5}'::jsonb
    then raise exception 'Retractions did not free slots'; end if;
  receipt:=public.send_event_chat_photo(activity,request_id,caption,'image/jpeg',image,
    (ticket->>'expires')::bigint,ticket->>'mac');
  if public.my_event_chat_photo_quota(activity) is distinct from '{"used":5,"max_photos":5}'::jsonb
    then raise exception 'Free slot reuse failed'; end if;

  set local role postgres;
  delete from private.event_chat_photo_writer where singleton;
  set local role service_role;
  begin
    perform public.authorize_event_chat_jpeg(sender,activity,gen_random_uuid(),caption,image);
    raise exception 'Disabled writer issued a new ticket';
  exception when insufficient_privilege then
    if sqlerrm<>'Photo publication disabled' then raise; end if;
  end;
  set local role authenticated;
  begin
    perform public.send_event_chat_photo(activity,request_id,caption,'image/jpeg',image,
      (ticket->>'expires')::bigint,ticket->>'mac');
    raise exception 'Disabled writer accepted an old ticket';
  exception when insufficient_privilege then
    if sqlerrm<>'Photo publication disabled' then raise; end if;
  end;
  set local role postgres;
end $test$;
rollback;
select 1/(not exists(select from auth.users) and not exists(select from private.event_chat_photo_writer)
    and not exists(select from public.event_chat_messages) and not exists(select from public.event_chat_photos)
    and to_regclass('public.premium_entitlements') is null)::int as clean;
\echo 'Member-only activity counts, server-only JPEG authorization, Free 5, Premium 20, expiry, retry, retraction and disabled signing verified.'
