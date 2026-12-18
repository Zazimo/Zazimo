-- One-time, transactional install for ZAZIMO. Test on a clone first.
-- This covers authenticated PostgREST requests (including RPC) and Storage
-- object RLS. Re-check separate consumers, signed URLs, Edge Functions and
-- Realtime before enabling other access paths. Auth challenges stay reachable.
-- Apply as the trusted database owner with privileges to manage Storage policies.
-- After commit, check zazimo_mfa_ready() through PostgREST before offering setup.
begin;

do $preflight$
begin
  if nullif(current_setting('pgrst.db_pre_request', true), '') is not null or exists (
    select 1 from pg_catalog.pg_db_role_setting s
    cross join lateral unnest(s.setconfig) as cfg(value)
    where s.setrole in (0, 'authenticator'::regrole)
      and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))
      and cfg.value like 'pgrst.db_pre_request=%'
  ) then
    raise exception 'Existing PostgREST pre-request hook. Review and compose the checks manually.';
  end if;
  -- RLS on auth.mfa_factors must never hide verified rows from the helper.
  if not exists (select 1 from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    or not has_table_privilege(current_user, 'auth.mfa_factors', 'SELECT')
    or not has_schema_privilege(current_user, 'auth', 'USAGE') then
    raise exception 'MFA helper owner requires access to all factor records';
  end if;
  if not exists (select 1 from pg_class where oid = 'storage.objects'::regclass and relrowsecurity)
    or exists (select 1 from pg_roles where rolname = 'authenticated' and (rolsuper or rolbypassrls)) then
    raise exception 'Storage RLS must be effective for authenticated clients';
  end if;
end
$preflight$;

-- No client-supplied user id. Pending enrollments never lock out the account.
create function private.zazimo_mfa_allowed() returns boolean
language sql stable security definer set search_path = ''
as $allowed$
  select auth.uid() is not null and case auth.jwt() ->> 'aal'
    when 'aal2' then true
    when 'aal1' then not exists (
      select 1 from auth.mfa_factors f
      where f.user_id = auth.uid() and f.status = 'verified'
    )
    else false
  end
$allowed$;
revoke all on function private.zazimo_mfa_allowed() from public, anon, authenticated, service_role;
grant execute on function private.zazimo_mfa_allowed() to authenticated;

-- Run as the effective PostgREST role. Keep the helper inaccessible to anon.
create function public.zazimo_mfa_pre_request() returns void
language plpgsql security invoker set search_path = ''
as $pre_request$
begin
  if current_user = 'authenticated' then
    if private.zazimo_mfa_allowed() is not true then
      raise exception using errcode = '42501', message = 'MFA_REQUIRED';
    end if;
    -- The marker expires at transaction end, including with connection pooling.
    perform pg_catalog.set_config('zazimo.mfa_guard', 'v1', true);
  end if;
end
$pre_request$;
revoke all on function public.zazimo_mfa_pre_request() from public, anon, authenticated, service_role;
grant execute on function public.zazimo_mfa_pre_request() to anon, authenticated, service_role;

-- AND with every existing permissive policy. The scalar subquery runs once.
create policy zazimo_mfa_storage_guard on storage.objects
  as restrictive for all to authenticated
  using ((select private.zazimo_mfa_allowed()))
  with check ((select private.zazimo_mfa_allowed()));

-- Fail closed during reload or if the hook or restrictive policy disappears.
-- This check belongs on the authenticated enrollment screen, not the login
-- challenge. The latter must work while PostgREST is rejecting aal1.
create function public.zazimo_mfa_ready() returns boolean
language sql stable security invoker set search_path = ''
as $ready$
  select current_user = 'authenticated'
    and coalesce(pg_catalog.current_setting('zazimo.mfa_guard', true) = 'v1', false)
    and private.zazimo_mfa_allowed()
    and exists (
      select 1 from pg_catalog.pg_db_role_setting s
      where s.setrole = 'authenticator'::regrole and s.setdatabase = 0
        and 'pgrst.db_pre_request=public.zazimo_mfa_pre_request' = any(s.setconfig)
    )
    and exists (
      select 1 from pg_catalog.pg_policies p
      join pg_catalog.pg_class c on c.oid = pg_catalog.to_regclass('storage.objects')
      where c.relrowsecurity and p.schemaname = 'storage' and p.tablename = 'objects'
        and p.policyname = 'zazimo_mfa_storage_guard' and p.permissive = 'RESTRICTIVE'
        and p.cmd = 'ALL' and p.roles = array['authenticated']::name[]
        and p.qual = '( SELECT private.zazimo_mfa_allowed() AS zazimo_mfa_allowed)'
        and p.with_check = p.qual
    )
$ready$;
revoke all on function public.zazimo_mfa_ready() from public, anon, authenticated, service_role;
grant execute on function public.zazimo_mfa_ready() to authenticated;

alter role authenticator set pgrst.db_pre_request = 'public.zazimo_mfa_pre_request';
notify pgrst, 'reload schema';
notify pgrst, 'reload config';
commit;
