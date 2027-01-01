-- Extends the disposable waitlist fixture to exercise the actual web
-- organizer/member journey. This is not a production migration.
alter table public.events add column title text not null default '',add column description text,
 add column location text,add column category text not null default 'Sonstiges',add column subcategory text,
 add column group_id uuid,add column created_at timestamptz not null default now();
grant insert on public.events to authenticated;
create policy own_event_create on public.events for insert to authenticated with check(organizer_id=auth.uid());
alter table public.profiles add column display_name text,add column city text,add column bio text,
 add column interests text[] not null default '{}',add column avatar_path text;
alter table public.profiles enable row level security;
grant select on public.profiles to authenticated;
create policy fixture_profiles on public.profiles for select to authenticated using(true);
create function public.my_profile_details() returns jsonb language sql security invoker set search_path=''
as $$ select to_jsonb(p)||jsonb_build_object('revision',0,'hidden_fields','[]'::jsonb) from public.profiles p where id=auth.uid() $$;
revoke all on function public.my_profile_details() from public,anon;
grant execute on function public.my_profile_details() to authenticated;
create table public.event_coordinators(event_id uuid not null references public.events(id) on delete cascade,user_id uuid not null references public.profiles(id),primary key(event_id,user_id));
alter table public.event_coordinators enable row level security;
grant select on public.event_coordinators to authenticated;
create policy own_coordinator_read on public.event_coordinators for select to authenticated using(user_id=auth.uid());
create table public.event_chat_messages(id uuid primary key default gen_random_uuid(),event_id uuid not null references public.events(id) on delete cascade,author_id uuid not null references public.profiles(id),body text not null,created_at timestamptz not null default now());
alter table public.event_chat_messages enable row level security;
grant select,insert on public.event_chat_messages to authenticated;
create policy read_chat_member on public.event_chat_messages for select to authenticated using(
 exists(select 1 from public.events e where e.id=event_id and (e.organizer_id=auth.uid() or exists(select 1 from public.event_participants p where p.event_id=e.id and p.user_id=auth.uid()))));
create policy write_chat_member on public.event_chat_messages for insert to authenticated with check(
 author_id=auth.uid() and exists(select 1 from public.events e where e.id=event_id and (e.organizer_id=auth.uid() or exists(select 1 from public.event_participants p where p.event_id=e.id and p.user_id=auth.uid()))));
create table public.event_chat_photos(message_id uuid primary key references public.event_chat_messages(id) on delete cascade);
alter table public.event_chat_photos enable row level security;
grant select on public.event_chat_photos to authenticated;
create policy fixture_photo_metadata on public.event_chat_photos for select to authenticated using(exists(select 1 from public.event_chat_messages m where m.id=message_id));
