-- Issue #55: static, read-only candidate checks. Run only AFTER installing
-- unified_contact_on_accept.sql in a disposable test database.
-- Does not create or modify application users, messages, or friendships.
do $$
declare
  trigger_count integer;
  fn text;
begin
  select count(*) into trigger_count
  from pg_trigger t
  where t.tgrelid='public.friendships'::regclass
    and t.tgname='unified_contact_on_accept'
    and t.tgenabled='O'
    and not t.tgisinternal
    and (t.tgtype & 1)=1 -- row level
    and (t.tgtype & 16)=16 -- UPDATE
    and (t.tgtype & 2)=0; -- AFTER
  if trigger_count<>1 then
    raise exception 'Missing enabled AFTER UPDATE row trigger';
  end if;

  select pg_get_functiondef(p.oid) into fn
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='private' and p.proname='guard_accepted_friend_contact';
  if fn is null then raise exception 'Missing acceptance guard'; end if;
  if position('pg_advisory_xact_lock' in fn)=0 then
    raise exception 'Missing per-requester transaction lock';
  end if;
  if position('record_established_contact' in fn)=0 then
    raise exception 'Missing shared contact ledger';
  end if;
  if position('new.recipient_id' in fn)=0 then
    raise exception 'Missing recipient ownership check';
  end if;
  if position('old.status' in fn)=0 or position('new.status' in fn)=0 then
    raise exception 'Missing pending-to-accepted transition guard';
  end if;
end $$;

-- Behavioral checks now live in tests/db/unified-contact-acceptance.test.sql and
-- tests/db/unified-contact-concurrency.test.py; execute the dedicated CI workflow.
-- This candidate enforces the hard cap at acceptance, never at pending request.
-- Do not deploy before deciding recipient retry UX and verifying production RLS.
