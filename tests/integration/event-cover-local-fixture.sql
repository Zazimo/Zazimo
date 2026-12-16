-- Disposable local Supabase fixture only; not a production migration.
create schema if not exists private;
create table public.events (
 id uuid primary key default gen_random_uuid(),
 organizer_id uuid not null references auth.users(id),
 group_id uuid,
 title text not null,
 starts_at timestamptz not null default now(),
 capacity integer not null default 4
);
create table public.cover_fixture_blocks (
 viewer_id uuid not null references auth.users(id),
 organizer_id uuid not null references auth.users(id),
 primary key(viewer_id,organizer_id)
);
alter table public.cover_fixture_blocks enable row level security;
revoke all on public.cover_fixture_blocks from public,anon,authenticated;
grant select,insert,delete on public.cover_fixture_blocks to service_role;
create function private.cover_fixture_allowed(owner_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select not exists(select 1 from public.cover_fixture_blocks b
 where b.viewer_id=(select auth.uid()) and b.organizer_id=owner_id)
$$;
revoke all on function private.cover_fixture_allowed(uuid) from public,anon;
grant execute on function private.cover_fixture_allowed(uuid) to authenticated;
alter table public.events enable row level security;
revoke all on public.events from public,anon,authenticated;
grant select,insert,update,delete on public.events to authenticated;
create policy fixture_event_read on public.events for select to authenticated using (true);
create policy fixture_event_block on public.events as restrictive for select to authenticated using (private.cover_fixture_allowed(organizer_id));
create policy fixture_event_insert on public.events for insert to authenticated with check (organizer_id=(select auth.uid()));
create policy fixture_event_update on public.events for update to authenticated using (organizer_id=(select auth.uid())) with check (organizer_id=(select auth.uid()));
create policy fixture_event_delete on public.events for delete to authenticated using (organizer_id=(select auth.uid()));
