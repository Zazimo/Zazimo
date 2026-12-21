-- Disposable Supabase CLI only. Run after event-attachment-local-fixture.sql.
-- Reproduce the message column grants, membership check and pair visibility
-- needed for these tests. Production rate limits and suspension logic are
-- outside this fixture. All accounts and blocks belong to the temporary stack.
do $fixture$
begin
  if not exists (
    select 1 from pg_catalog.pg_policy where polrelid='storage.objects'::regclass
      and polname='local_deliberately_permissive_test'
  ) then raise exception 'Disposable attachment fixture required'; end if;
end $fixture$;

create table public.local_event_chat_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
alter table public.local_event_chat_blocks enable row level security;
revoke all on public.local_event_chat_blocks from public, anon, authenticated;
grant select on public.local_event_chat_blocks to authenticated;
grant select,insert,delete on public.local_event_chat_blocks to service_role;
create policy local_pair_visibility on public.local_event_chat_blocks for select to authenticated
  using ((select auth.uid()) in (blocker_id, blocked_id));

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
  exists (select 1 from public.events e where e.id=event_chat_messages.event_id
    and (e.organizer_id=(select auth.uid()) or exists (
      select 1 from public.event_participants p where p.event_id=e.id and p.user_id=(select auth.uid())
    )))
  and not exists (select 1 from public.local_event_chat_blocks b
    where (b.blocker_id=(select auth.uid()) and b.blocked_id=event_chat_messages.author_id)
       or (b.blocked_id=(select auth.uid()) and b.blocker_id=event_chat_messages.author_id))
);
create policy event_chat_write on public.event_chat_messages for insert to authenticated with check (
  author_id=(select auth.uid()) and exists (
    select 1 from public.events e where e.id=event_chat_messages.event_id
      and (e.organizer_id=(select auth.uid()) or exists (
        select 1 from public.event_participants p where p.event_id=e.id and p.user_id=(select auth.uid())
      ))
      and not exists (select 1 from public.local_event_chat_blocks b
        where (b.blocker_id=(select auth.uid()) and b.blocked_id=e.organizer_id)
           or (b.blocked_id=(select auth.uid()) and b.blocker_id=e.organizer_id))
  )
);
create policy event_chat_delete on public.event_chat_messages for delete to authenticated using (
  author_id=(select auth.uid()) or exists (select 1 from public.events e
    where e.id=event_chat_messages.event_id and e.organizer_id=(select auth.uid()))
);
