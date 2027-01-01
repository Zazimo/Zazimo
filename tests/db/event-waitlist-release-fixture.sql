\set ON_ERROR_STOP on
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema private;
grant usage on schema auth,public,private to authenticated;
grant usage on schema auth,public to anon;
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
grant execute on function auth.uid() to authenticated,anon;
create table public.profiles(id uuid primary key);
create table public.events(id uuid primary key,organizer_id uuid not null references public.profiles(id),capacity int not null check(capacity>0),starts_at timestamptz not null);
create table public.event_participants(event_id uuid not null references public.events(id) on delete cascade,user_id uuid not null references public.profiles(id) on delete cascade,created_at timestamptz not null default now(),primary key(event_id,user_id));
create table public.user_blocks(blocker_id uuid not null references public.profiles(id),blocked_id uuid not null references public.profiles(id),primary key(blocker_id,blocked_id));
alter table public.events enable row level security;
alter table public.event_participants enable row level security;
alter table public.user_blocks enable row level security;
create function private.visit_pair_allowed(a uuid,b uuid) returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() in (a,b) and not exists(select 1 from public.user_blocks where (blocker_id=a and blocked_id=b) or (blocker_id=b and blocked_id=a))
$$;
revoke all on function private.visit_pair_allowed(uuid,uuid) from public,anon;
grant execute on function private.visit_pair_allowed(uuid,uuid) to authenticated;
grant select,update on public.events to authenticated;
grant select,insert,delete on public.event_participants to authenticated;
create policy read_events on public.events for select to authenticated using(private.visit_pair_allowed(auth.uid(),organizer_id));
create policy owner_edit on public.events for update to authenticated using(organizer_id=auth.uid()) with check(organizer_id=auth.uid());
create policy own_join on public.event_participants for insert to authenticated with check(user_id=auth.uid() and exists(select 1 from public.events e where e.id=event_id and private.visit_pair_allowed(auth.uid(),e.organizer_id)));
create policy own_or_staff_leave on public.event_participants for delete to authenticated using(user_id=auth.uid() or exists(select 1 from public.events e where e.id=event_id and e.organizer_id=auth.uid()));
create policy read_visible_participants on public.event_participants for select to authenticated using(private.visit_pair_allowed(auth.uid(),user_id) and exists(select 1 from public.events e where e.id=event_id));
create function private.enforce_event_participant_capacity() returns trigger language plpgsql set search_path='' as $$
declare max_seats int; occupied bigint;
begin select capacity into max_seats from public.events where id=new.event_id for update;
 if not found then raise exception 'missing event'; end if;
 select count(*) into occupied from public.event_participants where event_id=new.event_id;
 if occupied>=max_seats then raise exception 'full' using errcode='23514'; end if;
 return new;
end $$;
create trigger enforce_event_participant_capacity before insert on public.event_participants for each row execute function private.enforce_event_participant_capacity();
create function public.validate_event_join() returns trigger language plpgsql security definer set search_path='' as $$
begin if new.user_id is distinct from auth.uid() then raise exception 'self only'; end if; return new; end $$;
create trigger validate_event_join_trigger before insert on public.event_participants for each row execute function public.validate_event_join();
create function private.prevent_event_capacity_below_attendance() returns trigger language plpgsql set search_path='' as $$
begin if new.capacity<(select count(*) from public.event_participants where event_id=new.id) then raise exception 'capacity below attendance';end if;return new;end $$;
create trigger prevent_event_capacity_below_attendance before update of capacity on public.events for each row execute function private.prevent_event_capacity_below_attendance();
-- Additional legacy capacity triggers confirmed by the production catalog; retain both.
create function public.enforce_event_capacity() returns trigger language plpgsql set search_path='' as $$
declare max_slots integer; used_slots integer;
begin
 select capacity into max_slots from public.events where id=new.event_id for update;
 if max_slots is null then raise exception 'Event does not exist'; end if;
 select count(*) into used_slots from public.event_participants where event_id=new.event_id;
 if used_slots >= max_slots then raise exception 'Event is full'; end if;
 return new;
end $$;
create trigger trg_event_capacity before insert on public.event_participants for each row execute function public.enforce_event_capacity();
create function public.prevent_capacity_below_attendance() returns trigger language plpgsql set search_path='' as $$
declare used_slots integer;
begin
 if new.capacity < old.capacity then
 select count(*) into used_slots from public.event_participants where event_id=new.id;
 if new.capacity < used_slots then raise exception 'Capacity below current attendance'; end if;
 end if;
 return new;
end $$;
create trigger trg_capacity_update before update of capacity on public.events for each row execute function public.prevent_capacity_below_attendance();
alter table public.events add column group_id uuid, add column created_at timestamptz not null default now();
create function private.protect_coordinator_event_identity() returns trigger language plpgsql set search_path='' as $$
begin if auth.uid() is not null and auth.uid() is distinct from old.organizer_id and (new.organizer_id is distinct from old.organizer_id or new.id is distinct from old.id or new.group_id is distinct from old.group_id or new.created_at is distinct from old.created_at) then raise exception 'Coordinator cannot change event ownership or identity'; end if; return new; end $$;
create trigger protect_coordinator_event_identity before update on public.events for each row execute function private.protect_coordinator_event_identity();
insert into public.profiles(id) select ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid from generate_series(1,5)i;
insert into public.events(id,organizer_id,capacity,starts_at)
select ('10000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'00000000-0000-4000-8000-000000000001',1,now()+interval '1 day' from generate_series(1,7)i;
-- Use the same caller-authenticated path before installing the candidate.
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
insert into public.event_participants(event_id,user_id)
select id,auth.uid() from public.events where id<>'10000000-0000-4000-8000-000000000005';
reset role;
\ir ../../supabase/release-candidates/20270101075100_event_waitlist.sql
