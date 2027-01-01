-- Versioned release candidate ONLY, not in the automatic migrations directory.
-- Never apply to production until separately approved and the hosted rehearsal passes.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';
-- A fresh preflight must show original dependency objects and no partial installation.
do $$ begin
 if to_regclass('private.event_waitlist') is not null or to_regprocedure('public.event_waitlist_action(uuid,text)') is not null then raise exception 'Waitlist already installed or partially applied; inspect migration history'; end if;
 if to_regprocedure('public.validate_event_join()') is null or to_regprocedure('private.enforce_event_participant_capacity()') is null or to_regprocedure('private.visit_pair_allowed(uuid,uuid)') is null then raise exception 'Missing waitlist prerequisites'; end if;
end $$;

-- Existing read-only trigger functions must see the authoritative row/count.
-- Their invoker context otherwise makes SELECT FOR UPDATE subject to the
-- organizer-only UPDATE policy for ordinary participants. They are owned
-- by the trusted migration role, use a fixed empty search path and do not
-- authorize attendance: existing self, block/RLS and capacity checks remain.
do $$ begin
 if exists (
  select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where (n.nspname,p.proname) in (('private','enforce_event_participant_capacity'),('public','enforce_event_capacity'),('private','prevent_event_capacity_below_attendance'),('public','prevent_capacity_below_attendance'))
  and (pg_get_userbyid(p.proowner) <> current_user or p.prorettype <> 'trigger'::regtype or not coalesce(p.proconfig @> array['search_path=""'],false))
 ) then raise exception 'Unexpected legacy trigger owner or configuration'; end if;
 if to_regprocedure('public.enforce_event_capacity()') is null or to_regprocedure('public.prevent_capacity_below_attendance()') is null or to_regprocedure('private.prevent_event_capacity_below_attendance()') is null then raise exception 'Missing legacy capacity trigger functions'; end if;
end $$;
alter function private.enforce_event_participant_capacity() security definer;
alter function public.enforce_event_capacity() security definer;
alter function private.prevent_event_capacity_below_attendance() security definer;
alter function public.prevent_capacity_below_attendance() security definer;

create table private.event_waitlist (
  ticket bigint generated always as identity primary key,
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  queued_at timestamptz not null default clock_timestamp(),
  unique(event_id,user_id)
);
create index event_waitlist_fifo on private.event_waitlist(event_id,ticket);
create table private.event_waitlist_promotions (
  ticket bigint primary key,
  event_id uuid not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  promoted_at timestamptz not null default clock_timestamp()
);
create index event_waitlist_promotions_own on private.event_waitlist_promotions(user_id,event_id,promoted_at desc);
-- A narrowly scoped internal authorization valid only for the current
-- transaction and exact promotion. Never rely on client-settable GUCs.
create table private.event_waitlist_promoting (
  transaction_id bigint not null,
  event_id uuid not null,
  user_id uuid not null,
  primary key(transaction_id,event_id,user_id)
);
alter table private.event_waitlist enable row level security;
alter table private.event_waitlist_promotions enable row level security;
alter table private.event_waitlist_promoting enable row level security;
revoke all on private.event_waitlist,private.event_waitlist_promotions,private.event_waitlist_promoting from public,anon,authenticated;
revoke all on sequence private.event_waitlist_ticket_seq from public,anon,authenticated;

create function private.event_waitlist_internal_promotion(p_event uuid,p_user uuid)
returns boolean language sql stable security definer set search_path=''
as $$
 select exists(select 1 from private.event_waitlist_promoting g
 where g.transaction_id=pg_catalog.txid_current() and g.event_id=p_event and g.user_id=p_user)
$$;
revoke all on function private.event_waitlist_internal_promotion(uuid,uuid) from public,anon,authenticated;

