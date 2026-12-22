-- Install after conversation-limit.sql and the signed activity photo schema.
-- Never accept a sender or a plan from the requesting browser.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
do $pre$
begin
  if to_regprocedure('private.chat_photo_limit_for(uuid)') is null or not exists (
    select from pg_catalog.pg_trigger where tgrelid='public.event_chat_photos'::regclass
      and tgname='retained_photo_limit' and tgenabled in ('O','A')
      and tgfoid='private.guard_retained_chat_photos()'::regprocedure
  ) or (select count(*) from pg_catalog.pg_class where oid in
     ('public.event_chat_messages'::regclass,'public.event_chat_photos'::regclass)
     and relrowsecurity)<>2 then
    raise exception 'Install activity chat policies and photo limits first';
  end if;
end $pre$;

-- Only the caller's own ceiling can be requested. The shared helper is private
-- because it must read the authoritative entitlement while taking a row lock.
create function private.my_event_photo_limit() returns integer
language plpgsql volatile security definer set search_path = '' as $limit$
declare actor uuid:=auth.uid();
begin
  if actor is null then raise exception 'Login required' using errcode='42501'; end if;
  return private.chat_photo_limit_for(actor);
end $limit$;
revoke all on function private.my_event_photo_limit() from public,anon,authenticated,service_role;
grant execute on function private.my_event_photo_limit() to authenticated;

-- One small POST, no photo data or request IDs. This is a hint, never a
-- reservation. The final insert still checks membership, plan and available space.
create function public.my_event_chat_photo_quota(p_event_id uuid) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $quota$
declare actor uuid:=auth.uid(); used_count bigint;
begin
  if actor is null or p_event_id is null or private.account_is_suspended() is not false or not exists (
    select from public.events e where e.id=p_event_id and private.visit_pair_allowed(actor,e.organizer_id)
      and (e.organizer_id=actor
        or exists(select from public.event_participants p where p.event_id=e.id and p.user_id=actor)
        or exists(select from public.event_coordinators c where c.event_id=e.id and c.user_id=actor))
  ) then raise exception 'Chat publication denied' using errcode='42501'; end if;
  select count(*) into used_count
    from public.event_chat_photos f join public.event_chat_messages m on f.message_id=m.id
   where m.event_id=p_event_id and m.author_id=actor and f.author_id=actor;
  return jsonb_build_object('used',used_count,'max_photos',private.my_event_photo_limit());
end $quota$;
revoke all on function public.my_event_chat_photo_quota(uuid) from public,anon,authenticated,service_role;
grant execute on function public.my_event_chat_photo_quota(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
