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