-- Preserve existing self, start time, and authoritative capacity checks.
-- The sole exception is an exact internally authorized queue promotion.
create or replace function public.validate_event_join()
returns trigger language plpgsql security definer set search_path=''
as $$
declare activity record; participant_count bigint;
begin
 if new.user_id is distinct from auth.uid() and
    not private.event_waitlist_internal_promotion(new.event_id,new.user_id) then
  raise exception 'Môžeš prihlásiť iba seba.' using errcode='42501';
 end if;
 select id,capacity,starts_at into activity from public.events
 where id=new.event_id for update;
 if not found then raise exception 'Aktivita neexistuje.' using errcode='23503'; end if;
 if activity.starts_at<=now() then raise exception 'Na skončenú aktivitu sa nedá prihlásiť.' using errcode='23514'; end if;
 select count(*) into participant_count from public.event_participants where event_id=new.event_id;
 if participant_count>=activity.capacity then raise exception 'Aktivita je obsadená.' using errcode='23514'; end if;
 return new;
end $$;

-- Existing direct joins and all departures use the same event-row lock.
-- Any direct join must defer to the queued members, even with a stale UI.
create function private.guard_event_waitlist_insert()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
 perform 1 from public.events where id=new.event_id for update;
 if not private.event_waitlist_internal_promotion(new.event_id,new.user_id)
    and exists(select 1 from private.event_waitlist w where w.event_id=new.event_id) then
  raise exception 'Waitlist has priority' using errcode='23514';
 end if;
 return new;
end $$;
revoke all on function private.guard_event_waitlist_insert() from public,anon,authenticated;
create trigger aa_guard_event_waitlist_insert before insert on public.event_participants
for each row execute function private.guard_event_waitlist_insert();

create function private.lock_event_waitlist_departure()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
 perform 1 from public.events where id=old.event_id for update;
 return old;
end $$;
revoke all on function private.lock_event_waitlist_departure() from public,anon,authenticated;
create trigger aa_lock_event_waitlist_departure before delete on public.event_participants
for each row execute function private.lock_event_waitlist_departure();

-- Not exposed as RPC. Called only by authorized queue actions and trigger
-- paths after locking the event. Recheck the organizer/member block pair
-- because the departing user is not necessarily the promoted user.
create function private.promote_event_waitlist(p_event uuid)
returns void language plpgsql security definer set search_path=''
as $$
declare e record; w record; occupied bigint;
begin
 select id,organizer_id,capacity,starts_at into e from public.events
 where id=p_event for update;
 if not found or e.starts_at<=now() then return; end if;
 loop
  select count(*) into occupied from public.event_participants where event_id=p_event;
  exit when occupied>=e.capacity;
  select ticket,user_id into w from private.event_waitlist where event_id=p_event order by ticket limit 1 for update;
  exit when not found;
  if not exists(select 1 from public.profiles where id=w.user_id)
     or exists(select 1 from public.event_participants where event_id=p_event and user_id=w.user_id)
     or exists(select 1 from public.user_blocks b where (b.blocker_id=e.organizer_id and b.blocked_id=w.user_id) or (b.blocker_id=w.user_id and b.blocked_id=e.organizer_id)) then
   delete from private.event_waitlist where ticket=w.ticket;
   continue;
  end if;
  insert into private.event_waitlist_promoting(transaction_id,event_id,user_id)
  values(pg_catalog.txid_current(),p_event,w.user_id);
  insert into public.event_participants(event_id,user_id) values(p_event,w.user_id);
  delete from private.event_waitlist_promoting
  where transaction_id=pg_catalog.txid_current() and event_id=p_event and user_id=w.user_id;
  insert into private.event_waitlist_promotions(ticket,event_id,user_id)
  values(w.ticket,p_event,w.user_id);
  delete from private.event_waitlist where ticket=w.ticket;
 end loop;
end $$;
revoke all on function private.promote_event_waitlist(uuid) from public,anon,authenticated;

