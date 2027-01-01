-- Versioned RELEASE CANDIDATE. Do not apply to a hosted database without separate approval and hosted acceptance.
BEGIN;
SET LOCAL statement_timeout = '60s';
-- #55 strict acceptance-time candidate; NOT a deployment migration.
-- Approved: pending requests consume only the independent 30/24h spam cap.
-- No reservation triggers. A sixth acceptance is deferred (transaction fails),
-- not charged to the recipient. Release gate: agree on retry UX vs soft cap.
-- Apply in a disposable database only; existing production guards untouched.

-- The AFTER statement trigger depends on the existing BEFORE row trigger
-- acquiring the pair lock. Never install on a drifted/missing guard.
-- Execute this entire candidate in ONE transaction (including preflight).
-- Acquire both writer/DDL locks before checking the catalog, in fixed order.
-- NOWAIT avoids queuing a migration behind active user writes. The explicit
-- LOCK also rejects accidental autocommit execution before any function changes.
-- Bound subsequent DDL lock upgrades (including DROP TRIGGER).
lock table public.direct_messages, public.friendships,
  private.new_contact_log, private.friend_request_log,
  public.premium_entitlements, private.account_suspensions, public.user_blocks
  in share row exclusive mode nowait;
set local lock_timeout = '2s';
do $quota_preflight$
begin
  -- The superseded initiation-reservation experiment has incompatible
  -- product semantics. Refuse even a partially installed experiment;
  -- never drop its objects or silently combine the two charging models.
  if pg_catalog.to_regclass('private.pending_contact_reservations') is not null
     or exists (
       select 1 from pg_catalog.pg_proc p
       join pg_catalog.pg_namespace n on n.oid=p.pronamespace
       where n.nspname='private' and p.proname in (
         'reserve_outbound_friend_contact','record_pending_friend_reservation',
         'release_accepted_friend_reservation','release_rejected_friend_reservation')
     ) then
    raise exception 'Contact quota requires absence of superseded initiation reservations';
  end if;
  -- Rewrite rules run before row/statement triggers. A rule can discard
  -- a pending acceptance or redirect a conversation write, outside the
  -- reviewed transition-table and receipt contract. Neither production
  -- conversation table has rewrite rules; reject drift before installation.
  if exists (
    select 1 from pg_catalog.pg_rewrite r
    where r.ev_class in ('public.direct_messages'::pg_catalog.regclass,
                         'public.friendships'::pg_catalog.regclass)
  ) then
    raise exception 'Contact quota requires unmodified conversation rewrite paths';
  end if;
  -- RLS protects reads, deletes and other operations outside the quota
  -- triggers. Reject a drifted table or a client-reachable BYPASSRLS role;
  -- installing contact accounting cannot repair either privacy boundary.
  if (select count(*) from pg_catalog.pg_class c
      where c.oid in ('public.direct_messages'::pg_catalog.regclass,
                      'public.friendships'::pg_catalog.regclass)
        and c.relkind='r' and c.relrowsecurity)<>2
    or exists (
      select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
      where a.rolname in ('anon','authenticated')
        and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
        and (reachable.rolbypassrls or reachable.rolsuper)
    ) then
    raise exception 'Contact quota requires enabled conversation RLS and no client-reachable RLS bypass';
  end if;
  -- Ordinary trigger bindings do not fire in replica mode. A delegated
  -- SET privilege on session_replication_role would bypass both quotas
  -- and foreign-key checks even without BYPASSRLS. Refuse that catalog
  -- state and refuse an installer already running in replica mode.
  if pg_catalog.current_setting('session_replication_role') = 'replica'
    or exists (
      select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
      where a.rolname in ('anon','authenticated')
        and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
        and pg_catalog.has_parameter_privilege(reachable.oid,'session_replication_role','SET')
    ) then
    raise exception 'Contact quota requires origin triggers and no client-reachable replication SET';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgrelid='public.direct_messages'::pg_catalog.regclass
      and t.tgname='free_new_contact_guard'
      and t.tgfoid=pg_catalog.to_regprocedure('private.guard_new_contacts()')
      and t.tgtype=7 and t.tgenabled in ('O','A')
      and not t.tgisinternal and t.tgqual is null and t.tgnargs=0
  ) then
    raise exception 'Contact quota migration requires enabled original BEFORE INSERT row guard';
  end if;
  -- Pending requests intentionally do not consume established-contact quota.
  -- The independent spam guard must therefore be present and unconditional.
  if not exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgrelid='public.friendships'::pg_catalog.regclass
      and t.tgname='friend_request_rate'
      and t.tgfoid=pg_catalog.to_regprocedure('private.guard_friend_request_rate()')
      and t.tgtype=7 and t.tgenabled in ('O','A')
      and not t.tgisinternal and t.tgqual is null and t.tgnargs=0
  ) then
    raise exception 'Contact quota migration requires enabled original friend request rate guard';
  end if;
  -- All four authorization boundaries depend on this existing helper.
  -- Refuse unknown bodies or planner/security drift rather than installing
  -- a contact quota that silently accepts a blocked pair.
  if not exists (
    select 1 from pg_catalog.pg_proc p
    join pg_catalog.pg_language l on l.oid=p.prolang
    where p.oid=pg_catalog.to_regprocedure('private.message_allowed(uuid,uuid)')
      and p.prokind='f' and p.prorettype='boolean'::pg_catalog.regtype
      and not p.proretset and p.prosecdef and p.provolatile='s'
      and not p.proisstrict and l.lanname='sql'
      and p.proconfig=array['search_path=""']
      and pg_catalog.pg_get_userbyid(p.proowner)=current_user
      and pg_catalog.md5(p.prosrc)='7f9986d924710aa2ec02fdcf3605886d'
  ) then
    raise exception 'Contact quota requires reviewed message_allowed dependency';
  end if;
  -- The restrictive receipt policy delegates to this helper. Merely
  -- checking its policy expression would accept a replaced helper that
  -- always reports that a suspended recipient is active.
  if not exists (
    select 1 from pg_catalog.pg_proc p
    join pg_catalog.pg_language l on l.oid=p.prolang
    where p.oid=pg_catalog.to_regprocedure('private.account_is_suspended()')
      and p.prokind='f' and p.prorettype='boolean'::pg_catalog.regtype
      and not p.proretset and p.prosecdef and p.provolatile='s'
      and not p.proisstrict and l.lanname='sql'
      and p.proconfig=array['search_path=""']
      and pg_catalog.pg_get_userbyid(p.proowner)=current_user
      and pg_catalog.md5(p.prosrc)='9087ad0c8df563b2d7d45b30a14bcd6f'
  ) then
    raise exception 'Contact quota requires reviewed account_is_suspended dependency';
  end if;
  -- Crossed requests must resolve to one row, independent of requester
  -- orientation and status. The candidate relies on the existing immediate
  -- undirected pair index for both identity and concurrent INSERT behavior.
  -- Refuse drift rather than creating an index or repairing real rows here.
  if not exists (
    select 1 from pg_catalog.pg_index i
    where i.indrelid='public.friendships'::pg_catalog.regclass
      and i.indisunique and i.indimmediate and i.indisvalid
      and i.indisready and i.indislive and i.indpred is null
      and i.indnkeyatts=2
      and pg_catalog.lower(pg_catalog.pg_get_indexdef(i.indexrelid,1,false))
        ='least(requester_id, recipient_id)'
      and pg_catalog.lower(pg_catalog.pg_get_indexdef(i.indexrelid,2,false))
        ='greatest(requester_id, recipient_id)'
  ) then
    raise exception 'Contact quota requires immediate unique undirected friendship pair index';
  end if;
  -- The ledger is the quota authority. Direct writes (including DELETE or
  -- TRUNCATE), a client-reachable owner, or removal of pair uniqueness
  -- would defeat the guarded RPC/trigger path. Refuse drift, not repair it.
  if exists (
    select 1
    from (values ('private.new_contact_log'), ('private.friend_request_log')) expected(relation)
    left join pg_catalog.pg_class c on c.oid=pg_catalog.to_regclass(expected.relation)
    where not coalesce(
      c.relkind='r' and c.relrowsecurity
      and pg_catalog.pg_get_userbyid(c.relowner)=current_user
      and not exists (
        select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
        where a.rolname in ('anon','authenticated')
          and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
          and (reachable.oid=c.relowner or reachable.rolsuper or reachable.rolcreaterole
            or pg_catalog.has_table_privilege(reachable.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            or pg_catalog.has_any_column_privilege(reachable.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
      ),false)
  ) then
    raise exception 'Contact quota ledger owner, RLS or effective ACL mismatch';
  end if;
  -- The private ledgers must record actual charges. A custom BEFORE INSERT
  -- trigger can silently suppress a charge or backdate it; an INSERT rule
  -- can redirect or discard it even while ACLs and RLS remain correct.
  -- Production ledgers have no such write hooks. Preserve internal FK
  -- triggers (account deletion) and refuse unreviewed custom hooks.
  if exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgrelid in ('private.new_contact_log'::pg_catalog.regclass,
                       'private.friend_request_log'::pg_catalog.regclass)
      and not t.tgisinternal
  ) or exists (
    select 1 from pg_catalog.pg_rewrite r
    where r.ev_class in ('private.new_contact_log'::pg_catalog.regclass,
                         'private.friend_request_log'::pg_catalog.regclass)
  ) then
    raise exception 'Contact quota ledger requires unmodified write paths';
  end if;
  -- Quota and moderation are server authorities. A client-reachable
  -- INSERT/UPDATE/DELETE (including column-level grants) on either table
  -- could mint Premium or remove a suspension without going through the
  -- contact guards. Read access is not part of this write-boundary check.
  if exists (
    select 1
    from (values ('public.premium_entitlements'), ('private.account_suspensions')) expected(relation)
    left join pg_catalog.pg_class c on c.oid=pg_catalog.to_regclass(expected.relation)
    where not coalesce(
      c.relkind='r' and c.relrowsecurity
      and pg_catalog.pg_get_userbyid(c.relowner)=current_user
      and not exists (
        select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
        where a.rolname in ('anon','authenticated')
          and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
          and (reachable.oid=c.relowner or reachable.rolsuper or reachable.rolcreaterole
            or pg_catalog.has_table_privilege(reachable.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
            or pg_catalog.has_any_column_privilege(reachable.oid,c.oid,'INSERT,UPDATE'))
      ),false)
  ) then
    raise exception 'Contact quota entitlement or suspension authority writable by application role';
  end if;
  -- Entitlement and suspension writes are trusted only through reviewed paths.
  -- A custom trigger can silently suppress a suspension or extend Premium;
  -- a rewrite rule can redirect either authority's writes despite intact ACLs.
  -- Both production tables currently have no custom triggers or rules.
  if exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgrelid in ('public.premium_entitlements'::pg_catalog.regclass,
                       'private.account_suspensions'::pg_catalog.regclass)
      and not t.tgisinternal
  ) or exists (
    select 1 from pg_catalog.pg_rewrite r
    where r.ev_class in ('public.premium_entitlements'::pg_catalog.regclass,
                         'private.account_suspensions'::pg_catalog.regclass)
  ) then
    raise exception 'Contact quota entitlement or suspension authority requires unmodified write paths';
  end if;
  -- The reviewed message_allowed helper trusts the block relation. A
  -- client-reachable TRUNCATE bypasses row policies and can remove a
  -- recipient's block; UPDATE/ownership/trigger privileges also invalidate
  -- this boundary. Ordinary RLS-scoped block/unblock DML remains permitted.
  if not exists (
    select 1 from pg_catalog.pg_class c
    where c.oid=pg_catalog.to_regclass('public.user_blocks')
      and c.relkind='r' and c.relrowsecurity
      and pg_catalog.pg_get_userbyid(c.relowner)=current_user
      and not exists (
        select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
        where a.rolname in ('anon','authenticated')
          and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
          and (reachable.oid=c.relowner or reachable.rolsuper or reachable.rolcreaterole
            or pg_catalog.has_table_privilege(reachable.oid,c.oid,'UPDATE,TRUNCATE,TRIGGER')
            or pg_catalog.has_any_column_privilege(reachable.oid,c.oid,'UPDATE'))
      )
  ) then
    raise exception 'Contact quota block authority owner, RLS or effective ACL mismatch';
  end if;
  -- A custom hook or rule can suppress a block before the reviewed
  -- message_allowed helper sees it. Permit the separately reviewed GPS
  -- revocation hook only, so #55 can be installed before OR after #53.
  -- No GPS function or table is required on a pre-GPS deployment.
  if exists (
    select 1 from pg_catalog.pg_trigger t
    join pg_catalog.pg_proc p on p.oid=t.tgfoid
    where t.tgrelid='public.user_blocks'::pg_catalog.regclass
      and not t.tgisinternal
      and not coalesce((
        t.tgname='revoke_gps_on_block'
        and p.oid=pg_catalog.to_regprocedure('private.revoke_gps_on_block()')
        and t.tgtype=21 and t.tgenabled in ('O','A')
        and t.tgqual is null and t.tgnargs=0 and t.tgconstraint=0
        and (select array_agg(a.attname::text order by a.attname)
             from pg_catalog.pg_attribute a where a.attrelid=t.tgrelid
               and not a.attisdropped and a.attnum=any(t.tgattr))
          =array['blocked_id','blocker_id']::text[]
        and p.prosecdef and p.provolatile='v' and not p.proisstrict
        and p.proparallel='u' and not p.proretset
        and p.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql')
        and p.proconfig=array['search_path=""']
        and pg_catalog.pg_get_userbyid(p.proowner)=current_user
        and pg_catalog.md5(p.prosrc)='cda899517472e48d9766cccf2e651b40'
        and not exists(select 1 from pg_catalog.pg_trigger other
          where other.tgfoid=p.oid and other.oid<>t.oid)
        and not exists(select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
          where a.rolname in ('anon','authenticated')
            and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
            and pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
      ),false)
  ) or exists (
    select 1 from pg_catalog.pg_rewrite r
    where r.ev_class='public.user_blocks'::pg_catalog.regclass
  ) then
    raise exception 'Contact quota requires reviewed block authority write paths';
  end if;
  -- RLS enabled alone is not enough: a permissive DELETE/ALL policy can
  -- let a blocked peer remove another person's block. Require the exact
  -- reviewed owner-scoped policy set (names are not security-relevant).
  -- Any additional policy or different role/predicate needs fresh review.
  if (select count(*) from pg_catalog.pg_policies
      where schemaname='public' and tablename='user_blocks')<>3
    or (select count(*) from pg_catalog.pg_policies
      where schemaname='public' and tablename='user_blocks'
        and permissive='PERMISSIVE' and roles=array['authenticated']::pg_catalog.name[]
        and (
          (cmd in ('SELECT','DELETE') and with_check is null
            and pg_catalog.regexp_replace(qual,'[[:space:]]','','g')
              ='(blocker_id=(SELECTauth.uid()ASuid))')
          or (cmd='INSERT' and qual is null
            and pg_catalog.regexp_replace(with_check,'[[:space:]]','','g')
              ='(blocker_id=(SELECTauth.uid()ASuid))')
        ))<>3
    or (select count(distinct cmd) from pg_catalog.pg_policies
      where schemaname='public' and tablename='user_blocks')<>3
  then
    raise exception 'Contact quota requires reviewed owner-scoped block policies';
  end if;
  -- Quota triggers cannot protect unrelated reads, deletes or read receipts.
  -- Require the reviewed production policies for these operations; INSERT and
  -- friendship UPDATE remain independently guarded at the trigger boundary.
  -- Names and whitespace do not matter; duplicate/widened/ALL policies do.
  if (with expected(tablename,cmd,permissive,qual,with_check) as (values
    ('direct_messages','SELECT','PERMISSIVE','((sender_id=(SELECTauth.uid()ASuid))OR(recipient_id=(SELECTauth.uid()ASuid)))',null),
    ('direct_messages','DELETE','PERMISSIVE','(sender_id=(SELECTauth.uid()ASuid))',null),
    ('direct_messages','UPDATE','PERMISSIVE','(recipient_id=(SELECTauth.uid()ASuid))','(recipient_id=(SELECTauth.uid()ASuid))'),
    ('direct_messages','UPDATE','RESTRICTIVE','(NOT(SELECTprivate.account_is_suspended()ASaccount_is_suspended))','(NOT(SELECTprivate.account_is_suspended()ASaccount_is_suspended))'),
    ('friendships','SELECT','PERMISSIVE','(((SELECTauth.uid()ASuid)=requester_id)OR((SELECTauth.uid()ASuid)=recipient_id))',null),
    ('friendships','DELETE','PERMISSIVE','(((SELECTauth.uid()ASuid)=requester_id)OR((SELECTauth.uid()ASuid)=recipient_id))',null)
  ), actual as (
    select tablename::text,cmd,permissive,
      pg_catalog.regexp_replace(qual,'[[:space:]]','','g') qual,
      pg_catalog.regexp_replace(with_check,'[[:space:]]','','g') with_check
    from pg_catalog.pg_policies
    where schemaname='public' and (
      (tablename='direct_messages' and cmd in ('SELECT','DELETE','UPDATE','ALL'))
      or (tablename='friendships' and cmd in ('SELECT','DELETE','ALL'))
    )
    and roles=array['authenticated']::pg_catalog.name[]
  )
  select exists((select * from actual except all select * from expected)
    union all (select * from expected except all select * from actual)) 
    or exists(select 1 from pg_catalog.pg_policies
      where schemaname='public' and (
        (tablename='direct_messages' and cmd in ('SELECT','DELETE','UPDATE','ALL'))
        or (tablename='friendships' and cmd in ('SELECT','DELETE','ALL'))
      ) and roles is distinct from array['authenticated']::pg_catalog.name[])) then
    raise exception 'Contact quota requires reviewed conversation read/delete/receipt policies';
  end if;
  -- DM accounting runs on actual INSERTs. A client must not repoint an
  -- existing message to a new pair (or change its id to interfere with
  -- transition-table identity). Leave read-receipt updates and the existing
  -- friend status grants unchanged; friendship identity is trigger-guarded.
  if exists (
    select 1 from pg_catalog.pg_class c
    cross join pg_catalog.pg_roles app_role cross join pg_catalog.pg_roles reachable
    where c.oid in ('public.direct_messages'::pg_catalog.regclass,'public.friendships'::pg_catalog.regclass)
      and app_role.rolname in ('anon','authenticated')
      and pg_catalog.pg_has_role(app_role.oid,reachable.oid,'MEMBER')
      and (reachable.oid=c.relowner or reachable.rolsuper or reachable.rolcreaterole
        or pg_catalog.has_table_privilege(reachable.oid,c.oid,'TRUNCATE,TRIGGER')
        or (c.oid='public.direct_messages'::pg_catalog.regclass and (
          exists(select 1 from pg_catalog.pg_attribute a
            where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
              and (a.attname<>'read_at' or app_role.rolname='anon')
              and pg_catalog.has_column_privilege(reachable.oid,c.oid,a.attnum,'UPDATE'))
        )))
  ) then
    raise exception 'Contact quota message identity or trigger boundary writable by application role';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint c
    where c.conrelid='private.new_contact_log'::pg_catalog.regclass
      and c.contype='p' and c.convalidated and not c.condeferrable
      and pg_catalog.cardinality(c.conkey)=2
      and (select count(*) from pg_catalog.pg_attribute a
        where a.attrelid=c.conrelid and not a.attisdropped
          and a.attname in ('user_id','recipient_id') and a.attnum=any(c.conkey))=2
  ) then
    raise exception 'Contact quota ledger requires nondeferrable pair primary key';
  end if;
end $quota_preflight$;

-- A legacy BEFORE trigger could log an attempted insert that never produced
-- a message. Keep those directional charges intact. Only successful contact
-- events in this candidate can establish a durable two-way exemption.
-- Reuse the private ledger and its FK lifetime. No message content is kept.
do $pair_proof$
begin
  if not exists (select 1 from pg_catalog.pg_attribute
      where attrelid='private.new_contact_log'::pg_catalog.regclass
        and attname='confirmed_pair' and not attisdropped) then
    alter table private.new_contact_log add column confirmed_pair boolean not null default false;
    comment on column private.new_contact_log.confirmed_pair is 'ZAZIMO #55 confirmed contact pair v1';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_attribute a join pg_catalog.pg_attrdef d
      on d.adrelid=a.attrelid and d.adnum=a.attnum
    where a.attrelid='private.new_contact_log'::pg_catalog.regclass
      and a.attname='confirmed_pair' and not a.attisdropped
      and a.atttypid='boolean'::pg_catalog.regtype and a.attnotnull
      and a.attgenerated='' and pg_catalog.pg_get_expr(d.adbin,d.adrelid)='false'
      and pg_catalog.col_description(a.attrelid,a.attnum)='ZAZIMO #55 confirmed contact pair v1'
  ) then raise exception 'Contact quota requires reviewed pair confirmation column'; end if;
end $pair_proof$;

-- Retain the original BEFORE trigger binding and serialize pending requests
-- before insertion. Charge only actual inserts in the AFTER recheck below:
-- ON CONFLICT DO NOTHING fires BEFORE triggers even when no request is sent.
-- Preserve the existing privileged null-JWT path pending compatibility review,
-- but a client role without a subject is not a trusted writer.
create or replace function private.guard_friend_request_rate()
returns trigger language plpgsql security definer set search_path=''
as $friend_rate$
declare uid uuid:=auth.uid();
begin
  if uid is null then
    -- SECURITY DEFINER changes current_user, not the outer SET ROLE.
    -- A client may also have SET ROLE access to a delegated role. Reject
    -- missing subjects along those membership paths, even if RLS drifts.
    if exists (
      select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles outer_role
      where a.rolname in ('anon','authenticated')
        and outer_role.rolname::text in (pg_catalog.current_setting('role',true),session_user::text)
        and pg_catalog.pg_has_role(a.oid,outer_role.oid,'MEMBER')
    ) then
      raise exception 'Authentication required for friend request' using errcode='42501';
    end if;
    return new;
  end if;
  if new.requester_id is distinct from uid then
    raise exception 'Invalid requester';
  end if;
  if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted')
    then raise exception 'Friend request rate requires read committed isolation'; end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('friend-rate:'||uid::text,0));
  return new;
