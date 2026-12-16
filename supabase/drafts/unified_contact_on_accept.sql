-- #55 strict acceptance-time candidate; NOT a deployment migration.
-- Approved: pending requests consume only the independent 30/24h spam cap.
-- No reservation triggers. A sixth acceptance is deferred (transaction fails),
-- not charged to the recipient. Release gate: agree on retry UX vs soft cap.
-- Apply in a disposable database only; existing production guards untouched.
create or replace function private.record_established_contact(owner_id uuid, peer_id uuid)
returns void language plpgsql security definer set search_path=''
as $$
begin
  if owner_id is null or peer_id is null or owner_id=peer_id then
    raise exception 'Invalid contact pair';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('new-contact:'||owner_id::text,0));
  if exists(select 1 from private.new_contact_log l
    where l.user_id=owner_id and l.recipient_id=peer_id) then return; end if;
  if not exists(select 1 from public.premium_entitlements e
    where e.user_id=owner_id and e.valid_until>now())
    and (select count(*) from private.new_contact_log l
      where l.user_id=owner_id and l.created_at>now()-interval '24 hours')>=5
  then raise exception 'Free: daily new contact limit reached'; end if;
  insert into private.new_contact_log(user_id,recipient_id)
    values(owner_id,peer_id) on conflict do nothing;
end $$;

-- Existing DM reply exemption and lifetime directional ledger retained.
-- An accepted friendship is already an established contact, including for
-- the accepting recipient; do not charge again on their first message.
create or replace function private.guard_new_contacts()
returns trigger language plpgsql security definer set search_path=''
as $$
declare uid uuid:=auth.uid();
begin
  if uid is null or new.sender_id is distinct from uid then
    raise exception 'Invalid sender';
  end if;
  -- Same pair lock for reciprocal DMs and friendship acceptance.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'contact-pair:'||least(uid,new.recipient_id)::text||':'||greatest(uid,new.recipient_id)::text,0));
  if exists(select 1 from public.direct_messages m where
      (m.sender_id=uid and m.recipient_id=new.recipient_id) or
      (m.sender_id=new.recipient_id and m.recipient_id=uid))
    or exists(select 1 from public.friendships f where f.status='accepted' and
      ((f.requester_id=uid and f.recipient_id=new.recipient_id) or
       (f.requester_id=new.recipient_id and f.recipient_id=uid)))
    then return new; end if;
  perform private.record_established_contact(uid,new.recipient_id);
  return new;
end $$;

create or replace function private.guard_accepted_friend_contact()
returns trigger language plpgsql security definer set search_path=''
as $$
declare actor uuid:=auth.uid();
begin
  if old.status is distinct from 'pending' or new.status is distinct from 'accepted'
    then return new; end if;
  if actor is null or actor is distinct from old.recipient_id or
    new.requester_id is distinct from old.requester_id or
    new.recipient_id is distinct from old.recipient_id or new.id is distinct from old.id
    then raise exception 'Only recipient can accept'; end if;
  if not private.message_allowed(new.requester_id,new.recipient_id)
    or exists(select 1 from private.account_suspensions s
      where s.user_id in (new.requester_id,new.recipient_id)
        and s.revoked_at is null and s.expires_at>now())
    then raise exception 'Contact not permitted'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'contact-pair:'||least(new.requester_id,new.recipient_id)::text||':'||
    greatest(new.requester_id,new.recipient_id)::text,0));
  -- Directional accounting: previous inbound-only DM does not spend the
  -- requester's own quota; same requester's prior log is always idempotent.
  -- A pre-existing reverse accepted friendship is already established.
  if exists(select 1 from public.friendships f where f.id<>new.id and f.status='accepted' and
    ((f.requester_id=new.requester_id and f.recipient_id=new.recipient_id) or
     (f.requester_id=new.recipient_id and f.recipient_id=new.requester_id)))
    then return new; end if;
  perform private.record_established_contact(new.requester_id,new.recipient_id);
  return new;
end $$;

revoke all on function private.record_established_contact(uuid,uuid) from public,anon,authenticated;
revoke all on function private.guard_new_contacts() from public,anon,authenticated;
revoke all on function private.guard_accepted_friend_contact() from public,anon,authenticated;
drop trigger if exists unified_contact_on_accept on public.friendships;
create trigger unified_contact_on_accept after update of status on public.friendships
for each row execute function private.guard_accepted_friend_contact();
-- Existing free_new_contact_guard BEFORE INSERT and friend_request_rate are
-- intentionally retained. Before release, verify trusted-writer compatibility,
-- INSERT ON CONFLICT behavior, higher isolation levels and RLS/HTTP integration.