create function private.promote_event_waitlist_after_departure()
returns trigger language plpgsql security definer set search_path=''
as $$ begin perform private.promote_event_waitlist(old.event_id); return old; end $$;
revoke all on function private.promote_event_waitlist_after_departure() from public,anon,authenticated;
create trigger promote_event_waitlist_after_departure after delete on public.event_participants
for each row execute function private.promote_event_waitlist_after_departure();

create function private.promote_event_waitlist_after_capacity()
returns trigger language plpgsql security definer set search_path=''
as $$ begin if new.capacity>old.capacity then perform private.promote_event_waitlist(new.id); end if; return new; end $$;
revoke all on function private.promote_event_waitlist_after_capacity() from public,anon,authenticated;
create trigger promote_event_waitlist_after_capacity after update of capacity on public.events
for each row execute function private.promote_event_waitlist_after_capacity();

-- The only callable private function is a caller-scoped RPC implementation.
-- Its output contains only the caller's own position and promotion receipt.
create function private.event_waitlist_action(p_event uuid,p_action text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare u uuid:=auth.uid(); e record; t bigint; pos bigint; occupied bigint; promoted timestamptz; state text;
begin
 if u is null or p_event is null or p_action is null or p_action not in ('status','join','leave') then
  raise exception 'Invalid waitlist request' using errcode='42501';
 end if;
 if not exists(select 1 from public.profiles where id=u) then raise exception 'Profile required' using errcode='42501'; end if;
 select id,organizer_id,capacity,starts_at into e from public.events where id=p_event for update;
 if not found or e.starts_at<=now() or not private.visit_pair_allowed(u,e.organizer_id) then
  if p_action='leave' then delete from private.event_waitlist where event_id=p_event and user_id=u; end if;
  -- A blocked or missing activity is indistinguishable from unavailable.
  return pg_catalog.jsonb_build_object('event_id',p_event,'user_id',u,'state','unavailable','position',null,'promoted_at',null);
 end if;
 if p_action='join' and not exists(select 1 from public.event_participants where event_id=p_event and user_id=u) then
  insert into private.event_waitlist(event_id,user_id) values(p_event,u) on conflict(event_id,user_id) do nothing;
  perform private.promote_event_waitlist(p_event);
 elsif p_action='leave' then
  -- Leaving the queue never cancels a seat after promotion.
  delete from private.event_waitlist where event_id=p_event and user_id=u;
  perform private.promote_event_waitlist(p_event);
 end if;
 if exists(select 1 from public.event_participants where event_id=p_event and user_id=u) then
  state:='joined';
  select max(n.promoted_at) into promoted from private.event_waitlist_promotions n join public.event_participants p on p.event_id=n.event_id and p.user_id=n.user_id where n.event_id=p_event and n.user_id=u and n.promoted_at>=p.created_at;
 else
  select ticket into t from private.event_waitlist where event_id=p_event and user_id=u;
  if found then
   state:='waiting';
   select count(*) into pos from private.event_waitlist where event_id=p_event and ticket<=t;
  else
   select count(*) into occupied from public.event_participants where event_id=p_event;
   state:=case when occupied>=e.capacity or exists(select 1 from private.event_waitlist where event_id=p_event) then 'full' else 'available' end;
  end if;
 end if;
 return pg_catalog.jsonb_build_object('event_id',p_event,'user_id',u,'state',state,'position',pos,'promoted_at',promoted);
end $$;
revoke all on function private.event_waitlist_action(uuid,text) from public,anon,authenticated;
grant execute on function private.event_waitlist_action(uuid,text) to authenticated;
create function public.event_waitlist_action(p_event uuid,p_action text)
returns jsonb language sql security invoker set search_path=''
as $$ select private.event_waitlist_action(p_event,p_action) $$;
revoke all on function public.event_waitlist_action(uuid,text) from public,anon,authenticated;
grant execute on function public.event_waitlist_action(uuid,text) to authenticated;
commit;
