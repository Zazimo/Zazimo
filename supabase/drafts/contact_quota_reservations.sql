-- SUPERSEDED EXPERIMENT: do not install this reservation draft alongside
-- unified_contact_on_accept.sql. The approved pending-only-spam rule is retained
-- in the acceptance-time candidate; no reservation triggers are installed.
-- Issue #55 / EXPERIMENTAL DESIGN, NOT DEPLOYED.
-- Reservation model for strict Free 5/24h outbound contact initiation.
-- Must be tested in isolated database and integrated with DM guard before merge.
-- Pending friendship invitations reserve quota; acceptance does not charge again.
-- Cancellation/rejection releases only an unused reservation; successful
-- acceptance converts reservation to a durable contact record.
--
-- IMPORTANT: Existing private.new_contact_log has UNIQUE(user_id,recipient_id)
-- for all time. Do not reuse it as a pending reservation table: it would make
-- canceled requests consume permanent contact identity and corrupt counters.

create table if not exists private.pending_contact_reservations (
  requester_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  friendship_id uuid not null unique references public.friendships(id) on delete cascade,
  reserved_at timestamptz not null default now(),
  primary key (requester_id, recipient_id),
  check (requester_id <> recipient_id)
);
create index if not exists pending_contact_reservations_daily
  on private.pending_contact_reservations(requester_id,reserved_at);
revoke all on private.pending_contact_reservations from public, anon, authenticated;

-- A shared quota guard must acquire the SAME requester advisory transaction
-- lock for: first outbound DM, new outgoing friendship, and acceptance.
-- Under that lock, compute:
--   count(distinct recipient_id) across active 24h contact log AND pending
--   reservations in the rolling 24h window (deduplicate by recipient).
-- Do not enforce only in the friendship trigger: DM insert can race otherwise.
-- If a request is older than 24h, acceptance needs a clear policy:
-- either reserve again at acceptance, or preserve a durable slot; the former
-- can block the recipient, the latter is not a strict rolling-window cap.
-- No triggers are installed here until these semantics are decided and tested.

-- DECISION PROPOSAL for delayed acceptance (not yet approved):
-- Treat the five-per-24h limit as a limit on INITIATING new contacts,
-- not a hard limit on how many recipients can accept later.
-- A pending invitation reserves one initiation slot at send time, but that
-- reservation ages out of the rolling 24h count without deleting the invitation.
-- Accepting it later is allowed and does not spend a new initiation slot.
-- If a sender has five active reservations, a sixth new invitation or first DM
-- to a different recipient must be rejected until a slot expires/releases.
-- For duplicate pending requests to the same recipient, do not charge twice.
-- Rejection or withdrawal releases an unaccepted reservation. Acceptance
-- converts to established contact and must not double-charge initiation.
-- This model preserves recipient autonomy and a strict initiation-rate limit;
-- it does NOT guarantee at most five accepted contacts in any 24h window.
-- Product wording must say 'five newly initiated contacts per 24 hours'.

-- Draft implementation of invitation reservation; not installed.
-- Assumes friendship statuses pending/accepted and requester ownership.
create or replace function private.reserve_outbound_friend_contact()
returns trigger language plpgsql security definer set search_path=''
as $$
declare actor uuid := auth.uid(); used integer;
begin
  if actor is null or actor <> new.requester_id or new.status <> 'pending'
  then raise exception 'Invalid outgoing friend request'; end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('new-contact:'||actor::text,0));
  if exists(select 1 from private.new_contact_log l
    where l.user_id=actor and l.recipient_id=new.recipient_id)
  then return new; end if;
  if exists(select 1 from private.pending_contact_reservations r
    where r.requester_id=actor and r.recipient_id=new.recipient_id)
  then return new; end if;
  select count(*) into used from (
    select recipient_id from private.new_contact_log
      where user_id=actor and created_at>now()-interval '24 hours'
    union
    select recipient_id from private.pending_contact_reservations
      where requester_id=actor and reserved_at>now()-interval '24 hours'
  ) counted;
  if not exists(select 1 from public.premium_entitlements e
    where e.user_id=actor and e.valid_until>now()) and used>=5
  then raise exception 'Free: daily new contact initiation limit reached'; end if;
  -- A BEFORE INSERT friendship trigger cannot insert a reservation referencing
  -- new.id before its referenced friendship row exists. Install reservation in
  -- an AFTER INSERT trigger or defer the FK; see implementation below.
  return new;
