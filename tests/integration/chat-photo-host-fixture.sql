-- Disposable CLI only, after event-chat-photo-fixture.sql and photo-gate.sql.
-- Exercise the host candidate against the same synthetic chat users, predicates
-- and rate counter as the local upload flow. Do not run against hosted data.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
-- Check the endpoint used by psql. PostgreSQL may see a Docker bridge address.
select pg_catalog.set_config('zazimo.local_chat_endpoint', :'HOST'||':'||:'PORT', true) as endpoint \gset
do $guard$
begin
  if current_setting('zazimo.local_chat_endpoint') is distinct from '127.0.0.1:54322'
    or current_database()<>'postgres'
    or to_regclass('public.local_event_chat_recent_direct') is null
    or to_regclass('public.local_event_chat_suspensions') is null
    or to_regclass('public.local_event_chat_blocks') is null
    or to_regclass('public.event_chat_photos') is not null
    or not exists (select 1 from pg_catalog.pg_policy where polrelid='storage.objects'::regclass
      and polname='local_deliberately_permissive_test')
    or not exists (select 1 from pg_catalog.pg_policy where polrelid='storage.objects'::regclass
      and polname='event_attachment_photo_gateway' and not polpermissive)
    or not exists (select 1 from pg_catalog.pg_trigger where tgrelid='public.event_chat_messages'::regclass
      and tgname='local_event_chat_rate' and tgfoid='local_event_chat_private.guard_chat_rate()'::regprocedure
      and tgenabled='O' and tgtype=7)
    or not exists (select 1 from pg_catalog.pg_class where oid='public.event_chat_messages'::regclass
      and relrowsecurity)
    or (select count(*) from pg_catalog.pg_policy where polrelid='public.event_chat_messages'::regclass
      and 'authenticated'::regrole::oid=any(polroles)
      and ((polname='event_chat_read' and polcmd='r' and polpermissive)
        or (polname='event_chat_write' and polcmd='a' and polpermissive)
        or (polname='event_chat_write_guard' and polcmd='a' and not polpermissive)
        or (polname='event_chat_delete' and polcmd='d' and polpermissive)))<>4 then
    raise exception 'Expected a fresh loopback Supabase attachment and chat fixture';
  end if;
end $guard$;

-- A fresh schema avoids adding privileges to pre-existing private objects.
create schema private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create function private.visit_pair_allowed(a uuid,b uuid)
returns boolean language sql stable security invoker set search_path = '' as $pair$
  select case
    when auth.uid()=a then local_event_chat_private.pair_allowed(b)
    when auth.uid()=b then local_event_chat_private.pair_allowed(a)
    else false
  end
$pair$;
create function private.account_is_suspended()
returns boolean language sql stable security invoker set search_path = '' as $suspension$
  select local_event_chat_private.suspended()
$suspension$;
revoke all on function private.visit_pair_allowed(uuid,uuid), private.account_is_suspended()
  from public, anon, authenticated;
grant execute on function private.visit_pair_allowed(uuid,uuid), private.account_is_suspended()
  to authenticated;

-- Preserve the existing self-and-role check in event_chat_write. Split the
-- fixture's combined write guard into the two restrictions used by the app.
create policy prevent_blocked_event_chat_insert on public.event_chat_messages
  as restrictive for insert to authenticated with check (
    exists (select 1 from public.events e where e.id=event_chat_messages.event_id
      and private.visit_pair_allowed((select auth.uid()),e.organizer_id))
  );
create policy suspension_insert_guard on public.event_chat_messages
  as restrictive for insert to authenticated with check (not private.account_is_suspended());
drop policy event_chat_write_guard on public.event_chat_messages;

alter function local_event_chat_private.guard_chat_rate() set schema private;
alter trigger local_event_chat_rate on public.event_chat_messages rename to event_chat_rate;
commit;
