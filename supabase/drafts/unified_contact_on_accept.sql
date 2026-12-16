-- Draft for #55. Not deployed. Run in disposable DB before release.
-- Records accepted outgoing friendships in the same new-contact ledger as first DMs.
-- Acceptance is never rejected solely because the requester exhausted the quota.
-- Pending requests are excluded. Existing guard_new_contacts() continues handling DMs.
create or replace function private.guard_accepted_friend_contact()
returns trigger language plpgsql security definer set search_path=''
as $$
declare actor uuid := auth.uid();
begin
  if old.status is distinct from 'pending' or new.status is distinct from 'accepted'
     then return new; end if;
  -- Only recipient may accept, as required by friendship_accept RLS.
  if actor is null or actor <> new.recipient_id then
    raise exception 'Only recipient can accept';
  end if;
  -- Accepting an incoming request does NOT charge the recipient.
  -- Charge requester once for the newly established relationship.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('new-contact:'||new.requester_id::text,0));
  if exists(
    select 1 from private.new_contact_log l
    where l.user_id=new.requester_id and l.recipient_id=new.recipient_id
  ) then return new; end if;
  -- Existing conversation with this person may already have established the contact.
  if exists(select 1 from public.direct_messages m
    where (m.sender_id=new.requester_id and m.recipient_id=new.recipient_id)
       or (m.sender_id=new.recipient_id and m.recipient_id=new.requester_id))
  then return new; end if;
  -- No quota exception here: the recipient must be able to accept an already
  -- pending invitation, even if requester has since exhausted their quota.
  -- This accepted contact consumes requester's rolling quota for subsequent
  -- outbound contacts. Strict hard cap across asynchronous acceptances requires
  -- a separate reservation/product decision and is NOT guaranteed by this draft.
  insert into private.new_contact_log(user_id,recipient_id)
    values(new.requester_id,new.recipient_id) on conflict do nothing;
  return new;
end $$;

drop trigger if exists unified_contact_on_accept on public.friendships;
create trigger unified_contact_on_accept
after update of status on public.friendships
for each row execute function private.guard_accepted_friend_contact();

-- REQUIRED before deployment:
-- Acceptance cannot be blocked by requester quota, but concurrent accepted
-- pending requests can take the requester above 5/24h. Decide whether this
-- soft cap is acceptable or reservation at request creation is needed.
-- Check existing DM logging semantics, race conditions, old log entries,
-- suspended/blocked users, and grants. Add SQL tests and migration rollback.
