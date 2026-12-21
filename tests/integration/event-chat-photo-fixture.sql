-- Disposable Supabase CLI only. Run after event-attachment-local-fixture.sql.
-- Reproduce event visibility, roles, pair checks, active suspensions and the
-- shared per-sender message rate limit for disposable accounts.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
do $fixture$
begin
  if not exists (
    select 1 from pg_catalog.pg_policy where polrelid='storage.objects'::regclass
      and polname='local_deliberately_permissive_test'
  ) or not exists (
    select 1 from pg_catalog.pg_policy where polrelid='public.events'::regclass
      and polname='local_event_read'
  ) or not exists (
    select 1 from pg_catalog.pg_policy where polrelid='public.event_participants'::regclass
      and polname='local_participant_read'
  ) then raise exception 'Disposable attachment fixture required'; end if;
end $fixture$;

create schema local_event_chat_private;
revoke all on schema local_event_chat_private from public, anon, authenticated;
grant usage on schema local_event_chat_private to authenticated;

create table public.local_event_chat_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create table public.local_event_chat_suspensions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create table public.event_coordinators (
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (event_id, user_id)
);
alter table public.local_event_chat_blocks enable row level security;
alter table public.local_event_chat_suspensions enable row level security;
alter table public.event_coordinators enable row level security;
revoke all on public.local_event_chat_blocks, public.local_event_chat_suspensions,
  public.events, public.event_participants, public.event_coordinators from public, anon, authenticated;
grant select,insert,update,delete on public.local_event_chat_blocks, public.local_event_chat_suspensions,
  public.events, public.event_participants, public.event_coordinators to service_role;
grant select on public.events, public.event_participants, public.event_coordinators to authenticated;

-- Only these helpers inspect the hidden blocks and suspensions. The current
-- user is always one end of the pair and cannot test other users' suspensions.
create function local_event_chat_private.pair_allowed(other_id uuid)
returns boolean language sql stable security definer set search_path = '' as $pair$
  select auth.uid() is not null and other_id is not null and not exists (
    select 1 from public.local_event_chat_blocks b
    where (b.blocker_id=auth.uid() and b.blocked_id=other_id)
       or (b.blocked_id=auth.uid() and b.blocker_id=other_id)
  )
$pair$;
create function local_event_chat_private.suspended()
returns boolean language sql stable security definer set search_path = '' as $suspension$
  select exists (select 1 from public.local_event_chat_suspensions s
    where s.user_id=auth.uid() and s.revoked_at is null and s.expires_at>now())
$suspension$;

alter policy local_event_read on public.events
  using (local_event_chat_private.pair_allowed(organizer_id));
alter policy local_participant_read on public.event_participants using (
  local_event_chat_private.pair_allowed(user_id)
  and exists (select 1 from public.events e where e.id=event_participants.event_id)
);
create policy local_coordinator_read on public.event_coordinators for select to authenticated using (
  local_event_chat_private.pair_allowed(user_id)
  and exists (select 1 from public.events e where e.id=event_coordinators.event_id)
);

-- Invoker rights keep the event, participant and coordinator policies active.
create function local_event_chat_private.has_role(target_event uuid)
returns boolean language sql stable security invoker set search_path = '' as $role$
  select exists (select 1 from public.events e where e.id=target_event and (
    e.organizer_id=auth.uid()
    or exists (select 1 from public.event_participants p where p.event_id=e.id and p.user_id=auth.uid())
    or exists (select 1 from public.event_coordinators c where c.event_id=e.id and c.user_id=auth.uid())
  ))
$role$;
create function local_event_chat_private.can_write(target_event uuid)
returns boolean language sql stable security invoker set search_path = '' as $allowed$
  select local_event_chat_private.has_role(target_event) and not local_event_chat_private.suspended()
    and exists (select 1 from public.events e where e.id=target_event
      and local_event_chat_private.pair_allowed(e.organizer_id))
$allowed$;
revoke all on all functions in schema local_event_chat_private from public, anon, authenticated;
grant execute on all functions in schema local_event_chat_private to authenticated;

create table public.event_chat_messages (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index local_event_chat_timeline on public.event_chat_messages(event_id,created_at desc,id desc);
alter table public.event_chat_messages enable row level security;
revoke all on public.event_chat_messages from public, anon, authenticated;
grant select, delete, insert (event_id, author_id, body) on public.event_chat_messages to authenticated;
grant select on public.event_chat_messages to service_role;

create policy event_chat_read on public.event_chat_messages for select to authenticated using (
  local_event_chat_private.has_role(event_id) and local_event_chat_private.pair_allowed(author_id)
);
create policy event_chat_write on public.event_chat_messages for insert to authenticated with check (
  author_id=(select auth.uid()) and local_event_chat_private.has_role(event_id)
);
create policy event_chat_write_guard on public.event_chat_messages as restrictive for insert to authenticated
with check (
  author_id=(select auth.uid()) and local_event_chat_private.can_write(event_id)
);
create policy event_chat_delete on public.event_chat_messages for delete to authenticated using (
  author_id=(select auth.uid()) or exists (select 1 from public.events e
    where e.id=event_chat_messages.event_id and e.organizer_id=(select auth.uid()))
);

-- Only synthetic message timestamps are needed to exercise the shared
-- budget. No recipient identities or direct-message content are stored.
create table public.local_event_chat_recent_direct (
  sender_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.local_event_chat_recent_direct enable row level security;
revoke all on public.local_event_chat_recent_direct from public, anon, authenticated, service_role;
grant select,insert,delete on public.local_event_chat_recent_direct to service_role;

create function local_event_chat_private.guard_chat_rate()
returns trigger language plpgsql security definer set search_path = '' as $rate$
declare
  uid uuid := auth.uid();
  n bigint;
begin
  if uid is null then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('chat-rate:'||uid::text,0));
  select (select count(*) from public.local_event_chat_recent_direct d
          where d.sender_id=uid and d.created_at>now()-interval '1 minute')
       + (select count(*) from public.event_chat_messages m
          where m.author_id=uid and m.created_at>now()-interval '1 minute')
    into n;
  if n>=30 then
    raise exception 'Message rate limit reached. Try again shortly.' using errcode='P0001';
  end if;
  return new;
end $rate$;
revoke all on function local_event_chat_private.guard_chat_rate() from public, anon, authenticated;
create trigger local_event_chat_rate before insert on public.event_chat_messages
  for each row execute function local_event_chat_private.guard_chat_rate();
commit;
