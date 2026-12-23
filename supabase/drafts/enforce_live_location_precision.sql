-- DRAFT ONLY — issue #53. Review and test in a disposable DB before deploying.
-- Requires approximate_location_1km.sql from this branch.
-- Existing active shares are downgraded to approximate and precise coordinates cleared.
begin;
set local lock_timeout='3s';
set local statement_timeout='15s';
-- Protect the catalog preflight from concurrent table/trigger/ACL changes.
-- Refuse busy tables immediately; take the block table first, matching the
-- revocation path, and the share table at the DDL lock level from the start.
-- This candidate requires an isolated, quiet deployment window.
lock table public.user_blocks in access exclusive mode nowait;
lock table public.premium_entitlements in access exclusive mode nowait;
lock table public.live_location_shares in access exclusive mode nowait;
-- Do not allow direct table grants to bypass the precision RPC.
do $preflight$
declare role_name text;
begin
 -- New SECURITY DEFINER routines are owned by the migration executor.
 -- CREATE OR REPLACE also preserves an existing routine's owner.
 -- Refuse mismatched ownership instead of installing an unexpected
 -- privilege boundary (or silently changing ownership).
 if not exists (
  select 1 from pg_catalog.pg_class c
  where c.oid='public.live_location_shares'::pg_catalog.regclass
    and pg_catalog.pg_get_userbyid(c.relowner)=current_user
 ) then
  raise exception 'GPS precision migration must run as share table owner';
 end if;
 if exists (
  select 1 from pg_catalog.pg_proc p
  where p.oid=pg_catalog.to_regprocedure('private.update_live_location(uuid,double precision,double precision,double precision)')
    and p.proowner<>(select relowner from pg_catalog.pg_class where oid='public.live_location_shares'::pg_catalog.regclass)
 ) then
  raise exception 'GPS legacy update owner must match share table owner';
 end if;
 if not exists(select 1 from pg_class where oid='public.live_location_shares'::regclass and relrowsecurity) then
  raise exception 'GPS RLS required';
 end if;
 foreach role_name in array array['anon','authenticated'] loop
  if has_table_privilege(role_name,'public.live_location_shares','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  or has_any_column_privilege(role_name,'public.live_location_shares','SELECT,INSERT,UPDATE,REFERENCES') then
   raise exception 'GPS direct ACL must be repaired first';
  end if;
 end loop;
 -- The release audit is not a substitute for migration preflight. In
 -- replica mode the ordinary block and FK triggers need not fire.
 if pg_catalog.current_setting('session_replication_role') not in ('origin','local') then
  raise exception 'GPS precision migration requires origin/local trigger semantics';
 end if;
 -- Match the release audit's effective role boundary. NOINHERIT does
 -- not prevent SET ROLE into a role with direct coordinate access.
 if exists (
  select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles p
  cross join pg_catalog.pg_class c
  where a.rolname in ('anon','authenticated')
    and c.oid='public.live_location_shares'::pg_catalog.regclass
    and pg_catalog.pg_has_role(a.oid,p.oid,'MEMBER')
    and (p.rolsuper or p.rolbypassrls or p.rolcreaterole or p.oid=c.relowner
      or pg_catalog.has_parameter_privilege(p.oid,'session_replication_role','SET')
      or (p.oid<>a.oid and (
        pg_catalog.has_table_privilege(p.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        or pg_catalog.has_any_column_privilege(p.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
        or coalesce(pg_catalog.has_function_privilege(p.oid,pg_catalog.to_regprocedure('private.purge_expired_live_locations()'),'EXECUTE'),false)
      )))
 ) then
  raise exception 'GPS elevated app role membership must be removed first';
 end if;
 -- The RPCs read blocks and entitlements as the table owner. Correct
 -- GPS ACLs cannot compensate for a client that can erase another user's
 -- block, suppress the revocation trigger or mint its own Premium.
 -- Lock both authority tables above and require the same reviewed
 -- boundary as the release audit BEFORE changing consent or coordinates.
 if (select count(*) from pg_catalog.pg_class c
     where c.oid in ('public.user_blocks'::pg_catalog.regclass,
                     'public.premium_entitlements'::pg_catalog.regclass)
       and c.relkind='r' and c.relrowsecurity
       and c.relowner=(select relowner from pg_catalog.pg_class
         where oid='public.live_location_shares'::pg_catalog.regclass))<>2
   or exists (
    select 1 from pg_catalog.pg_roles app cross join pg_catalog.pg_roles reachable
    cross join pg_catalog.pg_class c
    where app.rolname in ('anon','authenticated')
      and pg_catalog.pg_has_role(app.oid,reachable.oid,'MEMBER')
      and c.oid in ('public.user_blocks'::pg_catalog.regclass,
                    'public.premium_entitlements'::pg_catalog.regclass)
      and (reachable.oid=c.relowner or reachable.rolsuper
        or reachable.rolbypassrls or reachable.rolcreaterole
        or pg_catalog.has_table_privilege(reachable.oid,c.oid,'UPDATE,TRUNCATE,TRIGGER')
        or pg_catalog.has_any_column_privilege(reachable.oid,c.oid,'UPDATE')
        or (c.oid='public.premium_entitlements'::pg_catalog.regclass and (
          pg_catalog.has_table_privilege(reachable.oid,c.oid,'INSERT,DELETE')
          or pg_catalog.has_any_column_privilege(reachable.oid,c.oid,'INSERT'))))
   )
   or (select count(*) from pg_catalog.pg_policies
       where schemaname='public' and tablename='user_blocks')<>3
   or (select count(distinct cmd) from pg_catalog.pg_policies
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
 then
  raise exception 'GPS reviewed block and entitlement authority required';
 end if;
 -- Reject additional authority hooks before modifying the GPS schema.
 -- A BEFORE INSERT hook or rewrite rule could discard the block before
 -- revocation. An entitlement hook could change the duration authority.
 -- The sole reviewed revocation binding is validated in detail below.
 if exists (
  select 1 from pg_catalog.pg_trigger t
  where not t.tgisinternal
    and t.tgrelid in ('public.user_blocks'::pg_catalog.regclass,
                      'public.premium_entitlements'::pg_catalog.regclass)
    and not (t.tgrelid='public.user_blocks'::pg_catalog.regclass
      and t.tgname='revoke_gps_on_block'
      and t.tgfoid=pg_catalog.to_regprocedure('private.revoke_gps_on_block()'))
 ) or exists (
  select 1 from pg_catalog.pg_rewrite r
  where r.ev_class in ('public.user_blocks'::pg_catalog.regclass,
                       'public.premium_entitlements'::pg_catalog.regclass)
 ) then
  raise exception 'GPS authority triggers and rewrite rules must be reviewed first';
 end if;
 -- Precision is RPC-only. Direct table ACL alone does not detect a
 -- definer-owned view or a logical replication publication exporting fixes.
 -- Refuse the migration instead of silently changing those dependencies.
 if exists (
  select 1 from pg_catalog.pg_depend d
  join pg_catalog.pg_rewrite r on r.oid=d.objid
  join pg_catalog.pg_class v on v.oid=r.ev_class
  where d.classid='pg_catalog.pg_rewrite'::pg_catalog.regclass
    and d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass
    and d.refobjid='public.live_location_shares'::pg_catalog.regclass
    and v.relkind in ('v','m')
 ) then
  raise exception 'GPS dependent views must be reviewed first';
 end if;
 if exists (
  select 1 from pg_catalog.pg_publication_tables
  where schemaname='public' and tablename='live_location_shares'
 ) then
  raise exception 'GPS publication must be removed first';
 end if;
 -- Unreviewed row or statement triggers can retain OLD exact fixes,
 -- overwrite NEW coordinates or suppress the consent downgrade. Rewrite
 -- rules can also replace a write or purge. Refuse even disabled objects
 -- rather than silently accepting a future enable. Internal FK triggers
 -- remain allowed (account deletion must still cascade).
 if exists (
  select 1 from pg_catalog.pg_trigger t
  where t.tgrelid='public.live_location_shares'::pg_catalog.regclass
    and not t.tgisinternal
 ) or exists (
  select 1 from pg_catalog.pg_rewrite r
  where r.ev_class='public.live_location_shares'::pg_catalog.regclass
 ) then
  raise exception 'GPS share triggers and rewrite rules must be reviewed first';
 end if;
 -- The release gate already checks both account cascades. Require the same
 -- contract before migrating: a disabled internal trigger or missing FK
 -- could retain location records after account deletion or allow orphan fixes.
 -- This is a catalog check; never modify managed auth.users here.
 if exists (
  select 1 from (values ('sender_id'),('recipient_id')) expected(column_name)
  where not exists (
   select 1 from pg_catalog.pg_constraint c
   join pg_catalog.pg_attribute a on a.attrelid=c.conrelid
     and a.attname=expected.column_name and not a.attisdropped
   join pg_catalog.pg_attribute u on u.attrelid=c.confrelid
     and u.attname='id' and not u.attisdropped
   where c.conrelid='public.live_location_shares'::pg_catalog.regclass
     and c.confrelid=pg_catalog.to_regclass('auth.users') and c.contype='f'
     and c.conkey=array[a.attnum] and c.confkey=array[u.attnum]
     and c.confdeltype='c' and c.convalidated and not c.condeferrable
     and not exists (
      select 1 from (values (c.confrelid,9),(c.confrelid,17),
                            (c.conrelid,5),(c.conrelid,17)) required_event(relid,trigger_type)
      where not exists (
       select 1 from pg_catalog.pg_trigger t
       where t.tgconstraint=c.oid and t.tgrelid=required_event.relid
         and t.tgisinternal and t.tgtype=required_event.trigger_type
         and t.tgenabled in ('O','A')
      )
     )
  )
 ) then
  raise exception 'GPS reviewed account foreign keys and cascade triggers required';
 end if;
 -- A same-named disabled, conditional, INSERT-only or misbound trigger
 -- cannot guarantee permanent revocation after block/unblock.
 if not exists(
  select 1 from pg_catalog.pg_trigger t
  where t.tgrelid='public.user_blocks'::pg_catalog.regclass
    and t.tgname='revoke_gps_on_block'
    and t.tgfoid=pg_catalog.to_regprocedure('private.revoke_gps_on_block()')
    and t.tgenabled in ('O','A') and t.tgtype=21
    and not t.tgisinternal and t.tgqual is null and t.tgnargs=0
    and t.tgconstraint=0
    and not exists(select 1 from pg_catalog.pg_trigger other
      where other.tgfoid=t.tgfoid and other.oid<>t.oid)
    and pg_catalog.cardinality(t.tgattr::smallint[])=2
    and (select count(*) from pg_catalog.pg_attribute a
         where a.attrelid=t.tgrelid and not a.attisdropped
           and a.attname in ('blocker_id','blocked_id')
           and a.attnum=any(t.tgattr::smallint[]))=2
 ) then
  raise exception 'GPS block revocation required';
 end if;
 -- The trigger's OID/shape alone cannot establish that its implementation
 -- revokes grants. Likewise v2 delegates reads to the reviewed base RPC,
 -- and a drifted start/recovery RPC could bypass the base privacy contract.
 -- Mirror the reviewed body fingerprints in db/live-location-release-check.sql.
 -- These are drift checks, not signatures against a hostile database owner.
 if exists (
  select 1
  from (values
   ('private.start_live_location(uuid,integer)','bb5ef48778bc7ff1498335b7e9099021','v'),
   ('private.my_active_live_locations()','a88aa90a0278a7468bc60553f0a3299f','s'),
   ('private.revoke_gps_on_block()','cda899517472e48d9766cccf2e651b40','v'),
   ('private.read_live_location(uuid)','e00187158687cd3bf65967c35debd6bc','s'),
   ('private.stop_live_location(uuid)','dfd4487023ab6e8e035ca734d436b3a3','v')
  ) as expected(signature,body_md5,volatility)
  left join pg_catalog.pg_proc p on p.oid=pg_catalog.to_regprocedure(expected.signature)
  where not coalesce(
   pg_catalog.md5(p.prosrc)=expected.body_md5
   and p.provolatile::text=expected.volatility
   and p.prosecdef and not p.proisstrict and p.proparallel='u'
   and p.proconfig=array['search_path=""']
   and p.proowner=(select relowner from pg_catalog.pg_class where oid='public.live_location_shares'::pg_catalog.regclass)
   and (expected.signature<>'private.revoke_gps_on_block()'
    or not exists (
     select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
     where a.rolname in ('anon','authenticated')
       and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
       and pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE')
    )),
   false)
 ) then
  raise exception 'GPS reviewed base RPCs required';
 end if;
 -- The public invoker wrappers also depend on executable private routines.
 -- Reject missing privileges (which would break start/read/stop/recovery)
 -- and unreviewed privilege/overload paths before altering the schema.
 -- The legacy private update itself is replaced and normalized below.
 if exists (
  select 1 from (values
   ('private.start_live_location(uuid,integer)','plpgsql',false,array['target','duration_minutes']),
   ('private.my_active_live_locations()','sql',true,array['share_id','recipient_id','expires_at','updated_at']),
   ('private.read_live_location(uuid)','sql',true,array['share','latitude','longitude','accuracy_m','updated_at','expires_at']),
   ('private.stop_live_location(uuid)','plpgsql',false,array['share'])
  ) expected(signature,language_name,returns_set,arg_names)
  left join pg_catalog.pg_proc p on p.oid=pg_catalog.to_regprocedure(expected.signature)
  where not coalesce(
   p.prokind='f' and p.proretset=expected.returns_set and p.proargnames=expected.arg_names
   and p.pronargdefaults=0
   and p.prolang=(select oid from pg_catalog.pg_language where lanname=expected.language_name)
   and pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE')
   and pg_catalog.has_schema_privilege('authenticated',p.pronamespace,'USAGE')
   and not exists (
    select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
    where a.rolname in ('anon','authenticated')
      and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
      and ((a.rolname='anon' and pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
       or pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE WITH GRANT OPTION'))
   ),false)
 ) or exists (
  select 1 from pg_catalog.pg_proc other
  join pg_catalog.pg_namespace n on n.oid=other.pronamespace
  cross join pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
  where n.nspname='private'
   and other.proname in ('start_live_location','my_active_live_locations','read_live_location','stop_live_location','update_live_location')
   and not exists (
    select 1 from (values
     ('private.start_live_location(uuid,integer)'),
     ('private.my_active_live_locations()'),
     ('private.read_live_location(uuid)'),
     ('private.stop_live_location(uuid)'),
     ('private.update_live_location(uuid,double precision,double precision,double precision)')
    ) reviewed(signature) where other.oid=pg_catalog.to_regprocedure(reviewed.signature)
   )
   and a.rolname in ('anon','authenticated')
   and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
   and pg_catalog.has_function_privilege(reachable.oid,other.oid,'EXECUTE')
 ) then
  raise exception 'GPS reviewed private RPC invocation contract required';
 end if;
 -- Legacy public wrappers are the HTTP boundary, including the stop
 -- acknowledgement and the old update route. A valid private implementation
 -- alone cannot protect callers from a drifted wrapper or callable overload.
 -- Validate the same reviewed wrapper bodies as the release check, before DDL.
 if exists (
  select 1
  from (values
   ('public.start_live_location(uuid,integer)','9c1f1953cc1f11b99787984560412c9b',false,array['target','duration_minutes']),
   ('public.my_active_live_locations()','127828d8b6f6576a17fef5df4d331885',true,array['share_id','recipient_id','expires_at','updated_at']),
   ('public.read_live_location(uuid)','85883e2201be7e5531bb8f688cfb952f',true,array['share','latitude','longitude','accuracy_m','updated_at','expires_at']),
   ('public.stop_live_location(uuid)','ba7a6e7549da971c49eb12b7b345457d',false,array['share']),
   ('public.update_live_location(uuid,double precision,double precision,double precision)','a4385ed1f0732d8bfe6e3eb722be27e5',false,array['share','lat','lon','accuracy'])
  ) expected(signature,body_md5,returns_set,arg_names)
  left join pg_catalog.pg_proc p on p.oid=pg_catalog.to_regprocedure(expected.signature)
  where not coalesce(
   pg_catalog.md5(p.prosrc)=expected.body_md5
   and p.prokind='f' and not p.prosecdef and p.provolatile='v'
   and not p.proisstrict and p.proparallel='u'
   and p.proretset=expected.returns_set and p.proargnames=expected.arg_names
   and p.prolang=(select oid from pg_catalog.pg_language where lanname='sql')
   and p.proconfig=array['search_path=""']
   and p.proowner=(select relowner from pg_catalog.pg_class where oid='public.live_location_shares'::pg_catalog.regclass)
   and p.pronargdefaults=case when p.proname='update_live_location' then 1 else 0 end
   and pg_catalog.pg_get_expr(p.proargdefaults,0) is not distinct from
     case when p.proname='update_live_location' then 'NULL::double precision' end
   and pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE')
   and pg_catalog.has_schema_privilege('authenticated',p.pronamespace,'USAGE')
   and not exists (
    select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
    where a.rolname in ('anon','authenticated')
      and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
      and (reachable.oid=p.proowner
       or (a.rolname='anon' and pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
       or pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE WITH GRANT OPTION'))
   )
   and not exists (
    select 1 from pg_catalog.pg_proc other
    cross join pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
    where other.pronamespace=p.pronamespace and other.proname=p.proname and other.oid<>p.oid
      and a.rolname in ('anon','authenticated')
      and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
      and pg_catalog.has_function_privilege(reachable.oid,other.oid,'EXECUTE')
   ),false)
 ) then
  raise exception 'GPS reviewed public RPC wrappers required';
 end if;
 -- A successful consent migration must not sit on a drifted cleanup RPC.
 -- Purge is deliberately invoker-only and callable only by maintenance.
 -- Match the reviewed release-check fingerprint and execution attributes.
 if not exists (
  select 1 from pg_catalog.pg_proc p
  where p.oid=pg_catalog.to_regprocedure('private.purge_expired_live_locations()')
    and pg_catalog.md5(p.prosrc)='1d79d7dff4b2d7cbe8f1ee1c2b0cd808'
    and not p.prosecdef and p.provolatile='v' and not p.proisstrict
    and p.proparallel='u' and not p.proretset
    and p.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql')
    and p.proconfig=array['search_path=""']
    and not exists (
     select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
     where a.rolname in ('anon','authenticated')
       and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
       and pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE')
    )
 ) then
  raise exception 'GPS reviewed maintenance purge required';
 end if;
 -- The quantizer is installed separately. A same-signature helper that
 -- returns raw input would defeat approximate mode at the storage boundary.
 if not exists (
  select 1 from pg_catalog.pg_proc p
  where p.oid=pg_catalog.to_regprocedure('private.approximate_location_1km(double precision,double precision)')
    and pg_catalog.md5(p.prosrc)='b69541ff66972efbc49aa12c021f2ddb'
    and p.proowner=(select relowner from pg_catalog.pg_class where oid='public.live_location_shares'::pg_catalog.regclass)
    and p.provolatile='i' and not p.prosecdef and not p.proisstrict
    and p.proparallel='u' and p.proretset
    and p.prolang=(select oid from pg_catalog.pg_language where lanname='plpgsql')
    and p.proconfig=array['search_path=""']
    and not exists (
     select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
     where a.rolname in ('anon','authenticated')
       and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
       and pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE')
    )
 ) then
  raise exception 'GPS reviewed quantizer required';
 end if;
 -- A first install must not reuse an old precision RPC or overload.
 -- CREATE OR REPLACE preserves the existing owner and privileges; an
 -- overload can also make PostgREST select an unexpected implementation.
 -- Fail closed on any matching name in either exposed/implementation schema.
 if exists (
  select 1 from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  where n.nspname in ('public','private')
    and p.proname in ('set_live_location_precision','update_live_location_v2','read_live_location_v2','write_live_location_fix')
 ) then
  raise exception 'GPS precision RPC namespace must be clean before first install';
 end if;
end $preflight$;
-- Do not apply over an earlier staging draft: reset/review that isolated
-- schema first. The initial production migration must not silently reuse
-- an unknown consent column or old RPC.
alter table public.live_location_shares
  add column precision_mode text not null default 'approximate',
  add column precision_revision bigint not null default 0,
  add constraint live_location_precision_mode_check check (precision_mode in ('approximate','precise')),
  add constraint live_location_precision_revision_check check (precision_revision>=0),
  -- Even an internal write cannot assign precise mode to a brand-new grant.
  add constraint live_location_precision_consent_check check (precision_mode <> 'precise' or precision_revision > 0);

-- Avoid exposing pre-existing precise coordinates or residual fix timestamps
-- under the new default, including stopped grants with cleared coordinates.
update public.live_location_shares
set latitude=null, longitude=null, accuracy_m=null, updated_at=null
where precision_mode='approximate' and (latitude is not null or longitude is not null or accuracy_m is not null or updated_at is not null);

-- A newly created grant or a cleared consent epoch must not expose the
-- timestamp of an earlier fix through either read RPC. The legacy stop and
-- block paths may retain timestamps on stopped rows, which are unreadable
-- and purged. Preserve that compatibility until those paths are migrated.
alter table public.live_location_shares
  add constraint live_location_precision_empty_fix_time_check
  check (stopped_at is not null or latitude is not null or updated_at is null);

create function private.set_live_location_precision(share uuid, precise boolean, expected_revision bigint)
returns boolean language plpgsql security definer set search_path=''
as $$
begin
  if auth.uid() is null or share is null or precise is null or expected_revision is null or expected_revision<0 then return false; end if;
  -- Match the start/block/read isolation contract. Do not change consent
  -- against a transaction-wide snapshot that may predate revocation.
  if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted') then return false; end if;
  -- Take the row lock before the consent decision. A lock-only competing
  -- transaction need not change the row version, so an UPDATE's original
  -- expiry predicate alone is not sufficient after waiting on that lock.
  perform 1 from public.live_location_shares s
  where s.id=share and s.sender_id=auth.uid() and s.precision_revision=expected_revision
    and s.stopped_at is null and s.expires_at>clock_timestamp()
    and not exists(
      select 1 from public.user_blocks b
      where (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id)
         or (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id)
    )
  for update;
  if not found then return false; end if;
  -- The UPDATE repeats authorization, revision and wall-clock expiry after
  -- the lock is held, without changing the consent compare-and-swap contract.
  -- Compare-and-swap on every accepted consent action, even a no-op
  -- downgrade. A delayed or retried enable must not undo newer consent.
  update public.live_location_shares s
  set precision_revision=s.precision_revision+1,
      precision_mode=case when precise then 'precise' else 'approximate' end,
      latitude=case when s.precision_mode=(case when precise then 'precise' else 'approximate' end) then s.latitude end,
      longitude=case when s.precision_mode=(case when precise then 'precise' else 'approximate' end) then s.longitude end,
      accuracy_m=case when s.precision_mode=(case when precise then 'precise' else 'approximate' end) then s.accuracy_m end,
      updated_at=case when s.precision_mode=(case when precise then 'precise' else 'approximate' end) then s.updated_at end
  where s.id=share and s.sender_id=auth.uid() and s.precision_revision=expected_revision
    and s.stopped_at is null and s.expires_at>clock_timestamp()
    and not exists(
      select 1 from public.user_blocks b
      where (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id)
         or (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id)
    );
  return found;
end $$;

-- Internal writer: only owner-context wrappers may use the legacy NULL sentinel.
create function private.write_live_location_fix(
  share uuid, lat double precision, lon double precision,
  accuracy double precision, expected_revision bigint
) returns boolean language plpgsql security invoker set search_path=''
as $$
declare s public.live_location_shares%rowtype;
 a record;
begin
  if auth.uid() is null or lat is null or lon is null
     or lat not between -90 and 90 or lon not between -180 and 180
     or (accuracy is not null and (accuracy not between 0 and 100000))
  then raise exception 'Invalid location'; end if;
  -- The legacy wrapper uses this same guard. Refuse writes under a
  -- transaction-wide snapshot rather than relying on serialization errors.
  if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted') then return false; end if;
  select * into s from public.live_location_shares x
  where x.id=share and x.sender_id=auth.uid()
    and x.stopped_at is null and x.expires_at>clock_timestamp()
    and not exists(select 1 from public.user_blocks b
      where (b.blocker_id=x.sender_id and b.blocked_id=x.recipient_id)
         or (b.blocker_id=x.recipient_id and b.blocked_id=x.sender_id))
  for update;
  if not found then return false; end if;
  -- Legacy callers may send approximate fixes only. A precise sample must
  -- be tied to the exact consent epoch; old in-flight samples cannot leak.
  if expected_revision is null then
    if s.precision_mode<>'approximate' then return false; end if;
  elsif s.precision_revision<>expected_revision then return false;
  end if;
  if s.precision_mode='precise' then
    update public.live_location_shares
      set latitude=lat,longitude=lon,accuracy_m=accuracy,updated_at=clock_timestamp()
      where id=share and stopped_at is null and expires_at>clock_timestamp();
  else
    select * into a from private.approximate_location_1km(lat,lon);
    update public.live_location_shares
      set latitude=a.latitude,longitude=a.longitude,
          accuracy_m=1000,updated_at=clock_timestamp()
      where id=share and stopped_at is null and expires_at>clock_timestamp();
  end if;
  return found;
end $$;

revoke all on function private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint) from public,anon,authenticated;
-- V2 always requires an explicit revision, including approximate mode.
-- NULL is not a versioned write and must not silently select legacy behavior.
create function private.update_live_location_v2(share uuid,lat double precision,lon double precision,accuracy double precision,expected_revision bigint)
returns boolean language sql security definer set search_path='' as $versioned_fix$
 select case when expected_revision is null then false
        else private.write_live_location_fix(share,lat,lon,accuracy,expected_revision) end
$versioned_fix$;
-- Keep the existing RPC shape and privileges for approximate-only clients.
create or replace function private.update_live_location(share uuid,lat double precision,lon double precision,accuracy double precision default null)
returns boolean language sql security definer set search_path='' as $$
 select private.write_live_location_fix(share,lat,lon,accuracy,null)
$$;
-- CREATE OR REPLACE preserves prior grants; a first install may also
-- inherit default PUBLIC EXECUTE. Normalize the implementation ACL.
revoke all on function private.update_live_location(uuid,double precision,double precision,double precision) from public,anon,authenticated;
grant execute on function private.update_live_location(uuid,double precision,double precision,double precision) to authenticated;
create function public.update_live_location_v2(share uuid,lat double precision,lon double precision,accuracy double precision,expected_revision bigint)
returns boolean language sql set search_path='' as $$
 select private.update_live_location_v2(share,lat,lon,accuracy,expected_revision)
$$;
revoke all on function private.update_live_location_v2(uuid,double precision,double precision,double precision,bigint),
 public.update_live_location_v2(uuid,double precision,double precision,double precision,bigint) from public,anon,authenticated;
grant execute on function private.update_live_location_v2(uuid,double precision,double precision,double precision,bigint),
 public.update_live_location_v2(uuid,double precision,double precision,double precision,bigint) to authenticated;
-- New authenticated RPC; private function retains the authorization check.
create function public.set_live_location_precision(share uuid, precise boolean, expected_revision bigint)
returns boolean language sql set search_path=''
as $$select private.set_live_location_precision(share,precise,expected_revision)$$;
revoke all on function public.set_live_location_precision(uuid,boolean,bigint) from public,anon,authenticated;
grant execute on function public.set_live_location_precision(uuid,boolean,bigint) to authenticated;
revoke all on function private.set_live_location_precision(uuid,boolean,bigint) from public,anon,authenticated;
grant execute on function private.set_live_location_precision(uuid,boolean,bigint) to authenticated;
-- Return the stored mode and the existing authorized coordinate read from
-- one snapshot, without breaking the old read RPC contract.
create function private.read_live_location_v2(share uuid)
returns table(latitude double precision,longitude double precision,accuracy_m double precision,updated_at timestamptz,expires_at timestamptz,precision_mode text,precision_revision bigint)
language sql stable security definer set search_path='' as $$
 select r.latitude,r.longitude,r.accuracy_m,r.updated_at,r.expires_at,s.precision_mode,s.precision_revision
 from public.live_location_shares s cross join lateral private.read_live_location(s.id) r where s.id=share
$$;
create function public.read_live_location_v2(share uuid)
returns table(latitude double precision,longitude double precision,accuracy_m double precision,updated_at timestamptz,expires_at timestamptz,precision_mode text,precision_revision bigint)
language sql stable set search_path='' as $$select * from private.read_live_location_v2(share)$$;
revoke all on function private.read_live_location_v2(uuid),public.read_live_location_v2(uuid) from public,anon,authenticated;
grant execute on function private.read_live_location_v2(uuid),public.read_live_location_v2(uuid) to authenticated;
-- Check effective privileges, not just direct grants. Inherited/default
-- grants must not expose these new consent and coordinate RPCs to anon
-- or allow an app role to delegate their EXECUTE permission.
do $precision_acl$
begin
 -- The internal legacy sentinel is not an app-callable RPC, including
 -- NOINHERIT memberships and unexpected default EXECUTE grants.
 if not exists (
  select 1 from pg_catalog.pg_proc p
  where p.oid=pg_catalog.to_regprocedure('private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint)')
   and p.proowner=(select relowner from pg_catalog.pg_class where oid='public.live_location_shares'::pg_catalog.regclass)
   and not p.prosecdef
   and not exists (
    select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
    where a.rolname in ('anon','authenticated')
      and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
      and pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE')
   )
 ) then
  raise exception 'GPS precision internal writer ACL mismatch';
 end if;
 if exists (
  select 1 from (values
   ('private.update_live_location(uuid,double precision,double precision,double precision)'),
   ('private.set_live_location_precision(uuid,boolean,bigint)'),
   ('public.set_live_location_precision(uuid,boolean,bigint)'),
   ('private.update_live_location_v2(uuid,double precision,double precision,double precision,bigint)'),
   ('public.update_live_location_v2(uuid,double precision,double precision,double precision,bigint)'),
   ('private.read_live_location_v2(uuid)'),
   ('public.read_live_location_v2(uuid)')
  ) expected(signature)
  left join pg_catalog.pg_proc p on p.oid=pg_catalog.to_regprocedure(expected.signature)
  where not coalesce(
   p.proowner=(select relowner from pg_catalog.pg_class where oid='public.live_location_shares'::pg_catalog.regclass)
   and not pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE')
   and pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE')
   and not exists (
    select 1 from pg_catalog.pg_roles a cross join pg_catalog.pg_roles reachable
    where a.rolname in ('anon','authenticated')
      and pg_catalog.pg_has_role(a.oid,reachable.oid,'MEMBER')
      and ((a.rolname='anon' and pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
        or pg_catalog.has_function_privilege(reachable.oid,p.oid,'EXECUTE WITH GRANT OPTION'))
   ),false)
 ) then
  raise exception 'GPS precision RPC owner or effective ACL mismatch';
 end if;
end $precision_acl$;
commit;

-- Release gate: add explicit opt-in UX; test permissions, mode races, purge and
-- DB read behavior. This script must NOT be merged/deployed on its own.
