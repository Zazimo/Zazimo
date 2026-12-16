-- GPS release preflight/post-deploy check (read-only; run as project DB administrator).
-- All rows must pass before publishing the frontend. A failed block_trigger
-- before migration is expected and is a release blocker, not a reason to bypass it.
-- This does not replace dedicated Supabase Free/Premium and physical-device tests.
with expected_rpc(signature,security_definer) as (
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
), rpc as (
 select e.signature, coalesce(
  p.prosecdef=e.security_definer
  -- Same body with altered planner attributes can still change semantics:
  -- IMMUTABLE may cache location reads; STRICT skips nullable accuracy updates.
  and p.provolatile=case when e.signature in ('private.my_active_live_locations()','private.read_live_location(uuid)') then 's'::"char" else 'v'::"char" end
  and p.prolang=(select oid from pg_language where lanname=case
   when not e.security_definer or e.signature in ('private.my_active_live_locations()','private.read_live_location(uuid)') then 'sql' else 'plpgsql' end)
  and not p.proisstrict and p.proparallel='u'
  -- PostgREST resolves named inputs and serializes named outputs. Matching
  -- the signature and source alone does not establish that HTTP contract.
  and p.prokind='f'
  and p.proargnames=case p.proname
   when 'start_live_location' then array['target','duration_minutes']
   when 'update_live_location' then array['share','lat','lon','accuracy']
   when 'stop_live_location' then array['share']
   when 'read_live_location' then array['share','latitude','longitude','accuracy_m','updated_at','expires_at']
   when 'my_active_live_locations' then array['share_id','recipient_id','expires_at','updated_at'] end
  and coalesce(p.proargmodes::text,'')=case p.proname
   when 'read_live_location' then '{i,t,t,t,t,t}'
   when 'my_active_live_locations' then '{t,t,t,t}' else '' end
  and pg_get_function_result(p.oid)=case p.proname
   when 'start_live_location' then 'uuid'
   when 'read_live_location' then 'TABLE(latitude double precision, longitude double precision, accuracy_m double precision, updated_at timestamp with time zone, expires_at timestamp with time zone)'
   when 'my_active_live_locations' then 'TABLE(share_id uuid, recipient_id uuid, expires_at timestamp with time zone, updated_at timestamp with time zone)'
   else 'boolean' end
  and p.pronargdefaults=case when p.proname='update_live_location' then 1 else 0 end
  and pg_get_expr(p.proargdefaults,0) is not distinct from
   case when p.proname='update_live_location' then 'NULL::double precision' end
  -- Reject app-callable, unreviewed overloads with the same RPC name.
  and not exists(select 1 from pg_proc other
   where other.pronamespace=p.pronamespace and other.proname=p.proname and other.oid<>p.oid
    and (has_function_privilege('authenticated',other.oid,'EXECUTE')
      or has_function_privilege('anon',other.oid,'EXECUTE')))
  and p.proretset=(e.signature in ('private.my_active_live_locations()','private.read_live_location(uuid)','public.my_active_live_locations()','public.read_live_location(uuid)'))
  and (not e.security_definer or p.proowner=(select relowner from pg_class where oid=to_regclass('public.live_location_shares')))
  and has_schema_privilege('authenticated',p.pronamespace,'USAGE')
  and p.proconfig=array['search_path=""']
  and has_function_privilege('authenticated',p.oid,'EXECUTE')
  and not has_function_privilege('anon',p.oid,'EXECUTE'),false) as ok
 from expected_rpc e left join pg_proc p on p.oid=to_regprocedure(e.signature)
), reviewed_rpc(signature,body_md5) as (
 -- Exact reviewed migration and deployed fixture bodies: drift check, not a cryptographic signature.
 -- Update with the reviewed migration and rerun disposable PostgreSQL CI.
 values
 ('private.start_live_location(uuid,integer)','051c58cf33a36db4c7299db347c185bb'),
 ('private.my_active_live_locations()','72e0e5aaba46f5c32d7c82c54ff69189'),
 ('private.revoke_gps_on_block()','51b9631ddbfe9ff76eb7e531eb5fd046'),
 ('private.purge_expired_live_locations()','1d79d7dff4b2d7cbe8f1ee1c2b0cd808'),
 ('private.read_live_location(uuid)','45612745db651a48811fe39175fe9594'),
 ('private.stop_live_location(uuid)','dfd4487023ab6e8e035ca734d436b3a3'),
 ('private.update_live_location(uuid,double precision,double precision,double precision)','0b56ed96ee6fa78de28cc04bb50b646c'),
 ('public.my_active_live_locations()','127828d8b6f6576a17fef5df4d331885'),
 ('public.read_live_location(uuid)','85883e2201be7e5531bb8f688cfb952f'),
 ('public.start_live_location(uuid,integer)','9c1f1953cc1f11b99787984560412c9b'),
 ('public.stop_live_location(uuid)','ba7a6e7549da971c49eb12b7b345457d'),
 ('public.update_live_location(uuid,double precision,double precision,double precision)','a4385ed1f0732d8bfe6e3eb722be27e5')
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
 select status,start_time,end_time,identity_matches,start_time-lag(start_time) over(order by start_time) as gap
 from latest_runs
), checks as (
 select 'table_rls' as check_name,
  coalesce((select relrowsecurity from pg_class where oid=to_regclass('public.live_location_shares')),false) as passed,
  'RLS enabled' as detail
 union all select 'table_contract',coalesce(bool_and(ok),false) and exists(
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
 ),'Expected GPS columns, defaults, immediate primary ID and validated account foreign keys with enabled insert/update/delete enforcement; mismatched columns: '||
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
 union all select 'app_role_boundary',not exists(
  select 1 from pg_roles a cross join pg_roles p cross join pg_class c
  where a.rolname in ('anon','authenticated')
   and c.oid=to_regclass('public.live_location_shares')
   and (p.rolsuper or p.rolbypassrls or p.rolcreaterole or p.oid=c.relowner
    -- Even NOINHERIT memberships can expose a table or maintenance function
    -- through SET ROLE. Direct app ACLs are checked separately.
    or (p.oid<>a.oid and (
     has_table_privilege(p.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege(p.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
     or coalesce(has_function_privilege(p.oid,to_regprocedure('private.purge_expired_live_locations()'),'EXECUTE'),false)
    )))
   and pg_has_role(a.oid,p.oid,'MEMBER')
 ),'No app membership in elevated roles or roles with direct GPS table/column or maintenance privileges'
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
  coalesce(string_agg(signature,', ' order by signature) filter (where not ok),'All expected RPCs present with reviewed HTTP contract, planner attributes, role ACL, schema USAGE, definer owner and exact search_path')
  from rpc
 union all select 'reviewed_rpc_revision',coalesce(bool_and(ok),false),
  coalesce(string_agg(signature,', ' order by signature) filter (where not ok),'All twelve reviewed GPS RPC bodies installed')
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
   and not has_function_privilege('authenticated',p.oid,'EXECUTE')
   and not has_function_privilege('anon',p.oid,'EXECUTE')
 ),'Enabled permanent block revocation trigger and restricted trigger RPC'
 union all select 'cron_configuration',count(*)=1 and coalesce(bool_and(
  active and schedule='*/5 * * * *' and trim(command)='select private.purge_expired_live_locations();'
  and database=current_database()
  -- Purge is invoker-only: successful SQL can otherwise delete zero rows under RLS.
  and exists(select 1 from pg_roles r cross join pg_class c
   where r.rolname=gps_job.username and c.oid=to_regclass('public.live_location_shares')
   and has_schema_privilege(r.oid,'private','USAGE')
   and has_function_privilege(r.oid,to_regprocedure('private.purge_expired_live_locations()'),'EXECUTE')
   and has_table_privilege(r.oid,c.oid,'SELECT') and has_table_privilege(r.oid,c.oid,'DELETE')
   and (r.rolsuper or r.rolbypassrls or (not c.relforcerowsecurity and pg_has_role(r.oid,c.relowner,'USAGE')))
  )),false),
  'Exactly one expected five-minute purge job in this database with an RLS-capable maintenance role' from gps_job
 union all select 'cron_recent_runs',count(*)=8 and count(start_time)=8 and coalesce(bool_and(coalesce(status='succeeded' and identity_matches and isfinite(start_time) and isfinite(end_time) and end_time>=start_time and end_time<=now()+interval '1 minute',false)),false)
  and coalesce(max(start_time)>now()-interval '10 minutes',false)
  and coalesce(max(start_time)<=now()+interval '1 minute',false)
  and coalesce(min(start_time)>now()-interval '45 minutes',false)
  -- Reject duplicate/clustered runs that could mask a missed scheduled purge.
  and coalesce(min(gap)>=interval '3 minutes' and max(gap)<interval '10 minutes',false)
  and coalesce(max(start_time)-min(start_time)>=interval '30 minutes',false),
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
)
select check_name,passed,detail from checks order by check_name;
