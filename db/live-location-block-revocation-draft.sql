-- Draft: apply to dedicated staging and verify integration tests before production.
-- A block permanently revokes existing GPS grants in both directions. Unblocking
-- must not restore old coordinates or allow an old sender watch to resume.
-- Pair locks serialize start and block only when statements take fresh snapshots
-- (READ COMMITTED, or PostgreSQL's equivalent READ UNCOMMITTED). Reject stronger
-- snapshot isolation explicitly: a waiting writer could otherwise miss the other
-- transaction's committed block/grant and later revive an old location.
-- PostgREST normally uses READ COMMITTED; verify it in isolated staging.
begin isolation level read committed;
-- Bound lock waits and individual statements; failure rolls back the migration.
set local lock_timeout = '3s';
set local statement_timeout = '15s';

create or replace function private.start_live_location(target uuid, duration_minutes integer)
returns uuid language plpgsql security definer set search_path = '' as $function$
declare sender uuid := auth.uid(); share_id uuid; premium boolean; decision_at timestamptz;
begin
 if sender is null or target is null or sender=target then raise exception 'Invalid participants'; end if;
 if duration_minutes is null or duration_minutes not in (15,60,240,480,720,1440) then raise exception 'Invalid duration'; end if;
 if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
  raise exception 'GPS pair changes require READ COMMITTED semantics' using errcode='0A000';
 end if;
 -- A shared canonical key for the unordered pair, independent of direction.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
   'zazimo:gps:' || least(sender,target)::text || ':' || greatest(sender,target)::text,0));
 if not exists(select 1 from public.profiles where id=target) then raise exception 'Recipient unavailable'; end if;
 if exists(select 1 from public.user_blocks where (blocker_id=sender and blocked_id=target) or (blocker_id=target and blocked_id=sender)) then raise exception 'Sharing unavailable'; end if;
 -- A waiting transaction must not retain an expired Premium entitlement or
 -- backdate the duration to the transaction's start. Use one decision instant.
 decision_at := clock_timestamp();
 select exists(select 1 from public.premium_entitlements where user_id=sender and valid_until>decision_at) into premium;
 if not premium and duration_minutes<>15 then raise exception 'Premium required'; end if;
 insert into public.live_location_shares(sender_id,recipient_id,started_at,expires_at)
 values(sender,target,decision_at,decision_at+make_interval(mins=>duration_minutes)) returning id into share_id;
 return share_id;
end $function$;

-- Snapshot-isolated transactions can retain coordinates after a concurrent
-- block or consent downgrade. Return no rows for unsupported isolation levels
-- in both read and recovery RPCs, including through the precision v2 wrapper.
-- Recovery is not an authorization bypass, even if an old grant has not yet
-- been processed by the revocation trigger.
create or replace function private.my_active_live_locations()
returns table(share_id uuid, recipient_id uuid, expires_at timestamptz, updated_at timestamptz)
language sql stable security definer set search_path = '' as $function$
 -- One real-time cutoff per invocation, even inside a long transaction.
 with cutoff as materialized (select clock_timestamp() as at)
 select s.id,s.recipient_id,s.expires_at,s.updated_at from public.live_location_shares s cross join cutoff
 where pg_catalog.current_setting('transaction_isolation') in ('read committed','read uncommitted')
 and auth.uid() is not null and s.sender_id=auth.uid() and s.stopped_at is null and s.expires_at>cutoff.at
 and not exists(select 1 from public.user_blocks b where
 (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id) or
 (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id))
 -- Do not hide older active grants; callers page by share_id.
 order by s.id
$function$;

-- Live fixes must not remain readable through RPC after they become stale.
-- Keep active grant metadata so the recipient can wait for a new fix.
create or replace function private.read_live_location(share uuid)
returns table(latitude double precision, longitude double precision, accuracy_m double precision, updated_at timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = '' as $function$
 -- Keep the authorization and freshness decisions on one snapshot/cutoff.
 -- now() is the transaction start and can expose an expired or stale fix.
 with cutoff as materialized (select clock_timestamp() as at)
 select
  case when s.updated_at>cutoff.at-interval '120 seconds' and s.updated_at<=cutoff.at then s.latitude end,
  case when s.updated_at>cutoff.at-interval '120 seconds' and s.updated_at<=cutoff.at then s.longitude end,
  case when s.updated_at>cutoff.at-interval '120 seconds' and s.updated_at<=cutoff.at then s.accuracy_m end,
  s.updated_at,s.expires_at
 from public.live_location_shares s cross join cutoff where s.id=share and auth.uid() is not null
 and pg_catalog.current_setting('transaction_isolation') in ('read committed','read uncommitted')
 and auth.uid() in (s.sender_id,s.recipient_id) and s.stopped_at is null and s.expires_at>cutoff.at
 and not exists(select 1 from public.user_blocks b where (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id) or (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id))
$function$;

create or replace function private.revoke_gps_on_block()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
 if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
  raise exception 'GPS pair changes require READ COMMITTED semantics' using errcode='0A000';
 end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
   'zazimo:gps:' || least(new.blocker_id,new.blocked_id)::text || ':' || greatest(new.blocker_id,new.blocked_id)::text,0));
 update public.live_location_shares s
 set stopped_at=now(),latitude=null,longitude=null,accuracy_m=null
 where s.stopped_at is null and
 ((s.sender_id=new.blocker_id and s.recipient_id=new.blocked_id) or
  (s.sender_id=new.blocked_id and s.recipient_id=new.blocker_id));
 return new;
end $function$;

revoke all on function private.revoke_gps_on_block() from public, anon, authenticated;
drop trigger if exists revoke_gps_on_block on public.user_blocks;
create trigger revoke_gps_on_block after insert or update of blocker_id,blocked_id
on public.user_blocks for each row execute function private.revoke_gps_on_block();

-- Clear previously blocked grants too. No new grants or membership changes.
update public.live_location_shares s
set stopped_at=now(),latitude=null,longitude=null,accuracy_m=null
where s.stopped_at is null and exists (
 select 1 from public.user_blocks b where
 (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id) or
 (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id));

commit;
