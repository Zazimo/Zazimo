-- Restore the RPC-only GPS security boundary after the direct grants introduced
-- by migration secure_live_location_shares_access (20261214171022).
-- No data changes; do not remove RLS policies or modify the service role.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

-- Fail closed if deployed RPCs no longer match the expected privilege model.
do $preflight$
declare name text; public_rpc oid; private_rpc oid; table_owner oid;
begin
 select relowner into table_owner from pg_class
 where oid=to_regclass('public.live_location_shares') and relrowsecurity;
 if table_owner is null then raise exception 'GPS table or RLS missing'; end if;
 foreach name in array array['start_live_location(uuid,integer)',
  'my_active_live_locations()', 'update_live_location(uuid,double precision,double precision,double precision)',
  'read_live_location(uuid)', 'stop_live_location(uuid)'] loop
  public_rpc:=to_regprocedure('public.'||name);
  private_rpc:=to_regprocedure('private.'||name);
  if not exists(select 1 from pg_proc p where p.oid=public_rpc and not p.prosecdef
    and p.proconfig @> array['search_path=""']
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE'))
   or not exists(select 1 from pg_proc p where p.oid=private_rpc and p.prosecdef
    and p.proowner=table_owner and p.proconfig @> array['search_path=""']
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE')) then
    raise exception 'Unexpected GPS RPC privileges: %', name;
  end if;
 end loop;
end
$preflight$;

-- Table-level REVOKE does not revoke column-specific grants.
revoke all privileges on table public.live_location_shares from authenticated;
revoke update (latitude, longitude, accuracy_m, updated_at, stopped_at)
 on table public.live_location_shares from authenticated;

-- Any residual role inheritance, PUBLIC grant or new column ACL aborts the transaction.
do $postflight$
declare app_role text;
begin
 foreach app_role in array array['anon','authenticated'] loop
  if has_table_privilege(app_role,'public.live_location_shares','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
   or has_any_column_privilege(app_role,'public.live_location_shares','SELECT,INSERT,UPDATE,REFERENCES') then
   raise exception 'Direct GPS access remains for %', app_role;
  end if;
 end loop;
 if not exists(select 1 from pg_class where oid=to_regclass('public.live_location_shares') and relrowsecurity) then
  raise exception 'GPS RLS missing';
 end if;
end
$postflight$;
commit;
