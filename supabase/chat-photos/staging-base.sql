-- Dedicated, empty Supabase staging project only. This limited schema models
-- activity chat. It must never be used to initialize or upgrade production.
-- Only the administrator provisions profiles, events, roles, blocks and bans.
-- Uninvited signups cannot see the activity or join a chat.
do $check$
begin
  if to_regnamespace('private') is not null or exists(select from auth.users) or
     exists(select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p','v','m','f')) or
     exists(select from pg_proc where pronamespace='public'::regnamespace) or
     to_regprocedure('extensions.hmac(bytea,bytea,text)') is null then
    raise exception 'An empty staging database with pgcrypto in extensions is required';
  end if;
end $check$;

create schema private;
revoke all on schema private from public, anon, authenticated, service_role;
grant usage on schema private to authenticated;
create view private.chat_staging_marker with (security_invoker = true) as
  select 'activity-chat-v1'::text as scope;
revoke all on private.chat_staging_marker from public, anon, authenticated, service_role;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text, city text, created_at timestamptz not null default now(),
  bio text, interests text[] not null default '{}', avatar_path text
);
create table public.events (
  id uuid primary key default gen_random_uuid(),
  organizer_id uuid not null references public.profiles(id),
  title text not null, description text, location text, starts_at timestamptz not null,
  capacity integer not null default 20 check (capacity>0), created_at timestamptz not null default now(),
  group_id uuid check (group_id is null),
  category text not null default 'Sonstiges' check (char_length(btrim(category)) between 1 and 120),
  subcategory text check (char_length(btrim(subcategory)) between 1 and 120)
);
create index events_organizer_idx on public.events(organizer_id);
create table public.event_participants (
  event_id uuid references public.events(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(), primary key(event_id,user_id)
);
create index participants_by_member on public.event_participants(user_id,event_id);
create table public.event_coordinators (
  event_id uuid references public.events(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(), primary key(event_id,user_id)
);
create index coordinators_by_member on public.event_coordinators(user_id,event_id);
create table public.event_chat_messages (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index event_chat_timeline on public.event_chat_messages(event_id,created_at desc,id desc);
create index event_chat_rate_window on public.event_chat_messages(author_id,created_at);
create table public.event_chat_reads (
  user_id uuid references auth.users(id) on delete cascade,
  event_id uuid references public.events(id) on delete cascade,
  read_at timestamptz not null default now(), primary key(user_id,event_id)
);
create index chat_reads_by_event on public.event_chat_reads(event_id);

-- Keep the supporting data private. No API writes to these tables or views.
create table private.chat_blocks (
  blocker_id uuid references auth.users(id) on delete cascade,
  blocked_id uuid references auth.users(id) on delete cascade,
  primary key(blocker_id,blocked_id), check (blocker_id<>blocked_id)
);
create index blocks_by_recipient on private.chat_blocks(blocked_id,blocker_id);
create table private.chat_suspensions (
  user_id uuid primary key references auth.users(id) on delete cascade, expires_at timestamptz not null
);

alter table private.chat_blocks enable row level security;
alter table private.chat_suspensions enable row level security;
revoke all on private.chat_blocks,private.chat_suspensions from public,anon,authenticated,service_role;
alter table public.profiles enable row level security;
alter table public.events enable row level security;
alter table public.event_participants enable row level security;
alter table public.event_coordinators enable row level security;
alter table public.event_chat_messages enable row level security;
alter table public.event_chat_reads enable row level security;
revoke all on public.profiles,public.events,public.event_participants,public.event_coordinators,
  public.event_chat_messages,public.event_chat_reads from public,anon,authenticated,service_role;
grant select on public.profiles,public.events,public.event_participants,public.event_coordinators,
  public.event_chat_messages,public.event_chat_reads to authenticated;
grant insert (event_id,author_id,body) on public.event_chat_messages to authenticated;
grant delete on public.event_chat_messages to authenticated;
grant insert,update on public.event_chat_reads to authenticated;

-- These helpers read the administrator's private lists and check enrollment
-- without recursing through the profile policy. They expose only booleans.
create function private.visit_pair_allowed(a uuid,b uuid) returns boolean
language sql stable security definer set search_path = '' as $pair$
  select (select auth.uid()) in (a,b)
    and exists(select from public.profiles where id=(select auth.uid()))
    and not exists(select from private.chat_blocks
      where (blocker_id=a and blocked_id=b) or (blocker_id=b and blocked_id=a))
$pair$;
create function private.account_is_suspended() returns boolean
language sql stable security definer set search_path = '' as $suspension$
  select (select auth.uid()) is null or exists(
    select from private.chat_suspensions where user_id=(select auth.uid()) and expires_at>now())
$suspension$;
revoke all on function private.visit_pair_allowed(uuid,uuid),private.account_is_suspended()
  from public,anon,authenticated,service_role;
grant execute on function private.visit_pair_allowed(uuid,uuid),private.account_is_suspended()
  to authenticated;

create policy profile_read on public.profiles for select to authenticated
  using (private.visit_pair_allowed((select auth.uid()),id));
create policy event_read on public.events for select to authenticated
  using (private.visit_pair_allowed((select auth.uid()),organizer_id));
create policy participant_read on public.event_participants for select to authenticated
  using (private.visit_pair_allowed((select auth.uid()),user_id) and
    exists(select from public.events e where e.id=event_participants.event_id));
create policy coordinator_read on public.event_coordinators for select to authenticated
  using (private.visit_pair_allowed((select auth.uid()),user_id) and
    exists(select from public.events e where e.id=event_coordinators.event_id));

create function private.chat_member(target uuid) returns boolean
language sql stable security invoker set search_path = '' as $member$
  select exists(select from public.events e where e.id=target and (
    e.organizer_id=(select auth.uid()) or
    exists(select from public.event_participants p where p.event_id=e.id and p.user_id=(select auth.uid())) or
    exists(select from public.event_coordinators c where c.event_id=e.id and c.user_id=(select auth.uid()))))
$member$;
revoke all on function private.chat_member(uuid) from public,anon,authenticated,service_role;
grant execute on function private.chat_member(uuid) to authenticated;
create policy event_chat_read on public.event_chat_messages for select to authenticated
  using (private.chat_member(event_id) and private.visit_pair_allowed((select auth.uid()),author_id));
create policy event_chat_write on public.event_chat_messages for insert to authenticated
  with check (author_id=(select auth.uid()) and private.chat_member(event_id));
create policy prevent_blocked_event_chat_insert on public.event_chat_messages
  as restrictive for insert to authenticated with check (
    exists(select from public.events e where e.id=event_chat_messages.event_id
      and private.visit_pair_allowed((select auth.uid()),e.organizer_id)));
create policy suspension_insert_guard on public.event_chat_messages
  as restrictive for insert to authenticated with check (not (select private.account_is_suspended()));
create policy event_chat_delete on public.event_chat_messages for delete to authenticated
  using (author_id=(select auth.uid()) or exists(select from public.events e
    where e.id=event_chat_messages.event_id and e.organizer_id=(select auth.uid())));
create policy own_chat_reads on public.event_chat_reads for all to authenticated
  using (user_id=(select auth.uid()))
  with check (user_id=(select auth.uid()) and read_at<=now() and private.chat_member(event_id));

-- Count across activities including posts the sender can no longer read.
-- This isolated project has no direct messages.
create function private.guard_chat_rate() returns trigger
language plpgsql security definer set search_path = '' as $rate$
declare actor uuid:=auth.uid();
begin
  if actor is null or new.author_id is distinct from actor then
    raise exception 'Sender required' using errcode='42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('chat-rate:'||actor::text,0));
  if (select count(*) from public.event_chat_messages
      where author_id=actor and created_at>now()-interval '1 minute')>=30 then
    raise exception 'Message rate limit reached. Try again shortly.' using errcode='P0001';
  end if;
  return new;
end $rate$;
revoke all on function private.guard_chat_rate() from public,anon,authenticated,service_role;
create trigger event_chat_rate before insert on public.event_chat_messages
  for each row execute function private.guard_chat_rate();
notify pgrst,'reload schema';