end $$;

-- WARNING: no trigger attached: reservation insert must be atomic with quota
-- check and must use AFTER INSERT, after friendship FK exists. A BEFORE check
-- and AFTER insert in the same transaction with advisory lock acquired in the
-- BEFORE trigger can work, but only if no bypass insert path is available.
-- Pending acceptance must convert the reservation without charging again.

-- Atomic AFTER INSERT reservation: friendship row exists for FK, and the
-- advisory transaction lock serializes this check+insert with other requests.
-- DO NOT ATTACH until the direct-message quota guard counts reservations too.
create or replace function private.record_pending_friend_reservation()
returns trigger language plpgsql security definer set search_path=''
as $$
declare actor uuid := auth.uid(); used integer;
begin
  if actor is null or actor <> new.requester_id or new.status <> 'pending'
  then raise exception 'Invalid outgoing friend request'; end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('new-contact:'||actor::text,0));
  if exists(select 1 from private.new_contact_log l
    where l.user_id=actor and l.recipient_id=new.recipient_id)
  then return new; end if;
  if exists(select 1 from private.pending_contact_reservations r
    where r.requester_id=actor and r.recipient_id=new.recipient_id)
  then return new; end if;
  select count(*) into used from (
    select recipient_id from private.new_contact_log
      where user_id=actor and created_at>now()-interval '24 hours'
    union
    select recipient_id from private.pending_contact_reservations
      where requester_id=actor and reserved_at>now()-interval '24 hours'
  ) contacts;
  if not exists(select 1 from public.premium_entitlements e
    where e.user_id=actor and e.valid_until>now()) and used>=5
  then raise exception 'Free: daily new contact initiation limit reached'; end if;
  insert into private.pending_contact_reservations
    (requester_id,recipient_id,friendship_id)
    values(actor,new.recipient_id,new.id);
  return new;
end $$;

-- Draft release-on-accept: remove reservation only AFTER the accepted
-- contact has been inserted into private.new_contact_log by the acceptance
-- trigger. Trigger firing order must be verified in disposable DB.
create or replace function private.release_accepted_friend_reservation()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if old.status='pending' and new.status='accepted' then
    delete from private.pending_contact_reservations
      where friendship_id=new.id and requester_id=new.requester_id;
  end if;
  return new;
end $$;

-- Draft release-on-delete: canceled/rejected friendship rows release the
-- reservation via ON DELETE CASCADE FK; rejected status updates need a separate
-- explicit release trigger after checking actual supported status values.
-- No triggers installed here: integration and functional tests still pending.

-- Lifecycle cleanup for rejected invitations. This function is intentionally
-- not attached until the status vocabulary and UPDATE permissions are verified.
create or replace function private.release_rejected_friend_reservation()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if old.status='pending' and new.status in ('rejected','declined','cancelled','canceled') then
    delete from private.pending_contact_reservations
    where friendship_id=new.id and requester_id=new.requester_id
      and recipient_id=new.recipient_id;
  end if;
  return new;
end $$;

-- SECURITY REVIEW: keep all three reservation lifecycle functions inaccessible
-- to anon/authenticated via direct EXECUTE. Triggers execute with definer rights.
revoke all on function private.record_pending_friend_reservation()
  from public, anon, authenticated;
revoke all on function private.release_accepted_friend_reservation()
  from public, anon, authenticated;
revoke all on function private.release_rejected_friend_reservation()
  from public, anon, authenticated;
revoke all on function private.reserve_outbound_friend_contact()
  from public, anon, authenticated;

-- The currently drafted accepted-friend guard inserts into the durable ledger.
-- Integrate with the release function only after verifying firing order and
-- updating the DM guard to include pending reservations. DO NOT DEPLOY YET.
