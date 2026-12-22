-- Apply after either photo table exists. Reapply when adding the other one.
-- Free retains 5 photos per sender per conversation. Active Premium retains 20.
-- Downgrades keep all files. Only a new send over the current limit is denied.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
create schema if not exists private;

-- A standalone chat project has no billing authority and uses the Free limit.
-- This helper runs only inside the trigger with its owner's privileges.
-- Never take a subscription from the caller, a badge or a token claim.
create or replace function private.chat_photo_limit_for(sender uuid) returns integer
language plpgsql volatile security invoker set search_path = '' as $limit$
declare
  source_table regclass := to_regclass('public.premium_entitlements');
  expires_at timestamptz;
begin
  if source_table is null or not exists (
    select from pg_catalog.pg_class t
     where t.oid=source_table and t.relkind='r' and t.relowner='postgres'::regrole
  ) or exists (
    select from unnest(array['anon','authenticated']) r(role_name)
     where has_any_column_privilege(r.role_name::name,source_table,'INSERT,UPDATE')
        or has_table_privilege(r.role_name::name,source_table,'DELETE,TRUNCATE,TRIGGER')
  ) then return 5; end if;

  -- Read after waiting for the conversation and any pending entitlement
  -- update. A transaction-start timestamp could grant an expired 20th slot.
  select e.valid_until into expires_at from public.premium_entitlements e
    where e.user_id=sender for share;
  return case when expires_at>clock_timestamp() then 20 else 5 end;
end $limit$;
revoke all on function private.chat_photo_limit_for(uuid) from public,anon,authenticated,service_role;

-- Count the actual rows, independent of the sender's current visibility.
-- row_security=off raises an error if the owner cannot see the full set.
create or replace function private.guard_retained_chat_photos() returns trigger
language plpgsql volatile security definer set search_path = '' set row_security = off as $guard$
declare
  kind text;
  sender uuid;
  target uuid;
  max_photos integer;
  over_limit boolean;
begin
  -- UPDATE triggers only fire for changes to the immutable attachment identity.
  if tg_op<>'INSERT' or tg_table_schema<>'public' then
    raise exception 'chat_photo_identity' using errcode='42501';
  end if;
  if current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
    raise exception 'Chat photo writes require read committed isolation' using errcode='0A000';
  end if;
  if tg_table_name='chat_photos' then
    kind := 'dm';
    select m.sender_id,m.recipient_id into sender,target
      from public.direct_messages m where m.id=new.message_id
        and m.sender_id=new.author and m.recipient_id=new.viewer for share;
  elsif tg_table_name='event_chat_photos' then
    kind := 'event';
    select m.author_id,m.event_id into sender,target
      from public.event_chat_messages m where m.id=new.message_id and m.author_id=new.author_id for share;
  else
    raise exception 'Unexpected photo table' using errcode='42501';
  end if;
  if sender is null or target is null then
    raise exception 'chat_photo_identity' using errcode='42501';
  end if;

  -- The lock and read must be separate statements. After a wait the volatile
  -- function takes a fresh snapshot which also sees this statement's inserts.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'chat-photo:'||kind||':'||sender::text||':'||target::text,0));
  max_photos := private.chat_photo_limit_for(sender);
  if kind='dm' then
    select exists(select from public.chat_photos f
      where f.author=sender and f.viewer=target offset max_photos) into over_limit;
  else
    select exists(select from public.event_chat_photos f
      join public.event_chat_messages m on m.id=f.message_id
      where f.author_id=sender and m.event_id=target offset max_photos) into over_limit;
  end if;
  if over_limit then
    raise exception 'chat_photo_limit' using errcode='P0001';
  end if;
  return new;
end $guard$;
revoke all on function private.guard_retained_chat_photos() from public,anon,authenticated,service_role;

do $attach$
begin
  if to_regclass('public.chat_photos') is null and to_regclass('public.event_chat_photos') is null then
    raise exception 'Install at least one chat photo table first';
  end if;
  -- Parent routing is already immutable for API users. Keep text and receipt
  -- edits unaffected and refuse installation if the expected grants drift.
  if to_regclass('public.chat_photos') is not null then
    if exists (select from unnest(array['anon','authenticated']) r(role_name)
      cross join unnest(array['id','sender_id','recipient_id']) c(col)
      where has_column_privilege(r.role_name::name,'public.direct_messages',c.col,'UPDATE')) then
      raise exception 'Review direct message identity grants';
    end if;
    create index if not exists chat_photos_by_conversation on public.chat_photos(author,viewer);
    create or replace trigger retained_photo_limit after insert on public.chat_photos
      for each row execute function private.guard_retained_chat_photos();
    create or replace trigger retained_photo_identity after update on public.chat_photos
      for each row when ((old.message_id,old.author,old.viewer) is distinct from
                         (new.message_id,new.author,new.viewer))
      execute function private.guard_retained_chat_photos();
  end if;
  if to_regclass('public.event_chat_photos') is not null then
    if exists (select from unnest(array['anon','authenticated']) r(role_name)
      cross join unnest(array['id','author_id','event_id']) c(col)
      where has_column_privilege(r.role_name::name,'public.event_chat_messages',c.col,'UPDATE')) then
      raise exception 'Review activity message identity grants';
    end if;
    create or replace trigger retained_photo_limit after insert on public.event_chat_photos
      for each row execute function private.guard_retained_chat_photos();
    create or replace trigger retained_photo_identity after update on public.event_chat_photos
      for each row when ((old.message_id,old.author_id,old.request_id) is distinct from
                         (new.message_id,new.author_id,new.request_id))
      execute function private.guard_retained_chat_photos();
  end if;
end $attach$;
commit;