end $friend_rate$;
revoke all on function private.guard_friend_request_rate() from public,anon,authenticated;

create or replace function private.record_established_contact(owner_id uuid, peer_id uuid)
returns void language plpgsql security definer set search_path=''
as $record_contact$
declare decision_at timestamptz;
begin
  -- Advisory locks serialize decisions, but cannot refresh a transaction's
  -- snapshot at REPEATABLE READ/SERIALIZABLE. Fail closed there until a
  -- versioned lock-row design is explicitly supported and tested.
  if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted')
  then raise exception 'Contact quota requires read committed isolation'; end if;
  if owner_id is null or peer_id is null or owner_id=peer_id then
    raise exception 'Invalid contact pair';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('new-contact:'||owner_id::text,0));
  -- Use the actual decision instant after waiting for the owner lock.
  -- Transaction-start time can retain expired Premium or backdate a charge.
  decision_at := pg_catalog.clock_timestamp();
  -- The callers have checked blocks and suspensions under the pair lock.
  -- The rolling window limits new pairs only. Deleting a message or ending
  -- friendship never refunds the initiator or charges the other party.
  if exists(select 1 from private.new_contact_log l
    where l.user_id=peer_id and l.recipient_id=owner_id and l.confirmed_pair)
    then return; end if;
  if exists(select 1 from private.new_contact_log l
    where l.user_id=owner_id and l.recipient_id=peer_id) then
    update private.new_contact_log set confirmed_pair=true
      where user_id=owner_id and recipient_id=peer_id and not confirmed_pair;
    return;
  end if;
  if not exists(select 1 from public.premium_entitlements e
    where e.user_id=owner_id and e.valid_until>decision_at)
    and (select count(*) from private.new_contact_log l
      where l.user_id=owner_id and l.created_at>decision_at-interval '24 hours')>=5
  then raise exception 'Free: daily new contact limit reached'; end if;
  insert into private.new_contact_log(user_id,recipient_id,created_at,confirmed_pair)
    values(owner_id,peer_id,decision_at,true)
    on conflict (user_id,recipient_id) do nothing;
