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
  and p.proconfig @> array['search_path=""']
  and has_function_privilege('authenticated',p.oid,'EXECUTE')
  and not has_function_privilege('anon',p.oid,'EXECUTE'),false) as ok
 from expected_rpc e left join pg_proc p on p.oid=to_regprocedure(e.signature)
), reviewed_rpc(signature,body_md5) as (
 -- Exact migration bodies: release drift check, not a cryptographic signature.
 -- Update with the reviewed migration and rerun disposable PostgreSQL CI.
 values
 ('private.start_live_location(uuid,integer)','051c58cf33a36db4c7299db347c185bb'),
 ('private.my_active_live_locations()','72e0e5aaba46f5c32d7c82c54ff69189'),
 ('private.revoke_gps_on_block()','51b9631ddbfe9ff76eb7e531eb5fd046')
), revision as (
 select e.signature,coalesce(md5(p.prosrc)=e.body_md5,false) as ok
 from reviewed_rpc e left join pg_proc p on p.oid=to_regprocedure(e.signature)
), gps_job as (
 select jobid,active,schedule,command from cron.job
 where jobname='zazimo-purge-live-location'
), latest_runs as (
 select status,start_time from cron.job_run_details
 where jobid in (select jobid from gps_job)
 order by start_time desc limit 8
), checks as (
 select 'table_rls' as check_name,
  coalesce((select relrowsecurity from pg_class where oid=to_regclass('public.live_location_shares')),false) as passed,
  'RLS enabled' as detail
 union all select 'table_acl',
  not has_table_privilege('anon','public.live_location_shares','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_table_privilege('authenticated','public.live_location_shares','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  and not has_any_column_privilege('anon','public.live_location_shares','SELECT,INSERT,UPDATE,REFERENCES')
  and not has_any_column_privilege('authenticated','public.live_location_shares','SELECT,INSERT,UPDATE,REFERENCES'),
  'No direct app role access'
 union all select 'gps_rpc_acl',coalesce(bool_and(ok),false),
  coalesce(string_agg(signature,', ' order by signature) filter (where not ok),'All expected RPCs present, role ACL and search_path correct')
  from rpc
 union all select 'reviewed_rpc_revision',coalesce(bool_and(ok),false),
  coalesce(string_agg(signature,', ' order by signature) filter (where not ok),'All three reviewed migration bodies installed')
  from revision
 union all select 'purge_rpc_acl', coalesce((
  select not p.prosecdef and p.proconfig @> array['search_path=""']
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
   and p.prosecdef and p.proconfig @> array['search_path=""']
   and not has_function_privilege('authenticated',p.oid,'EXECUTE')
   and not has_function_privilege('anon',p.oid,'EXECUTE')
 ),'Enabled permanent block revocation trigger and restricted trigger RPC'
 union all select 'cron_configuration',count(*)=1 and coalesce(bool_and(
  active and schedule='*/5 * * * *' and trim(command)='select private.purge_expired_live_locations();'),false),
  'Exactly one active expected five-minute purge job' from gps_job
 union all select 'cron_recent_runs',count(*)=8 and coalesce(bool_and(status='succeeded'),false)
  and coalesce(max(start_time)>now()-interval '10 minutes',false),
  'Last eight runs: '||count(*)||' observed, '||count(*) filter(where status='succeeded')||' succeeded; latest: '||coalesce(max(start_time)::text,'none')
  from latest_runs
 union all select 'cleanup_backlog',count(*)=0,
  'Expired or stopped more than ten minutes ago: '||count(*) from public.live_location_shares
  where expires_at<=now()-interval '10 minutes' or stopped_at<=now()-interval '10 minutes'
 union all select 'stopped_coordinates',count(*)=0,
  'Stopped shares retaining coordinates: '||count(*) from public.live_location_shares
  where stopped_at is not null and (latitude is not null or longitude is not null or accuracy_m is not null)
 union all select 'blocked_active_grants',count(*)=0,
  'Unrevoked active shares across blocked pairs: '||count(*) from public.live_location_shares s
  where s.stopped_at is null and s.expires_at>now() and exists (
   select 1 from public.user_blocks b where
    (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id) or
    (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id))
)
select check_name,passed,detail from checks order by check_name;
