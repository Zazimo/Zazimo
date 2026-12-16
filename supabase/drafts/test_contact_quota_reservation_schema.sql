-- Issue #55: non-destructive structural assertions for a disposable DB.
-- Run only after installing the draft reservation schema there.
do $$
declare
  pkey_count integer;
  fk_count integer;
  lock_present boolean;
  quota_present boolean;
begin
  select count(*) into pkey_count
  from pg_constraint c
  where c.conrelid='private.pending_contact_reservations'::regclass
    and c.contype='p'
    and pg_get_constraintdef(c.oid) like '%requester_id, recipient_id%';
  if pkey_count<>1 then raise exception 'Reservation pair primary key missing'; end if;
  select count(*) into fk_count
  from pg_constraint c
  where c.conrelid='private.pending_contact_reservations'::regclass
    and c.contype='f';
  if fk_count<3 then raise exception 'Expected requester, recipient and friendship FKs'; end if;
  select pg_get_functiondef(p.oid) like '%pg_advisory_xact_lock%',
         pg_get_functiondef(p.oid) like '%union%'
    into lock_present,quota_present
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='private' and p.proname='reserve_outbound_friend_contact';
  if not coalesce(lock_present,false) then raise exception 'Missing shared advisory lock'; end if;
  if not coalesce(quota_present,false) then raise exception 'Missing deduplicated quota union'; end if;
  if has_table_privilege('anon','private.pending_contact_reservations','INSERT')
     or has_table_privilege('authenticated','private.pending_contact_reservations','INSERT')
  then raise exception 'Client can insert reservations directly'; end if;
end $$;
-- Structural checks are NOT functional tests. Do not merge until transactional
-- fixture tests cover pending requests, DM vs invitation races, 5/6 boundary,
-- rejection/cancellation, Premium, late acceptance and FK ordering.