end $record_contact$;

-- Acquire the pair lock before an attempted insert, but charge only rows
-- actually inserted. BEFORE INSERT also fires for ON CONFLICT DO NOTHING.
create or replace function private.guard_new_contacts()
returns trigger language plpgsql security definer set search_path=''
as $$
declare uid uuid:=auth.uid();
begin
  if uid is null or new.sender_id is distinct from uid then
    raise exception 'Invalid sender';
  end if;
  -- Reject invalid attempted pairs before taking the pair lock, even if an
  -- INSERT conflict would skip the AFTER statement validation entirely.
  -- Retain the final-row validation after other BEFORE triggers.
  if new.recipient_id is null or new.recipient_id=uid then
    raise exception 'Invalid contact pair' using errcode='42501';
  end if;
  if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted')
    then raise exception 'Contact quota requires read committed isolation'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'contact-pair:'||least(uid,new.recipient_id)::text||':'||greatest(uid,new.recipient_id)::text,0));
  return new;
end $$;

-- The transition relation contains only rows this statement really inserted.
-- Exclude all of them from the prior-conversation lookup: a multi-row first
-- contact must not see its own sibling rows and bypass the quota. Failure
-- rolls back the complete statement, including message/push trigger writes.
create or replace function private.charge_inserted_contacts()
returns trigger language plpgsql security definer set search_path=''
as $$
declare pair record; uid uuid:=auth.uid();
begin
  -- A later BEFORE INSERT trigger can rewrite the recipient after the
  -- original guard took its pair lock. Serialize the actual final pairs
  -- before acquiring any owner lock; normally these locks are already held.
  -- Never charge or authorize a different pair using the attempted row.
  for pair in select distinct sender_id,recipient_id from inserted_messages
    order by sender_id,recipient_id
  loop
    if uid is null or pair.sender_id is distinct from uid then
      raise exception 'Invalid sender';
    end if;
    if pair.recipient_id is null or pair.recipient_id=uid then
      raise exception 'Invalid contact pair';
    end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      'contact-pair:'||least(uid,pair.recipient_id)::text||':'||
      greatest(uid,pair.recipient_id)::text,0));
  end loop;
  for pair in select distinct sender_id,recipient_id from inserted_messages
    order by sender_id,recipient_id
  loop
    -- Only an explicit TRUE permits the operation; a NULL authorization
    -- result must fail closed, including for privileged writes bypassing RLS.
    -- The INSERT policy can see a snapshot taken before the pair-lock wait.
    -- New contacts can also wait for the owner lock after that policy check.
    -- Recheck after both waits for every actually inserted pair, including
    -- established contacts. Match the deployed DM rule: block either way,
    -- suspension of the sender (not the recipient).
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('new-contact:'||uid::text,0));
    if private.message_allowed(uid,pair.recipient_id) is distinct from true
      or exists(select 1 from private.account_suspensions s
        where s.user_id=uid and s.revoked_at is null
          and s.expires_at>pg_catalog.clock_timestamp())
      then raise exception 'Contact not permitted' using errcode='42501'; end if;
    if exists(select 1 from public.direct_messages m where
        ((m.sender_id=uid and m.recipient_id=pair.recipient_id) or
         (m.sender_id=pair.recipient_id and m.recipient_id=uid))
        and not exists(select 1 from inserted_messages n where n.id=m.id))
      or exists(select 1 from public.friendships f where f.status='accepted' and
        ((f.requester_id=uid and f.recipient_id=pair.recipient_id) or
         (f.requester_id=pair.recipient_id and f.recipient_id=uid)))
    then
      -- A real new message now corroborates a historical charge. Preserve
      -- the old timestamp and never synthesize a missing billing record.
      update private.new_contact_log l set confirmed_pair=true
        where not l.confirmed_pair and
          ((l.user_id=uid and l.recipient_id=pair.recipient_id) or
           (l.user_id=pair.recipient_id and l.recipient_id=uid));
      continue;
    end if;
    perform private.record_established_contact(uid,pair.recipient_id);
  end loop;
  return null;
