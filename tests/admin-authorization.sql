-- Run in the Supabase SQL editor or psql against the configured ZAZIMO database.
-- Expect zero rows. Each result names a failed check. Only catalog metadata is
-- read. No user rows, RPC calls, impersonation, or production writes.
-- These are structural checks. Exercise authorization with synthetic users in
-- an isolated database before deploying changes to the moderation workflow.
with
client(role_name) as (values ('anon'), ('authenticated')),
protected(schema_name, table_name) as (values
  ('private', 'platform_admins'), ('private', 'account_suspensions'),
  ('private', 'moderation_audit'), ('public', 'event_chat_reports'),
  ('public', 'member_warnings'), ('public', 'sanction_appeals')
),
relations as (
  select *, to_regclass(schema_name || '.' || table_name) as rel
  from protected
),
-- A table-level grant also applies to every column. Include inherited grants.
column_access as (
  select r.*, c.role_name, a.attname, p.privilege
  from relations r cross join client c
  join pg_attribute a on a.attrelid = r.rel and a.attnum > 0 and not a.attisdropped
  cross join (values ('INSERT'), ('UPDATE'), ('SELECT'), ('REFERENCES')) p(privilege)
  where has_column_privilege(c.role_name, r.rel, a.attnum, p.privilege)
),
-- Compare complete predicates for sensitive policies, including both sides
-- of UPDATE. A second permissive policy can bypass the first one.
predicates as (
  select '( SELECT private.is_platform_admin() AS is_platform_admin)' as admin,
         '( SELECT auth.uid() AS uid)' as uid
),
expected_policies(table_name, cmd, using_expr, check_expr) as (
  select v.* from predicates cross join lateral (values
    ('event_chat_reports', 'SELECT', admin, null),
    ('event_chat_reports', 'UPDATE', admin, admin),
    ('member_warnings', 'INSERT', null, '(' || admin || ' AND (admin_id = ' || uid || '))'),
    ('member_warnings', 'SELECT', '((user_id = ' || uid || ') OR ' || admin || ')', null),
    ('sanction_appeals', 'SELECT', '((user_id = ' || uid || ') OR ' || admin || ')', null)
  ) v
),
policies as (
  select p.* from pg_policies p
  join protected r on p.schemaname = r.schema_name and p.tablename = r.table_name
  where p.schemaname = 'public'
    and not (p.tablename = 'event_chat_reports' and p.cmd = 'INSERT')
),
rpc(name, args) as (values
  ('is_platform_admin', ''), ('admin_report_content', 'uuid'), ('report_content', 'uuid'),
  ('list_communication_sanctions', ''), ('issue_suspension', 'uuid, integer, text'),
  ('revoke_suspension', 'uuid, text'), ('resolve_sanction_appeal', 'uuid, boolean, text')
),
routines as (
  select s.schema_name, r.name, r.args, p.oid, p.prosecdef, p.proconfig,
         oidvectortypes(p.proargtypes) as actual_args,
         regexp_replace(trim(p.prosrc), '\s+', ' ', 'g') as body
  from rpc r cross join (values ('public'), ('private')) s(schema_name)
  left join pg_proc p on p.pronamespace = to_regnamespace(s.schema_name) and p.proname = r.name
),
failures(problem) as (
  select 'Client can bypass RLS or is missing: ' || role_name
  from client left join pg_roles on rolname = role_name
  where rolsuper is not false or rolbypassrls is not false
  union all
  select 'Missing table or RLS disabled: ' || table_name
  from relations left join pg_class on oid = rel where relrowsecurity is not true
  union all
  select 'Unexpected table grant: ' || role_name || ' ' || table_name
  from relations cross join client
  where has_table_privilege(role_name, rel, 'DELETE, TRUNCATE, TRIGGER')
  union all
  select distinct 'Unexpected column grant: ' || role_name || ' ' || privilege || ' ' || table_name || '.' || attname
  from column_access
  where not (role_name = 'authenticated' and schema_name = 'public' and (
    privilege = 'SELECT' or
    (table_name = 'event_chat_reports' and privilege = 'UPDATE' and attname = 'review_status') or
    (table_name = 'event_chat_reports' and privilege = 'INSERT' and attname in ('message_id', 'reason', 'reporter_id')) or
    (table_name = 'member_warnings' and privilege = 'INSERT' and attname in ('user_id', 'reason'))
  ))
  union all
  select 'Missing or unexpected policy: ' || coalesce(e.table_name, p.tablename) || ' ' || coalesce(e.cmd, p.cmd)
  from expected_policies e full join policies p on e.table_name = p.tablename and e.cmd = p.cmd
  where e.table_name is null or p.tablename is null or p.roles <> array['authenticated']::name[]
    or p.permissive <> 'PERMISSIVE' or p.qual is distinct from e.using_expr
    or p.with_check is distinct from e.check_expr
  union all
  select 'Unexpected RPC signature, privileges or configuration: ' || schema_name || '.' || name
  from routines
  where oid is null or actual_args <> args or prosecdef <> (schema_name = 'private')
    or not coalesce(proconfig @> array['search_path=""'], false)
    or has_function_privilege('anon', oid, 'EXECUTE')
    or not has_function_privilege('authenticated', oid, 'EXECUTE')
  union all
  select 'Review RPC authorization: ' || schema_name || '.' || name
  from routines
  where case
    when schema_name = 'public' then body !~ ('^select (\* from )?private\.' || name || '\([a-z_,]*\)$')
    when name = 'is_platform_admin' then body <> 'select auth.uid() is not null and exists(select 1 from private.platform_admins a where a.user_id=auth.uid())'
    when name in ('admin_report_content', 'report_content') then body not like '% where r.id=report and private.is_platform_admin()'
    when name = 'list_communication_sanctions' then body not like '% where auth.uid() is not null and (s.user_id=auth.uid() or private.is_platform_admin()) order by %'
    else body !~ '^(declare [a-z]+ uuid; )?begin if not private\.is_platform_admin\(\) or [^;]+ then raise exception '
  end
)
select problem from failures order by problem;
