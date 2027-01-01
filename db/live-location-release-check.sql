-- GPS release preflight/post-deploy check (read-only; run as project DB administrator).
-- All rows must pass before publishing the frontend. A failed block_trigger
-- before migration is expected and is a release blocker, not a reason to bypass it.
-- This does not replace dedicated Supabase Free/Premium and physical-device tests.
-- Default BASE gate; integrated candidate requires the explicit phase:
-- BEGIN READ ONLY; SET LOCAL zazimo.gps_release_phase = 'precision';
-- <this query>; ROLLBACK;
-- Require every row to pass. Base-only success is not precision approval.
with release_phase as (
 select coalesce(nullif(current_setting('zazimo.gps_release_phase',true),''),'base') as name
), expected_rpc(signature,security_definer) as (
 select * from (
 values
 ('public.start_live_location(uuid,integer)',false),
 ('public.my_active_live_locations()',false),
 ('public.update_live_location(uuid,double precision,double precision,double precision)',false),
 ('public.read_live_location(uuid)',false),
 ('public.stop_live_location(uuid)',false),
 ('private.start_live_location(uuid,integer)',true),
 ('private.my_active_live_locations()',true),
 ('private.update_live_location(uuid,double precision,double precision,double precision)',true),
 ('private.read_live_location(uuid)',true),
 ('private.stop_live_location(uuid)',true)
 ) base_rpc(signature,security_definer)
 union all select * from (values
 ('private.set_live_location_precision(uuid,boolean,bigint)',true),
 ('public.set_live_location_precision(uuid,boolean,bigint)',false),
 ('private.update_live_location_v2(uuid,double precision,double precision,double precision,bigint)',true),
 ('public.update_live_location_v2(uuid,double precision,double precision,double precision,bigint)',false),
 ('private.read_live_location_v2(uuid)',true),
 ('public.read_live_location_v2(uuid)',false)
 ) precision_rpc(signature,security_definer)
 where (select name from release_phase)='precision'
), rpc as (
 select e.signature, coalesce(
  p.prosecdef=e.security_definer
  -- Same body with altered planner attributes can still change semantics:
  -- IMMUTABLE may cache location reads; STRICT skips nullable accuracy updates.
  and p.provolatile=case when e.signature in ('private.my_active_live_locations()','private.read_live_location(uuid)','private.read_live_location_v2(uuid)','public.read_live_location_v2(uuid)') then 's'::"char" else 'v'::"char" end
  and p.prolang=(select oid from pg_language where lanname=case
   when not e.security_definer or e.signature in ('private.my_active_live_locations()','private.read_live_location(uuid)','private.read_live_location_v2(uuid)')
    or e.signature='private.update_live_location_v2(uuid,double precision,double precision,double precision,bigint)'
    or (e.signature='private.update_live_location(uuid,double precision,double precision,double precision)' and (select name from release_phase)='precision') then 'sql' else 'plpgsql' end)
  and not p.proisstrict and p.proparallel='u'
  -- PostgREST resolves named inputs and serializes named outputs. Matching
  -- the signature and source alone does not establish that HTTP contract.
  and p.prokind='f'
  and p.proargnames=case p.proname
   when 'start_live_location' then array['target','duration_minutes']
   when 'update_live_location' then array['share','lat','lon','accuracy']
   when 'stop_live_location' then array['share']
   when 'set_live_location_precision' then array['share','precise','expected_revision']
   when 'update_live_location_v2' then array['share','lat','lon','accuracy','expected_revision']
   when 'read_live_location_v2' then array['share','latitude','longitude','accuracy_m','updated_at','expires_at','precision_mode','precision_revision']
   when 'read_live_location' then array['share','latitude','longitude','accuracy_m','updated_at','expires_at']
   when 'my_active_live_locations' then array['share_id','recipient_id','expires_at','updated_at'] end
  and coalesce(p.proargmodes::text,'')=case p.proname
   when 'read_live_location' then '{i,t,t,t,t,t}'
   when 'read_live_location_v2' then '{i,t,t,t,t,t,t,t}'
   when 'my_active_live_locations' then '{t,t,t,t}' else '' end
  and pg_get_function_result(p.oid)=case p.proname
   when 'start_live_location' then 'uuid'
   when 'read_live_location' then 'TABLE(latitude double precision, longitude double precision, accuracy_m double precision, updated_at timestamp with time zone, expires_at timestamp with time zone)'
   when 'read_live_location_v2' then 'TABLE(latitude double precision, longitude double precision, accuracy_m double precision, updated_at timestamp with time zone, expires_at timestamp with time zone, precision_mode text, precision_revision bigint)'
   when 'my_active_live_locations' then 'TABLE(share_id uuid, recipient_id uuid, expires_at timestamp with time zone, updated_at timestamp with time zone)'
   else 'boolean' end
  and p.pronargdefaults=case when p.proname='update_live_location' then 1 else 0 end
  and pg_get_expr(p.proargdefaults,0) is not distinct from
   case when p.proname='update_live_location' then 'NULL::double precision' end
  -- Reject app-callable, unreviewed overloads with the same RPC name.
  and not exists(select 1 from pg_proc other
   where other.pronamespace=p.pronamespace and other.proname=p.proname and other.oid<>p.oid
    and exists(select 1 from pg_roles app cross join pg_roles reachable
      where app.rolname in ('anon','authenticated')
       and pg_has_role(app.oid,reachable.oid,'MEMBER')
       and has_function_privilege(reachable.oid,other.oid,'EXECUTE')))
  and p.proretset=(e.signature in ('private.my_active_live_locations()','private.read_live_location(uuid)','public.my_active_live_locations()','public.read_live_location(uuid)','private.read_live_location_v2(uuid)','public.read_live_location_v2(uuid)'))
  and p.proowner=(select relowner from pg_class where oid=to_regclass('public.live_location_shares'))
  and has_schema_privilege('authenticated',p.pronamespace,'USAGE')
  and p.proconfig=array['search_path=""']
  and has_function_privilege('authenticated',p.oid,'EXECUTE')
  -- Check SET ROLE paths and delegation, not only inherited ACLs.
  and not exists(select 1 from pg_roles app cross join pg_roles reachable
    where app.rolname in ('anon','authenticated')
     and pg_has_role(app.oid,reachable.oid,'MEMBER')
     and ((app.rolname='anon' and has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
       or has_function_privilege(reachable.oid,p.oid,'EXECUTE WITH GRANT OPTION'))),false) as ok
 from expected_rpc e left join pg_proc p on p.oid=to_regprocedure(e.signature)
), reviewed_rpc(signature,body_md5) as (
 -- Exact reviewed migration and deployed fixture bodies: drift check, not a cryptographic signature.
 -- Update with the reviewed migration and rerun disposable PostgreSQL CI.
 select signature,case when signature='private.update_live_location(uuid,double precision,double precision,double precision)'
  and (select name from release_phase)='precision' then '608ab7f5ce24b89899d8937ba50092a4' else body_md5 end
 from (values
 ('private.start_live_location(uuid,integer)','bb5ef48778bc7ff1498335b7e9099021'),
 ('private.my_active_live_locations()','a88aa90a0278a7468bc60553f0a3299f'),
 ('private.revoke_gps_on_block()','cda899517472e48d9766cccf2e651b40'),
 ('private.purge_expired_live_locations()','1d79d7dff4b2d7cbe8f1ee1c2b0cd808'),
 ('private.read_live_location(uuid)','e00187158687cd3bf65967c35debd6bc'),
 ('private.stop_live_location(uuid)','dfd4487023ab6e8e035ca734d436b3a3'),
 ('private.update_live_location(uuid,double precision,double precision,double precision)','0b56ed96ee6fa78de28cc04bb50b646c'),
 ('public.my_active_live_locations()','127828d8b6f6576a17fef5df4d331885'),
 ('public.read_live_location(uuid)','85883e2201be7e5531bb8f688cfb952f'),
 ('public.start_live_location(uuid,integer)','9c1f1953cc1f11b99787984560412c9b'),
 ('public.stop_live_location(uuid)','ba7a6e7549da971c49eb12b7b345457d'),
 ('public.update_live_location(uuid,double precision,double precision,double precision)','a4385ed1f0732d8bfe6e3eb722be27e5')
 ) base_body(signature,body_md5)
 union all select * from (values
 ('private.set_live_location_precision(uuid,boolean,bigint)','5bd6e82f7aeb46697df68b6b5c46edd5'),
 ('public.set_live_location_precision(uuid,boolean,bigint)','a8ce09076dbb2a7572c57c4ef525fb3d'),
 ('private.update_live_location_v2(uuid,double precision,double precision,double precision,bigint)','b8e0c5777b9551f5700ac838757cbb04'),
 ('private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint)','b56b3faedb8ddd8d043e98bc73fa09a3'),
 ('public.update_live_location_v2(uuid,double precision,double precision,double precision,bigint)','5ce8e168ebdda3061f2340880e361b65'),
 ('private.read_live_location_v2(uuid)','2eb2da700a6685ad30d42e7de81c6ccf'),
 ('public.read_live_location_v2(uuid)','565e0983cdb4a16dadb6f04c93d618a8'),
 ('private.approximate_location_1km(double precision,double precision)','b69541ff66972efbc49aa12c021f2ddb')
 ) precision_body(signature,body_md5)
 where (select name from release_phase)='precision'
), revision as (
 select e.signature,coalesce(md5(p.prosrc)=e.body_md5,false) as ok
 from reviewed_rpc e left join pg_proc p on p.oid=to_regprocedure(e.signature)
), expected_columns(name,type_name,required,default_expr) as (
 values
 ('id','uuid',true,'gen_random_uuid()'),
 ('sender_id','uuid',true,null),
 ('recipient_id','uuid',true,null),
 ('latitude','double precision',false,null),
 ('longitude','double precision',false,null),
 ('accuracy_m','double precision',false,null),
 ('started_at','timestamp with time zone',true,'now()'),
 ('expires_at','timestamp with time zone',true,null),
 ('updated_at','timestamp with time zone',false,null),
 ('stopped_at','timestamp with time zone',false,null)
), column_contract as (
 select e.name,coalesce(
   format_type(a.atttypid,a.atttypmod)=e.type_name
   and a.attnotnull=e.required
   and a.attgenerated='' and a.attidentity=''
   and pg_get_expr(d.adbin,d.adrelid) is not distinct from e.default_expr,false) as ok
 from expected_columns e
 left join pg_attribute a on a.attrelid=to_regclass('public.live_location_shares')
  and a.attname=e.name and a.attnum>0 and not a.attisdropped
 left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
), gps_job as (
 select jobid,active,schedule,command,database,username from cron.job
 where jobname='zazimo-purge-live-location'
), latest_runs as (
 select d.status,d.start_time,d.end_time,
  coalesce(d.database=j.database and d.username=j.username and trim(d.command)=trim(j.command),false) as identity_matches
 from cron.job_run_details d join gps_job j on j.jobid=d.jobid
 order by d.start_time desc limit 8
), run_gaps as (
 select status,start_time,end_time,identity_matches,
  case when isfinite(start_time) and isfinite(lag(start_time) over(order by start_time))
   then start_time-lag(start_time) over(order by start_time) end as gap,
  lag(end_time) over(order by start_time) as previous_end
 from latest_runs
), checks as (
 select 'table_rls' as check_name,
  coalesce((select relrowsecurity from pg_class where oid=to_regclass('public.live_location_shares')),false) as passed,
  'RLS enabled' as detail
 union all select 'table_contract',coalesce(bool_and(ok),false)
 -- An unreviewed column could retain a coordinate or consent history outside
 -- the reviewed RPC, downgrade and purge contract. Reject schema drift.
 and not exists(select 1 from pg_attribute a
  where a.attrelid=to_regclass('public.live_location_shares') and a.attnum>0 and not a.attisdropped
   and a.attname not in (select name from expected_columns)
   and not ((select name from release_phase)='precision' and a.attname in ('precision_mode','precision_revision')))
 and exists(
  select 1 from pg_constraint c join pg_index i on i.indexrelid=c.conindid
  join pg_attribute a on a.attrelid=c.conrelid and a.attname='id' and not a.attisdropped
  where c.conrelid=to_regclass('public.live_location_shares') and c.contype='p'
   and c.conkey=array[a.attnum] and c.convalidated and not c.condeferrable
   and i.indisvalid and i.indisready and i.indisunique
 ) and not exists(
  -- Account removal must delete both outgoing and incoming location records.
  -- Validate the actual referenced auth identity, cascade action and enabled
  -- internal DELETE trigger, not just the presence of a named FK.
  select 1 from (values ('sender_id'),('recipient_id')) expected(column_name)
  where not exists(
   select 1 from pg_constraint c
   join pg_attribute a on a.attrelid=c.conrelid and a.attname=expected.column_name and not a.attisdropped
   join pg_attribute u on u.attrelid=c.confrelid and u.attname='id' and not u.attisdropped
   where c.conrelid=to_regclass('public.live_location_shares')
    and c.confrelid=to_regclass('auth.users') and c.contype='f'
    and c.conkey=array[a.attnum] and c.confkey=array[u.attnum]
    and c.confdeltype='c' and c.convalidated and not c.condeferrable
    and exists(select 1 from pg_trigger t where t.tgconstraint=c.oid
     and t.tgrelid=c.confrelid and t.tgisinternal and t.tgtype=9 and t.tgenabled in ('O','A'))
    -- A validated constraint can still be bypassed if its internal INSERT
    -- or UPDATE triggers are disabled. Require every FK enforcement event.
    and not exists(
     select 1 from (values (c.conrelid,5),(c.conrelid,17),(c.confrelid,17)) required_event(relid,trigger_type)
     where not exists(select 1 from pg_trigger t where t.tgconstraint=c.oid
      and t.tgrelid=required_event.relid and t.tgisinternal
      and t.tgtype=required_event.trigger_type and t.tgenabled in ('O','A'))
    )
  )
 ) and ((select name from release_phase)='precision' or (
  -- Base releases also need unmodified writes and purge. Precision has
  -- its own explicit write-path check, retained for release-output compatibility.
  not exists(select 1 from pg_trigger where tgrelid=to_regclass('public.live_location_shares') and not tgisinternal)
  and not exists(select 1 from pg_rewrite where ev_class=to_regclass('public.live_location_shares'))
  )), 'Exact reviewed GPS column set, defaults, immediate primary ID, validated account foreign keys with enabled insert/update/delete enforcement and base write paths free of custom triggers/rules; mismatched columns: '||
 coalesce(string_agg(name,', ' order by name) filter(where not ok),'none') from column_contract
 union all select 'table_acl',
  not has_table_privilege('anon','public.live_location_shares','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_table_privilege('authenticated','public.live_location_shares','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_any_column_privilege('anon','public.live_location_shares','SELECT,INSERT,UPDATE,REFERENCES')
  and not has_any_column_privilege('authenticated','public.live_location_shares','SELECT,INSERT,UPDATE,REFERENCES'),
  'No direct app role access'
 -- An app role must not acquire maintenance/owner privileges even through
 -- membership without INHERIT. The conservative MEMBER test also catches
 -- memberships whose SET option is currently disabled (catalog drift).
 union all select 'app_role_boundary',
 pg_catalog.current_setting('session_replication_role') in ('origin','local')
 and not exists(
  select 1 from pg_roles a cross join pg_roles p cross join pg_class c
  where a.rolname in ('anon','authenticated')
   and c.oid=to_regclass('public.live_location_shares')
   and (p.rolsuper or p.rolbypassrls or p.rolcreaterole or p.oid=c.relowner
    -- Replica mode suppresses ordinary block revocation and FK triggers.
    -- Refuse SET delegation even through a noninherited app membership.
    or pg_catalog.has_parameter_privilege(p.oid,'session_replication_role','SET')
    -- Even NOINHERIT memberships can expose a table or maintenance function
    -- through SET ROLE. Direct app ACLs are checked separately.
    or (p.oid<>a.oid and (
     has_table_privilege(p.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege(p.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
     or coalesce(has_function_privilege(p.oid,to_regprocedure('private.purge_expired_live_locations()'),'EXECUTE'),false)
    )))
   and pg_has_role(a.oid,p.oid,'MEMBER')
 ),'Origin/local trigger semantics; no app-reachable replication SET, elevated roles or direct GPS table/column or maintenance privileges'
 -- The reviewed RPCs consult blocks and Premium entitlement directly.
 -- A writable authority can defeat otherwise correct GPS RPC checks.
 union all select 'gps_authority_boundary',
 (select count(*)=2 from pg_class c
  where c.oid in (to_regclass('public.user_blocks'),to_regclass('public.premium_entitlements'))
   and c.relkind='r' and c.relrowsecurity
   and c.relowner=(select relowner from pg_class where oid=to_regclass('public.live_location_shares')))
 and not exists(
  select 1 from pg_roles app cross join pg_roles reachable cross join pg_class c
  where app.rolname in ('anon','authenticated')
   and pg_has_role(app.oid,reachable.oid,'MEMBER')
   and c.oid in (to_regclass('public.user_blocks'),to_regclass('public.premium_entitlements'))
   and (reachable.oid=c.relowner or reachable.rolsuper or reachable.rolbypassrls or reachable.rolcreaterole
    or has_table_privilege(reachable.oid,c.oid,'UPDATE,TRUNCATE,TRIGGER')
    or has_any_column_privilege(reachable.oid,c.oid,'UPDATE')
    or (c.oid=to_regclass('public.premium_entitlements') and (
     has_table_privilege(reachable.oid,c.oid,'INSERT,DELETE')
     or has_any_column_privilege(reachable.oid,c.oid,'INSERT'))))
 )
 -- Unknown write hooks can silently discard a block or change its identity
 -- before the reviewed revocation trigger runs. A rule can bypass triggers
 -- altogether. Entitlement writes also need reviewed server-side semantics.
 -- Permit only the expected GPS block trigger here; its full definition
 -- and executable role boundary are checked separately by block_trigger.
 and not exists(select 1 from pg_trigger t
  where not t.tgisinternal
   and t.tgrelid in (to_regclass('public.user_blocks'),to_regclass('public.premium_entitlements'))
   and not (t.tgrelid=to_regclass('public.user_blocks')
    and t.tgname='revoke_gps_on_block'
    and t.tgfoid=to_regprocedure('private.revoke_gps_on_block()')))
 and not exists(select 1 from pg_rewrite r
  where r.ev_class in (to_regclass('public.user_blocks'),to_regclass('public.premium_entitlements')))
 -- Even ordinary DELETE on blocks is only safe with the reviewed
 -- owner-scoped RLS. Check the full policy set, including ALL policies.
 and (select count(*) from pg_policies where schemaname='public' and tablename='user_blocks')=3
 and (select count(distinct cmd) from pg_policies
  where schemaname='public' and tablename='user_blocks'
   and permissive='PERMISSIVE' and roles=array['authenticated']::name[]
   and (
    (cmd in ('SELECT','DELETE') and with_check is null
      and regexp_replace(qual,'[[:space:]]','','g')='(blocker_id=(SELECTauth.uid()ASuid))')
    or (cmd='INSERT' and qual is null
      and regexp_replace(with_check,'[[:space:]]','','g')='(blocker_id=(SELECTauth.uid()ASuid))')
   ))=3,
 'Reviewed block owner policies and write paths; no app-reachable block UPDATE/TRUNCATE/TRIGGER or Premium entitlement writes'
 -- Direct table ACL alone does not detect owner-executed views or WAL exports.
 union all select 'no_gps_views',not exists(
  select 1 from pg_depend d join pg_rewrite r on r.oid=d.objid
  join pg_class v on v.oid=r.ev_class
  where d.classid='pg_rewrite'::regclass and d.refclassid='pg_class'::regclass
   and d.refobjid=to_regclass('public.live_location_shares') and v.relkind in ('v','m')
 ),'No dependent views or materialized views; GPS is RPC-only'
 union all select 'no_gps_publication',not exists(
  select 1 from pg_publication_tables
  where schemaname='public' and tablename='live_location_shares'
 ),'GPS table excluded from logical replication publications, including all-table publications'
 union all select 'gps_rpc_acl',coalesce(bool_and(ok),false),
  coalesce(string_agg(signature,', ' order by signature) filter (where not ok),'All expected RPCs present with reviewed HTTP contract, planner attributes, role ACL (including SET ROLE and delegation), schema USAGE, reviewed owner and exact search_path')
  from rpc
 union all select 'reviewed_rpc_revision',coalesce(bool_and(ok),false),
  coalesce(string_agg(signature,', ' order by signature) filter (where not ok),'All reviewed GPS RPC bodies for selected phase installed')
  from revision
 union all select 'purge_rpc_acl', coalesce((
  select not p.prosecdef and p.proconfig=array['search_path=""']
   and p.provolatile='v' and not p.proisstrict and p.proparallel='u' and not p.proretset
   and p.prolang=(select oid from pg_language where lanname='plpgsql')
   and not has_function_privilege('authenticated',p.oid,'EXECUTE')
   and not has_function_privilege('anon',p.oid,'EXECUTE')
  from pg_proc p where p.oid=to_regprocedure('private.purge_expired_live_locations()')
 ),false),'Invoker-only purge restricted to privileged maintenance'
 union all select 'block_trigger',exists(
  select 1 from pg_trigger t join pg_proc p on p.oid=t.tgfoid
  where t.tgrelid=to_regclass('public.user_blocks')
   and t.tgname='revoke_gps_on_block' and not t.tgisinternal
   and t.tgenabled in ('O','A')
   -- tgtype: ROW (1) + INSERT (4) + UPDATE (16), AFTER (no BEFORE/INSTEAD).
   and t.tgtype=21 and t.tgqual is null and t.tgnargs=0
   and (select array_agg(a.attname::text order by a.attname)
        from pg_attribute a where a.attrelid=t.tgrelid and a.attnum=any(t.tgattr))
       =array['blocked_id','blocker_id']::text[]
   and p.oid=to_regprocedure('private.revoke_gps_on_block()')
   and p.prosecdef and p.proowner=(select relowner from pg_class where oid=to_regclass('public.live_location_shares'))
   and p.proconfig=array['search_path=""']
   and p.provolatile='v' and not p.proisstrict and p.proparallel='u' and not p.proretset
   and p.prolang=(select oid from pg_language where lanname='plpgsql')
   -- A NOINHERIT membership can still permit attaching the privileged
   -- trigger function to an application-controlled table via SET ROLE.
   and not exists(select 1 from pg_roles app cross join pg_roles reachable
    where app.rolname in ('anon','authenticated')
     and pg_has_role(app.oid,reachable.oid,'MEMBER')
     and has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
   -- Existing trigger bindings survive later EXECUTE revocation. Reject
   -- every extra binding, including disabled ones, rather than trust ACLs alone.
   and not exists(select 1 from pg_trigger other where other.tgfoid=p.oid and other.oid<>t.oid)
 ),'Enabled permanent block revocation trigger, sole binding and no application EXECUTE role path'
 union all select 'cron_configuration',count(*)=1 and coalesce(bool_and(
  active and schedule='*/5 * * * *' and trim(command)='select private.purge_expired_live_locations();'
  and database=current_database()
  -- Purge is invoker-only: successful SQL can otherwise delete zero rows under RLS.
  and exists(select 1 from pg_roles r cross join pg_class c
   where r.rolname=gps_job.username and r.rolcanlogin and c.oid=to_regclass('public.live_location_shares')
   and has_schema_privilege(r.oid,'private','USAGE')
   and has_function_privilege(r.oid,to_regprocedure('private.purge_expired_live_locations()'),'EXECUTE')
   and has_table_privilege(r.oid,c.oid,'SELECT') and has_table_privilege(r.oid,c.oid,'DELETE')
   and (r.rolsuper or r.rolbypassrls or (not c.relforcerowsecurity and pg_has_role(r.oid,c.relowner,'USAGE')))
  )),false),
  'Exactly one expected five-minute purge job in this database with a login-enabled, RLS-capable maintenance role' from gps_job
 union all select 'cron_recent_runs',count(*)=8 and count(start_time)=8 and coalesce(bool_and(coalesce(status='succeeded' and identity_matches and isfinite(start_time) and isfinite(end_time) and end_time>=start_time and end_time<=now()+interval '1 minute',false)),false)
  and coalesce(max(start_time)>now()-interval '10 minutes',false)
  and coalesce(max(start_time)<=now()+interval '1 minute',false)
  and coalesce(min(start_time)>now()-interval '45 minutes',false)
  -- Reject duplicate/clustered runs that could mask a missed scheduled purge.
  and coalesce(min(gap)>=interval '3 minutes' and max(gap)<interval '10 minutes',false)
  -- pg_cron serializes instances of the same job; overlapping history is not valid evidence.
  and count(*) filter(where previous_end>start_time)=0
  and coalesce(max(case when isfinite(start_time) and isfinite(end_time) then end_time-start_time end)<interval '5 minutes',false)
  and coalesce(case when isfinite(max(start_time)) and isfinite(min(start_time)) then max(start_time)-min(start_time)>=interval '30 minutes' end,false),
  'Last eight runs: '||count(*)||' observed, '||count(*) filter(where status='succeeded')||' succeeded; valid completion times: '||count(*) filter(where isfinite(start_time) and isfinite(end_time) and end_time>=start_time and end_time<=now()+interval '1 minute')||'; matching job identity: '||count(*) filter(where identity_matches)||'; latest: '||coalesce(max(start_time)::text,'none')
  from run_gaps
 union all select 'cleanup_backlog',count(*)=0,
  'Expired or stopped more than ten minutes ago: '||count(*) from public.live_location_shares
  where expires_at<=now()-interval '10 minutes' or stopped_at<=now()-interval '10 minutes'
 union all select 'stopped_coordinates',count(*)=0,
  'Stopped shares retaining coordinates: '||count(*) from public.live_location_shares
  where stopped_at is not null and (latitude is not null or longitude is not null or accuracy_m is not null)
 union all select 'active_grant_shape',count(*)=0,
  'Active grants with invalid participant, duration, fix timestamp or coordinates: '||count(*)
  from public.live_location_shares s
  where s.stopped_at is null and s.expires_at>now() and (
   s.sender_id=s.recipient_id
   or case when not isfinite(s.started_at) or not isfinite(s.expires_at) then true
      else s.started_at>now() or s.expires_at-s.started_at not in
       (interval '15 minutes',interval '60 minutes',interval '240 minutes',interval '480 minutes',interval '720 minutes',interval '1440 minutes') end
   -- A coordinate pair must have a finite fix time within its grant lifetime.
   -- A stale but otherwise valid fix is allowed: the read RPC hides it.
   or (s.latitude is not null and (s.updated_at is null or not isfinite(s.updated_at)
       or s.updated_at<s.started_at or s.updated_at>now()))
   or (s.latitude is null)<>(s.longitude is null)
   or (s.latitude is not null and s.latitude not between -90 and 90)
   or (s.longitude is not null and s.longitude not between -180 and 180)
   or (s.accuracy_m is not null and (s.latitude is null or s.accuracy_m not between 0 and 100000))
  )
 union all select 'blocked_active_grants',count(*)=0,
  'Unrevoked active shares across blocked pairs: '||count(*) from public.live_location_shares s
  where s.stopped_at is null and s.expires_at>now() and exists (
   select 1 from public.user_blocks b where
    (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id) or
    (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id))
 -- The explicit phase prevents accidentally approving an uninstalled
 -- precision migration. An unknown phase fails instead of falling back.
 union all select 'precision_schema',(select name from release_phase)='precision'
 and not exists(
  select 1 from (values
   ('precision_mode','text','''approximate''::text'),
   ('precision_revision','bigint','0')
  ) expected(name,type_name,default_expr)
  left join pg_attribute a on a.attrelid=to_regclass('public.live_location_shares')
    and a.attname=expected.name and a.attnum>0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
  where not coalesce(format_type(a.atttypid,a.atttypmod)=expected.type_name
   and a.attnotnull and a.attgenerated='' and a.attidentity=''
   and (pg_get_expr(d.adbin,d.adrelid)=expected.default_expr
    or (expected.name='precision_revision' and pg_get_expr(d.adbin,d.adrelid)='0::bigint')),false)
 )
 and not exists(
  select 1 from (values
   ('live_location_precision_mode_check','(precision_mode = ANY (ARRAY[''approximate''::text, ''precise''::text]))'),
   ('live_location_precision_revision_check','(precision_revision >= 0)'),
   ('live_location_precision_consent_check','((precision_mode <> ''precise''::text) OR (precision_revision > 0))'),
   ('live_location_precision_empty_fix_time_check','((stopped_at IS NOT NULL) OR (latitude IS NOT NULL) OR (updated_at IS NULL))')
  ) expected(name,expression)
  where not exists(select 1 from pg_constraint c
   where c.conrelid=to_regclass('public.live_location_shares') and c.conname=expected.name
    and c.contype='c' and c.convalidated
    and pg_get_expr(c.conbin,c.conrelid)=expected.expression)
 ),'Explicit precision phase, non-null approximate/zero defaults and validated mode, revision, consent and empty-fix timestamp checks'
 where (select name from release_phase)<>'base'
 union all select 'precision_rpc_boundary',coalesce((
  select not p.prosecdef and p.provolatile='i' and not p.proisstrict and p.proparallel='u'
   and p.prokind='f' and p.proretset and p.pronargdefaults=0
   and p.proargnames=array['p_lat','p_lon','latitude','longitude']
   and p.proargmodes::text='{i,i,t,t}'
   and pg_get_function_result(p.oid)='TABLE(latitude double precision, longitude double precision)'
   and p.prolang=(select oid from pg_language where lanname='plpgsql')
   and p.proconfig=array['search_path=""']
   and p.proowner=(select relowner from pg_class where oid=to_regclass('public.live_location_shares'))
   and not exists(select 1 from pg_roles a cross join pg_roles reachable
    where a.rolname in ('anon','authenticated') and pg_has_role(a.oid,reachable.oid,'MEMBER')
      and has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
  from pg_proc p where p.oid=to_regprocedure('private.approximate_location_1km(double precision,double precision)')
 ),false)
 and coalesce((
  select not p.prosecdef and p.provolatile='v' and not p.proisstrict and p.proparallel='u'
   and p.prokind='f' and not p.proretset and p.pronargdefaults=0
   and p.proargnames=array['share','lat','lon','accuracy','expected_revision'] and p.proargmodes is null
   and pg_get_function_result(p.oid)='boolean'
   and p.prolang=(select oid from pg_language where lanname='plpgsql')
   and p.proconfig=array['search_path=""']
   and p.proowner=(select relowner from pg_class where oid=to_regclass('public.live_location_shares'))
   and not exists(select 1 from pg_proc other cross join pg_roles a cross join pg_roles reachable
    where other.proname='write_live_location_fix' and other.pronamespace in ('public'::regnamespace,'private'::regnamespace)
     and a.rolname in ('anon','authenticated') and pg_has_role(a.oid,reachable.oid,'MEMBER')
     and has_function_privilege(reachable.oid,other.oid,'EXECUTE'))
  from pg_proc p where p.oid=to_regprocedure('private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint)')
 ),false)
 and not exists(
  select 1 from expected_rpc e join pg_proc p on p.oid=to_regprocedure(e.signature)
  cross join pg_roles a cross join pg_roles reachable
  where (p.proname in ('set_live_location_precision','update_live_location_v2','read_live_location_v2')
    or e.signature='private.update_live_location(uuid,double precision,double precision,double precision)')
   and a.rolname in ('anon','authenticated') and pg_has_role(a.oid,reachable.oid,'MEMBER')
   and (p.proowner<>(select relowner from pg_class where oid=to_regclass('public.live_location_shares'))
     or (a.rolname='anon' and has_function_privilege(reachable.oid,p.oid,'EXECUTE'))
     or has_function_privilege(reachable.oid,p.oid,'EXECUTE WITH GRANT OPTION'))
 ),'Restricted quantizer/internal writer and precision RPC owners; no anonymous or delegation path including SET ROLE'
 where (select name from release_phase)='precision'
 union all select 'precision_write_paths',not exists(select 1 from pg_trigger
  where tgrelid=to_regclass('public.live_location_shares') and not tgisinternal)
 and not exists(select 1 from pg_rewrite where ev_class=to_regclass('public.live_location_shares')),
 'No unreviewed GPS table trigger or rewrite rule, including disabled ones'
 where (select name from release_phase)='precision'
 union all select 'precision_stored_fixes',not exists(
  select 1 from public.live_location_shares s
  cross join lateral (select to_jsonb(s)->>'precision_mode' as mode,to_jsonb(s)->>'precision_revision' as revision) m
  where not coalesce(m.mode in ('approximate','precise') and m.revision ~ '^[0-9]+$'
    and (m.mode<>'precise' or m.revision<>'0')
    and (s.stopped_at is not null or s.latitude is not null or s.updated_at is null)
    and case when m.mode='approximate' then
      case when s.latitude is null and s.longitude is null then s.accuracy_m is null
      when s.latitude between -90 and 90 and s.longitude between -180 and 180 then
       s.accuracy_m=1000
       -- Independently check cell centers, without calling a possibly drifted
       -- quantizer. Tolerance covers floating-point representation only.
       and abs((s.latitude+90)*20038/180.0 - floor((s.latitude+90)*20038/180.0)-0.5)<1e-8
       and abs((s.longitude+180)*greatest(1,round(40075.0*cos(radians(s.latitude))))/360.0
         - floor((s.longitude+180)*greatest(1,round(40075.0*cos(radians(s.latitude))))/360.0)-0.5)<1e-8
      else false end
    else true end,false)
 ),'Approximate stored fixes are grid centers with coarse accuracy; precise consent has a positive revision and active empty fixes have no timestamp (no coordinates returned)'
 where (select name from release_phase)='precision'
)
select check_name,passed,detail from checks order by check_name;
