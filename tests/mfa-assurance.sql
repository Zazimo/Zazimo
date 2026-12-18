-- Read-only post-install checks. Expect zero rows after installation. These
-- checks use catalog metadata only. For behavior run tests/mfa-postgres.cjs.
with expected(schema_name, fn, definer, anonymous, service) as (values
  ('private', 'zazimo_mfa_allowed', true, false, false),
  ('public', 'zazimo_mfa_pre_request', false, true, true),
  ('public', 'zazimo_mfa_ready', false, false, false)
),
failures(problem) as (
  select 'Missing or unexpected grants/configuration: ' || e.fn
  from expected e
  left join pg_proc p on p.pronamespace = to_regnamespace(e.schema_name) and p.proname = e.fn
  left join pg_roles owner_role on owner_role.oid = p.proowner
  where p.oid is null or p.pronargs <> 0 or p.prosecdef <> e.definer
    or not coalesce(p.proconfig @> array['search_path=""'], false)
    or has_function_privilege('anon', p.oid, 'execute') <> e.anonymous
    or has_function_privilege('service_role', p.oid, 'execute') <> e.service
    or not has_function_privilege('authenticated', p.oid, 'execute')
    or (e.definer and not ((owner_role.rolsuper or owner_role.rolbypassrls)
        and has_table_privilege(p.proowner, 'auth.mfa_factors', 'SELECT')))
  union all
  select 'PostgREST hook missing or overridden' where (
    select array_agg(v) from pg_db_role_setting s
    cross join lateral unnest(s.setconfig) cfg(v)
    where s.setrole in (0, 'authenticator'::regrole)
      and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))
      and v like 'pgrst.db_pre_request=%'
  ) is distinct from array['pgrst.db_pre_request=public.zazimo_mfa_pre_request']
  union all
  select 'Storage assurance policy missing or weakened'
  where not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'zazimo_mfa_storage_guard' and permissive = 'RESTRICTIVE'
      and roles = array['authenticated']::name[] and cmd = 'ALL'
      and qual = '( SELECT private.zazimo_mfa_allowed() AS zazimo_mfa_allowed)'
      and with_check = qual
  ) or not exists (
    select 1 from pg_class where oid = 'storage.objects'::regclass and relrowsecurity
  ) or exists (
    select 1 from pg_roles where rolname = 'authenticated' and (rolsuper or rolbypassrls)
  )
)
select problem from failures order by problem;