end $$;

-- Production combines a permissive sender policy with a restrictive pair
-- policy. Enforce the same invariants independently of RLS, including for
-- privileged paths and future policy drift: every friendship starts pending,
-- and a pending request cannot bypass the block check.
-- The BEFORE rate trigger acquires the per-requester lock. Its charge is
-- deferred to the actual INSERT event, after the fresh authorization check.
create or replace function private.guard_pending_friend_insert()
returns trigger language plpgsql security definer set search_path=''
as $pending_friend$
declare actor uuid:=auth.uid(); decision_at timestamptz;
begin
  -- Enforce the same non-null, distinct pair invariant as the DM path.
  -- Keep this independent of table CHECK/NOT NULL constraints: the reviewed
  -- block helper only checks blocks and can return TRUE for invalid pairs.
  if new.requester_id is null or new.recipient_id is null
    or new.requester_id=new.recipient_id then
    raise exception 'Invalid contact pair' using errcode='42501';
  end if;
  if new.status is distinct from 'pending' then
    raise exception 'Friendship must start pending' using errcode='42501';
  end if;
  -- Repeat at the final row boundary: a later trigger or definer caller
  -- must not convert a client request into a trusted null-subject write.
  if actor is null and exists (
      select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles outer_role
      where a.rolname in ('anon','authenticated')
        and outer_role.rolname::text in (pg_catalog.current_setting('role',true),session_user::text)
        and pg_catalog.pg_has_role(a.oid,outer_role.oid,'MEMBER')
    ) then
    raise exception 'Authentication required for friend request' using errcode='42501';
  end if;
  if actor is not null and new.requester_id is distinct from actor then
    raise exception 'Invalid requester';
  end if;
  if private.message_allowed(new.requester_id,new.recipient_id) is distinct from true
    or exists(select 1 from private.account_suspensions s
      where s.user_id=new.requester_id and s.revoked_at is null
        and s.expires_at>pg_catalog.clock_timestamp()) then
    raise exception 'Contact not permitted' using errcode='42501';
  end if;
  if tg_when='AFTER' and actor is not null then
    -- Re-acquire the lock defensively (normally already held from BEFORE).
    -- Evaluate the rolling window after any unique-index wait.
    if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted')
      then raise exception 'Friend request rate requires read committed isolation'; end if;
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('friend-rate:'||actor::text,0));
    -- If the lock was not held, do not rely on pre-wait authorization.
    if private.message_allowed(new.requester_id,new.recipient_id) is distinct from true
    or exists(select 1 from private.account_suspensions s
      where s.user_id=new.requester_id and s.revoked_at is null
        and s.expires_at>pg_catalog.clock_timestamp()) then
      raise exception 'Contact not permitted' using errcode='42501';
    end if;
    decision_at:=pg_catalog.clock_timestamp();
    if (select count(*) from private.friend_request_log l
        where l.user_id=actor and l.created_at>decision_at-interval '24 hours')>=30
      then raise exception 'Friend request daily limit reached'; end if;
    insert into private.friend_request_log(user_id,created_at)
      values(actor,decision_at);
  end if;
  return new;
end $pending_friend$;

create or replace function private.guard_accepted_friend_contact()
returns trigger language plpgsql security definer set search_path=''
as $$
declare actor uuid:=auth.uid();
begin
  -- The pair and row ID are immutable, even when a future policy, column
  -- grant or privileged writer would allow a status-unchanged UPDATE.
  -- Repointing a pending request bypasses its spam charge; repointing an
  -- accepted relationship grants a new contact without a quota decision.
  if new.id is distinct from old.id
    or new.requester_id is distinct from old.requester_id
    or new.recipient_id is distinct from old.recipient_id then
    raise exception 'Friendship identity is immutable' using errcode='42501';
  end if;
  if old.status is not distinct from new.status then return new; end if;
  if old.status is distinct from 'pending' or new.status is distinct from 'accepted' then
    raise exception 'Invalid friendship transition' using errcode='42501';
  end if;
  if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted')
    then raise exception 'Contact quota requires read committed isolation'; end if;
  if actor is null or actor is distinct from old.recipient_id
    then raise exception 'Only recipient can accept'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'contact-pair:'||least(new.requester_id,new.recipient_id)::text||':'||
    greatest(new.requester_id,new.recipient_id)::text,0));
  -- Match the pair -> owner ordering used by first DMs. Check permissions
  -- after both potential waits, not against a pre-lock decision. The ledger
  -- helper re-acquires this transaction-scoped lock without waiting.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'new-contact:'||new.requester_id::text,0));
  if private.message_allowed(new.requester_id,new.recipient_id) is distinct from true
    or exists(select 1 from private.account_suspensions s
      where s.user_id in (new.requester_id,new.recipient_id)
        and s.revoked_at is null and s.expires_at>pg_catalog.clock_timestamp())
    then raise exception 'Contact not permitted'; end if;
  -- The peer may have sent the first DM, even after this request was sent.
  -- Confirmed pairs are already handled by the ledger helper. For legacy
  -- records require a surviving conversation as well. A historical reverse
  -- log alone may reflect a deleted thread or a legacy conflict-skipped DM.
  -- A message alone may belong to a sibling CTE in this very statement:
  -- both AFTER triggers must never exempt each other. Identity has no 24h
  -- cutoff. The requester's own prior charge is handled by the ledger helper.
  if exists(select 1 from private.new_contact_log l
      where l.user_id=new.recipient_id and l.recipient_id=new.requester_id
        and not l.confirmed_pair)
    and exists(select 1 from public.direct_messages m where
      (m.sender_id=new.recipient_id and m.recipient_id=new.requester_id) or
      (m.sender_id=new.requester_id and m.recipient_id=new.recipient_id))
    then
      update private.new_contact_log set confirmed_pair=true
        where user_id=new.recipient_id and recipient_id=new.requester_id and not confirmed_pair;
      return new;
    end if;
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
revoke all on function private.charge_inserted_contacts() from public,anon,authenticated;
revoke all on function private.guard_pending_friend_insert() from public,anon,authenticated;
revoke all on function private.guard_accepted_friend_contact() from public,anon,authenticated;
drop trigger if exists unified_contact_after_insert on public.direct_messages;
create trigger unified_contact_after_insert after insert on public.direct_messages
referencing new table as inserted_messages for each statement
execute function private.charge_inserted_contacts();
drop trigger if exists unified_contact_pending_insert on public.friendships;
create trigger unified_contact_pending_insert before insert on public.friendships
for each row execute function private.guard_pending_friend_insert();
-- A unique-index conflict with an uncommitted delete can delay INSERT
-- after both the BEFORE trigger and RLS have evaluated permissions.
-- Recheck actual inserts in a fresh volatile-trigger snapshot and charge
-- only them. A denial rolls back the friendship and transactional push.
-- The BEFORE guards remain in place for serialization, identity and status.
drop trigger if exists unified_contact_pending_recheck on public.friendships;
create trigger unified_contact_pending_recheck after insert on public.friendships
for each row execute function private.guard_pending_friend_insert();
drop trigger if exists unified_contact_on_accept on public.friendships;
-- Watch final row identity and status, not the UPDATE target list.
-- A BEFORE UPDATE trigger can change either even when the caller's SET
-- clause does not mention it. Keep validation in the AFTER trigger.
create trigger unified_contact_on_accept after update on public.friendships
for each row when (
  old.status is distinct from new.status or
  old.id is distinct from new.id or
  old.requester_id is distinct from new.requester_id or
  old.recipient_id is distinct from new.recipient_id
)
execute function private.guard_accepted_friend_contact();
-- CREATE OR REPLACE preserves existing owners and grants. Revoking only
-- PUBLIC/anon/authenticated does not remove grants through other roles.
-- Fail the entire candidate transaction if any client-reachable role can
-- invoke a ledger helper or acquire a SECURITY DEFINER owner identity.
do $quota_acl$
begin
  if exists (
    select 1
    from (values
      ('private.record_established_contact(uuid,uuid)'),
      ('private.guard_new_contacts()'),
      ('private.charge_inserted_contacts()'),
      ('private.guard_friend_request_rate()'),
      ('private.guard_pending_friend_insert()'),
      ('private.guard_accepted_friend_contact()')
    ) expected(signature)
    left join pg_catalog.pg_proc p on p.oid=pg_catalog.to_regprocedure(expected.signature)
    where not coalesce(
      p.prosecdef and p.proconfig=array['search_path=""']
      and pg_catalog.pg_get_userbyid(p.proowner)=current_user
      and not exists (
        select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
        where a.rolname in ('anon','authenticated')
          and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
          and (reachable.oid=p.proowner or reachable.rolsuper
               or pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
      ),false)
  ) then
    raise exception 'Contact quota helper owner or effective ACL mismatch';
  end if;
end $quota_acl$;

-- Existing free_new_contact_guard BEFORE INSERT and friend_request_rate are
-- intentionally retained. No initiation reservations are installed.
-- Before release, verify trusted-writer compatibility, other rate-limit triggers,
-- hosted RLS/HTTP integration and product acceptance retry UX.

COMMIT;
