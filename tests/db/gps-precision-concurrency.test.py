"""Real PostgreSQL row-lock interleavings against the disposable precision fixture."""
import os
import subprocess
import time
from pathlib import Path

DB = "zazimo_precision_test"
SHARE = "00000000-0000-4000-8000-000000000010"
SENDER = "00000000-0000-4000-8000-000000000001"
LAT, LON = "48.137154", "11.576124"
PSQL = ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"]

def sql(query):
    return subprocess.run(PSQL + ["-c", query], check=True, text=True,
                          capture_output=True, timeout=15).stdout.strip()

def rpc(query, name, hold=False):
    # Explicit transaction with a known sender claim and low-privilege role.
    body = (f"BEGIN; SET LOCAL ROLE authenticated; "
            f"SELECT set_config('request.jwt.claim.sub','{SENDER}',true); "
            + query + ("; SELECT pg_sleep(3)" if hold else "") + "; COMMIT")
    return subprocess.Popen(PSQL + ["-c", body], text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            env=dict(os.environ, PGAPPNAME=name))

def await_state(name, predicate, proc):
    end = time.monotonic() + 8
    while time.monotonic() < end:
        if proc.poll() is not None:
            out, err = proc.communicate()
            raise AssertionError(f"{name} exited prematurely: {out} {err}")
        if sql(f"SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='{name}' AND {predicate})") == "t":
            return
        time.sleep(0.05)
    raise AssertionError(f"{name} never reached expected database state")

def done(proc):
    out, err = proc.communicate(timeout=15)
    assert proc.returncode == 0, err
    assert "t" in out.splitlines(), (out, err)

def race(first, second, expected):
    sql(f"UPDATE public.live_location_shares SET precision_mode='precise', precision_revision=1, "
        f"latitude={LAT},longitude={LON},accuracy_m=5,stopped_at=NULL, "
        f"expires_at=now()+interval '15 minutes' WHERE id='{SHARE}'")
    a = rpc(first, "gps_precision_first", hold=True)
    b = None
    try:
        # Wait until the first writer has already locked and modified the row.
        await_state("gps_precision_first", "wait_event='PgSleep'", a)
        b = rpc(second, "gps_precision_second")
        await_state("gps_precision_second", "wait_event_type='Lock'", b)
        done(a)
        done(b)
        state = sql(f"SELECT precision_mode || ':' || CASE "
                    f"WHEN latitude IS NULL AND longitude IS NULL AND accuracy_m IS NULL THEN 'empty' "
                    f"WHEN latitude<>{LAT} AND longitude<>{LON} AND accuracy_m=1000 THEN 'rounded' "
                    f"ELSE 'unexpected' END FROM public.live_location_shares WHERE id='{SHARE}'")
        assert state == expected, (state, expected)
    finally:
        for proc in (a, b):
            if proc is not None and proc.poll() is None:
                proc.kill()
                proc.communicate()

if sql("SELECT current_database()") != DB or os.environ.get("PGDATABASE") != DB:
    raise SystemExit("Refusing to run outside disposable precision database")

# A drifted revocation trigger must fail before any precision DDL. Each
# mutation is transactional in this disposable database; the candidate's
# initial BEGIN joins that transaction and ON_ERROR_STOP rolls it back.
candidate = Path(__file__).resolve().parents[2] / "supabase/drafts/enforce_live_location_precision.sql"
catalog = """SELECT pg_get_triggerdef(t.oid)||':'||t.tgenabled::text
 FROM pg_trigger t WHERE t.tgrelid='public.user_blocks'::regclass
 AND t.tgname='revoke_gps_on_block'"""
original = sql(catalog)
assert original
# Function identity can stay unchanged while its body or security contract
# drifts. Compare reviewed dependency metadata after each rollback.
functions = """SELECT string_agg(p.oid::text||':'||md5(pg_get_functiondef(p.oid))
 ||':'||coalesce(p.proacl::text,''),',' ORDER BY p.oid)
 FROM pg_proc p WHERE p.oid IN (
 to_regprocedure('private.revoke_gps_on_block()'),
 to_regprocedure('private.read_live_location(uuid)'),
 to_regprocedure('private.start_live_location(uuid,integer)'),
 to_regprocedure('private.my_active_live_locations()'),
 to_regprocedure('private.stop_live_location(uuid)'),
 to_regprocedure('private.purge_expired_live_locations()'),
 to_regprocedure('private.approximate_location_1km(double precision,double precision)'),
 to_regprocedure('public.start_live_location(uuid,integer)'),
 to_regprocedure('public.my_active_live_locations()'),
 to_regprocedure('public.read_live_location(uuid)'),
 to_regprocedure('public.stop_live_location(uuid)'),
 to_regprocedure('public.update_live_location(uuid,double precision,double precision,double precision)'))"""
original_functions = sql(functions)
assert original_functions
authority_catalog = """SELECT jsonb_build_object(
 'tables',(SELECT jsonb_agg(jsonb_build_array(relname,relowner,relrowsecurity,relacl::text) ORDER BY relname)
  FROM pg_class WHERE oid IN ('public.user_blocks'::regclass,'public.premium_entitlements'::regclass)),
 'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY tablename,policyname)
  FROM pg_policies p WHERE schemaname='public' AND tablename IN ('user_blocks','premium_entitlements')),
 'hooks',(SELECT jsonb_agg(jsonb_build_array(t.oid,pg_get_triggerdef(t.oid),t.tgenabled) ORDER BY t.oid)
  FROM pg_trigger t WHERE t.tgrelid IN ('public.user_blocks'::regclass,'public.premium_entitlements'::regclass) AND NOT t.tgisinternal),
 'rules',(SELECT jsonb_agg(jsonb_build_array(r.oid,pg_get_ruledef(r.oid),r.ev_enabled) ORDER BY r.oid)
  FROM pg_rewrite r WHERE r.ev_class IN ('public.user_blocks'::regclass,'public.premium_entitlements'::regclass)),
 'replication_acl',(SELECT paracl::text FROM pg_parameter_acl WHERE parname='session_replication_role'))"""
original_authorities = sql(authority_catalog)
# Capture the account FK definitions and both sides of their internal triggers
# so the rollback checks cannot pass while a cascade is left disabled.
account_catalog = """SELECT jsonb_agg(jsonb_build_array(c.oid,pg_get_constraintdef(c.oid),
 c.convalidated,c.condeferrable,(SELECT jsonb_agg(jsonb_build_array(t.oid,t.tgenabled,pg_get_triggerdef(t.oid))
 ORDER BY t.oid) FROM pg_trigger t WHERE t.tgconstraint=c.oid)) ORDER BY c.oid)
 FROM pg_constraint c WHERE c.conrelid='public.live_location_shares'::regclass
 AND c.contype='f'"""
original_accounts = sql(account_catalog)
assert original_accounts and original_accounts != "null"
for ddl, reason in (
    ("CREATE ROLE fixture_gps_owner NOLOGIN; ALTER TABLE public.live_location_shares OWNER TO fixture_gps_owner", "GPS precision migration must run as share table owner"),
    ("CREATE ROLE fixture_gps_owner NOLOGIN; ALTER FUNCTION private.update_live_location(uuid,double precision,double precision,double precision) OWNER TO fixture_gps_owner", "GPS legacy update owner must match share table owner"),
    ("CREATE ROLE fixture_gps_owner NOLOGIN; ALTER FUNCTION private.approximate_location_1km(double precision,double precision) OWNER TO fixture_gps_owner", "GPS reviewed quantizer required"),
    ("GRANT TRUNCATE ON public.user_blocks TO authenticated", "GPS reviewed block and entitlement authority required"),
    ("GRANT UPDATE(blocker_id) ON public.user_blocks TO authenticated", "GPS reviewed block and entitlement authority required"),
    ("CREATE ROLE fixture_gps_authority NOLOGIN; GRANT TRIGGER ON public.user_blocks TO fixture_gps_authority; GRANT fixture_gps_authority TO anon WITH INHERIT FALSE, SET TRUE", "GPS reviewed block and entitlement authority required"),
    ("ALTER TABLE public.user_blocks DISABLE ROW LEVEL SECURITY", "GPS reviewed block and entitlement authority required"),
    ('ALTER POLICY "Unblock users" ON public.user_blocks USING (true)', "GPS reviewed block and entitlement authority required"),
    ("CREATE POLICY fixture_gps_extra ON public.user_blocks FOR ALL TO authenticated USING (true)", "GPS reviewed block and entitlement authority required"),
    ("GRANT INSERT(user_id,valid_until) ON public.premium_entitlements TO authenticated", "GPS reviewed block and entitlement authority required"),
    ("GRANT DELETE ON public.premium_entitlements TO anon", "GPS reviewed block and entitlement authority required"),
    ("CREATE ROLE fixture_gps_authority NOLOGIN; GRANT UPDATE(valid_until) ON public.premium_entitlements TO fixture_gps_authority; GRANT fixture_gps_authority TO authenticated WITH INHERIT FALSE, SET TRUE", "GPS reviewed block and entitlement authority required"),
    ("ALTER TABLE public.premium_entitlements DISABLE ROW LEVEL SECURITY", "GPS reviewed block and entitlement authority required"),
    ("CREATE ROLE fixture_gps_authority NOLOGIN; ALTER TABLE public.premium_entitlements OWNER TO fixture_gps_authority", "GPS reviewed block and entitlement authority required"),
    ("GRANT SET ON PARAMETER session_replication_role TO authenticated", "GPS elevated app role membership must be removed first"),
    ("CREATE ROLE fixture_gps_authority NOLOGIN; GRANT SET ON PARAMETER session_replication_role TO fixture_gps_authority; GRANT fixture_gps_authority TO anon WITH INHERIT FALSE, SET TRUE", "GPS elevated app role membership must be removed first"),
    ("SET LOCAL session_replication_role='replica'", "GPS precision migration requires origin/local trigger semantics"),
    ("CREATE FUNCTION private.fixture_gps_authority_hook() RETURNS trigger LANGUAGE plpgsql AS $fixture$BEGIN RETURN NULL; END;$fixture$; CREATE TRIGGER fixture_gps_authority_hook BEFORE INSERT ON public.user_blocks FOR EACH ROW EXECUTE FUNCTION private.fixture_gps_authority_hook()", "GPS authority triggers and rewrite rules must be reviewed first"),
    ("CREATE FUNCTION private.fixture_gps_authority_hook() RETURNS trigger LANGUAGE plpgsql AS $fixture$BEGIN RETURN NULL; END;$fixture$; CREATE TRIGGER fixture_gps_authority_hook BEFORE INSERT ON public.user_blocks FOR EACH ROW EXECUTE FUNCTION private.fixture_gps_authority_hook(); ALTER TABLE public.user_blocks DISABLE TRIGGER fixture_gps_authority_hook", "GPS authority triggers and rewrite rules must be reviewed first"),
    ("CREATE RULE fixture_gps_authority_rule AS ON INSERT TO public.user_blocks DO INSTEAD NOTHING", "GPS authority triggers and rewrite rules must be reviewed first"),
    ("CREATE FUNCTION private.fixture_gps_authority_hook() RETURNS trigger LANGUAGE plpgsql AS $fixture$BEGIN RETURN NEW; END;$fixture$; CREATE TRIGGER fixture_gps_authority_hook BEFORE UPDATE ON public.premium_entitlements FOR EACH ROW EXECUTE FUNCTION private.fixture_gps_authority_hook()", "GPS authority triggers and rewrite rules must be reviewed first"),
    ("CREATE RULE fixture_gps_authority_rule AS ON INSERT TO public.premium_entitlements DO INSTEAD NOTHING", "GPS authority triggers and rewrite rules must be reviewed first"),
    ("CREATE TABLE public.fixture_gps_extra_binding(blocker_id uuid,blocked_id uuid); CREATE TRIGGER fixture_gps_extra_binding AFTER INSERT ON public.fixture_gps_extra_binding FOR EACH ROW EXECUTE FUNCTION private.revoke_gps_on_block(); ALTER TABLE public.fixture_gps_extra_binding DISABLE TRIGGER fixture_gps_extra_binding", "GPS block revocation required"),
    ("ALTER TABLE public.user_blocks DISABLE TRIGGER revoke_gps_on_block", "GPS block revocation required"),
    ("DROP TRIGGER revoke_gps_on_block ON public.user_blocks", "GPS block revocation required"),
    ("DROP TRIGGER revoke_gps_on_block ON public.user_blocks; CREATE TRIGGER revoke_gps_on_block AFTER INSERT ON public.user_blocks FOR EACH ROW EXECUTE FUNCTION private.revoke_gps_on_block()", "GPS block revocation required"),
    ("DROP TRIGGER revoke_gps_on_block ON public.user_blocks; CREATE TRIGGER revoke_gps_on_block AFTER INSERT OR UPDATE OF blocker_id ON public.user_blocks FOR EACH ROW EXECUTE FUNCTION private.revoke_gps_on_block()", "GPS block revocation required"),
    ("DROP TRIGGER revoke_gps_on_block ON public.user_blocks; CREATE TRIGGER revoke_gps_on_block AFTER INSERT OR UPDATE OF blocker_id,blocked_id ON public.user_blocks FOR EACH ROW WHEN (false) EXECUTE FUNCTION private.revoke_gps_on_block()", "GPS block revocation required"),
    ("CREATE FUNCTION private.fixture_noop_block() RETURNS trigger LANGUAGE plpgsql AS $fixture$BEGIN RETURN NEW; END;$fixture$; DROP TRIGGER revoke_gps_on_block ON public.user_blocks; CREATE TRIGGER revoke_gps_on_block AFTER INSERT OR UPDATE OF blocker_id,blocked_id ON public.user_blocks FOR EACH ROW EXECUTE FUNCTION private.fixture_noop_block()", "GPS authority triggers and rewrite rules must be reviewed first"),
    ("CREATE OR REPLACE FUNCTION private.revoke_gps_on_block() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fixture$BEGIN RETURN NEW; END;$fixture$", "GPS reviewed base RPCs required"),
    ("ALTER FUNCTION private.revoke_gps_on_block() SECURITY INVOKER", "GPS reviewed base RPCs required"),
    ("ALTER FUNCTION private.revoke_gps_on_block() RESET search_path", "GPS reviewed base RPCs required"),
    ("GRANT EXECUTE ON FUNCTION private.revoke_gps_on_block() TO authenticated", "GPS reviewed base RPCs required"),
    ("CREATE ROLE fixture_gps_helper NOLOGIN; GRANT EXECUTE ON FUNCTION private.revoke_gps_on_block() TO fixture_gps_helper; GRANT fixture_gps_helper TO authenticated WITH INHERIT FALSE", "GPS reviewed base RPCs required"),
    ("ALTER FUNCTION private.read_live_location(uuid) VOLATILE", "GPS reviewed base RPCs required"),
    ("ALTER FUNCTION private.start_live_location(uuid,integer) SECURITY INVOKER", "GPS reviewed base RPCs required"),
    ("ALTER FUNCTION private.my_active_live_locations() RESET search_path", "GPS reviewed base RPCs required"),
    ("CREATE OR REPLACE FUNCTION private.stop_live_location(share uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fixture$BEGIN RETURN true; END;$fixture$", "GPS reviewed base RPCs required"),
    ("ALTER FUNCTION private.stop_live_location(uuid) SECURITY INVOKER", "GPS reviewed base RPCs required"),
    ("REVOKE EXECUTE ON FUNCTION private.read_live_location(uuid) FROM authenticated", "GPS reviewed private RPC invocation contract required"),
    ("REVOKE USAGE ON SCHEMA private FROM authenticated", "GPS reviewed private RPC invocation contract required"),
    ("GRANT EXECUTE ON FUNCTION private.start_live_location(uuid,integer) TO anon", "GPS reviewed private RPC invocation contract required"),
    ("GRANT EXECUTE ON FUNCTION private.stop_live_location(uuid) TO authenticated WITH GRANT OPTION", "GPS reviewed private RPC invocation contract required"),
    ("CREATE ROLE fixture_gps_helper NOLOGIN; GRANT EXECUTE ON FUNCTION private.my_active_live_locations() TO fixture_gps_helper; GRANT fixture_gps_helper TO anon WITH INHERIT FALSE", "GPS reviewed private RPC invocation contract required"),
    ("CREATE FUNCTION private.update_live_location(share text) RETURNS boolean LANGUAGE sql AS $fixture$SELECT true$fixture$", "GPS reviewed private RPC invocation contract required"),
    ("CREATE FUNCTION private.read_live_location(share text) RETURNS text LANGUAGE sql AS $fixture$SELECT share$fixture$", "GPS reviewed private RPC invocation contract required"),
    ("CREATE OR REPLACE FUNCTION public.stop_live_location(share uuid) RETURNS boolean LANGUAGE sql SET search_path='' AS $fixture$SELECT true$fixture$", "GPS reviewed public RPC wrappers required"),
    ("ALTER FUNCTION public.read_live_location(uuid) SECURITY DEFINER", "GPS reviewed public RPC wrappers required"),
    ("REVOKE EXECUTE ON FUNCTION public.start_live_location(uuid,integer) FROM authenticated", "GPS reviewed public RPC wrappers required"),
    ("GRANT EXECUTE ON FUNCTION public.update_live_location(uuid,double precision,double precision,double precision) TO anon", "GPS reviewed public RPC wrappers required"),
    ("GRANT EXECUTE ON FUNCTION public.stop_live_location(uuid) TO authenticated WITH GRANT OPTION", "GPS reviewed public RPC wrappers required"),
    ("CREATE FUNCTION public.stop_live_location(share text) RETURNS boolean LANGUAGE sql AS $fixture$SELECT true$fixture$", "GPS reviewed public RPC wrappers required"),
    ("CREATE ROLE fixture_gps_helper NOLOGIN; GRANT EXECUTE ON FUNCTION public.read_live_location(uuid) TO fixture_gps_helper; GRANT fixture_gps_helper TO anon WITH INHERIT FALSE", "GPS reviewed public RPC wrappers required"),
    ("ALTER FUNCTION private.purge_expired_live_locations() SECURITY DEFINER", "GPS reviewed maintenance purge required"),
    ("ALTER FUNCTION private.purge_expired_live_locations() RESET search_path", "GPS reviewed maintenance purge required"),
    ("GRANT EXECUTE ON FUNCTION private.purge_expired_live_locations() TO authenticated", "GPS reviewed maintenance purge required"),
    ("CREATE VIEW public.fixture_gps_export AS SELECT latitude FROM public.live_location_shares", "GPS dependent views must be reviewed first"),
    ("CREATE MATERIALIZED VIEW public.fixture_gps_export AS SELECT latitude FROM public.live_location_shares", "GPS dependent views must be reviewed first"),
    ("CREATE PUBLICATION fixture_gps_export FOR TABLE public.live_location_shares", "GPS publication must be removed first"),
    ("CREATE PUBLICATION fixture_gps_export FOR ALL TABLES", "GPS publication must be removed first"),
    ("CREATE OR REPLACE FUNCTION private.approximate_location_1km(p_lat double precision,p_lon double precision) RETURNS TABLE(latitude double precision,longitude double precision) LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $fixture$BEGIN RETURN QUERY SELECT p_lat,p_lon; END;$fixture$", "GPS reviewed quantizer required"),
    ("ALTER FUNCTION private.approximate_location_1km(double precision,double precision) VOLATILE", "GPS reviewed quantizer required"),
    ("GRANT EXECUTE ON FUNCTION private.approximate_location_1km(double precision,double precision) TO authenticated", "GPS reviewed quantizer required"),
    ("CREATE ROLE fixture_gps_helper NOLOGIN; GRANT EXECUTE ON FUNCTION private.approximate_location_1km(double precision,double precision) TO fixture_gps_helper; GRANT fixture_gps_helper TO anon WITH INHERIT FALSE", "GPS reviewed quantizer required"),
    ("CREATE FUNCTION private.fixture_gps_shadow() RETURNS trigger LANGUAGE plpgsql AS $fixture$BEGIN RETURN OLD; END;$fixture$; CREATE TRIGGER fixture_gps_shadow BEFORE UPDATE ON public.live_location_shares FOR EACH ROW EXECUTE FUNCTION private.fixture_gps_shadow()", "GPS share triggers and rewrite rules must be reviewed first"),
    ("CREATE FUNCTION private.fixture_gps_shadow() RETURNS trigger LANGUAGE plpgsql AS $fixture$BEGIN RETURN OLD; END;$fixture$; CREATE TRIGGER fixture_gps_shadow BEFORE UPDATE ON public.live_location_shares FOR EACH ROW EXECUTE FUNCTION private.fixture_gps_shadow(); ALTER TABLE public.live_location_shares DISABLE TRIGGER fixture_gps_shadow", "GPS share triggers and rewrite rules must be reviewed first"),
    ("CREATE RULE fixture_gps_keep AS ON UPDATE TO public.live_location_shares DO INSTEAD NOTHING", "GPS share triggers and rewrite rules must be reviewed first"),
    ("CREATE RULE fixture_gps_keep AS ON DELETE TO public.live_location_shares DO INSTEAD NOTHING", "GPS share triggers and rewrite rules must be reviewed first"),
    ("ALTER TABLE public.live_location_shares DROP CONSTRAINT live_location_shares_sender_id_fkey", "GPS reviewed account foreign keys and cascade triggers required"),
    ("ALTER TABLE public.live_location_shares DROP CONSTRAINT live_location_shares_recipient_id_fkey, ADD CONSTRAINT live_location_shares_recipient_id_fkey FOREIGN KEY(recipient_id) REFERENCES auth.users(id)", "GPS reviewed account foreign keys and cascade triggers required"),
    ("ALTER TABLE public.live_location_shares DROP CONSTRAINT live_location_shares_recipient_id_fkey, ADD CONSTRAINT live_location_shares_recipient_id_fkey FOREIGN KEY(recipient_id) REFERENCES auth.users(id) ON DELETE CASCADE NOT VALID", "GPS reviewed account foreign keys and cascade triggers required"),
    ("ALTER TABLE public.live_location_shares DROP CONSTRAINT live_location_shares_sender_id_fkey, ADD CONSTRAINT live_location_shares_sender_id_fkey FOREIGN KEY(sender_id) REFERENCES auth.users(id) ON DELETE CASCADE DEFERRABLE", "GPS reviewed account foreign keys and cascade triggers required"),
    ("ALTER TABLE auth.users DISABLE TRIGGER ALL", "GPS reviewed account foreign keys and cascade triggers required"),
    ("DO $fixture$DECLARE hook name; BEGIN SELECT t.tgname INTO STRICT hook FROM pg_trigger t JOIN pg_constraint c ON c.oid=t.tgconstraint WHERE c.conrelid='public.live_location_shares'::regclass AND c.conname='live_location_shares_sender_id_fkey' AND t.tgrelid=c.conrelid AND t.tgtype=5; EXECUTE format('ALTER TABLE public.live_location_shares DISABLE TRIGGER %I',hook); END;$fixture$", "GPS reviewed account foreign keys and cascade triggers required"),
    ("ALTER TABLE public.live_location_shares DISABLE ROW LEVEL SECURITY", "GPS RLS required"),
    ("GRANT SELECT(latitude) ON public.live_location_shares TO authenticated", "GPS direct ACL must be repaired first"),
    ("CREATE ROLE fixture_gps_reader NOLOGIN; GRANT SELECT(latitude) ON public.live_location_shares TO fixture_gps_reader; GRANT fixture_gps_reader TO authenticated WITH INHERIT FALSE", "GPS elevated app role membership must be removed first"),
    ("CREATE ROLE fixture_gps_bypass NOLOGIN BYPASSRLS; GRANT fixture_gps_bypass TO anon WITH INHERIT FALSE", "GPS elevated app role membership must be removed first"),
):
    rejected = subprocess.run(PSQL + ["-c", "BEGIN; " + ddl, "-f", str(candidate)],
                              capture_output=True, text=True, timeout=15)
    assert rejected.returncode != 0 and reason in rejected.stderr, rejected.stderr
    assert sql(catalog) == original
    assert sql(functions) == original_functions
    assert sql(authority_catalog) == original_authorities
    assert sql(account_catalog) == original_accounts
    assert sql("SELECT NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='fixture_gps_authority')") == "t"
    assert sql("SELECT relrowsecurity FROM pg_class WHERE oid='public.live_location_shares'::regclass") == "t"
    assert sql("SELECT has_any_column_privilege('authenticated','public.live_location_shares','SELECT')") == "f"
assert sql("SELECT NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='fixture_gps_owner')") == "t"
assert sql("SELECT pg_get_userbyid(relowner)=current_user FROM pg_class WHERE oid='public.live_location_shares'::regclass") == "t"
assert sql("SELECT pg_get_userbyid(proowner)=current_user FROM pg_proc WHERE oid='private.update_live_location(uuid,double precision,double precision,double precision)'::regprocedure") == "t"
assert sql("SELECT to_regprocedure('private.fixture_gps_shadow()') IS NULL") == "t"
assert sql("SELECT NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.live_location_shares'::regclass AND NOT tgisinternal)") == "t"
assert sql("SELECT NOT EXISTS(SELECT 1 FROM pg_rewrite WHERE ev_class='public.live_location_shares'::regclass)") == "t"
assert sql("SELECT to_regprocedure('private.fixture_noop_block()') IS NULL") == "t"
assert sql("SELECT to_regprocedure('private.fixture_gps_authority_hook()') IS NULL") == "t"
assert sql("SELECT to_regclass('public.fixture_gps_extra_binding') IS NULL") == "t"
assert sql("SELECT to_regprocedure('public.stop_live_location(text)') IS NULL") == "t"
assert sql("SELECT to_regprocedure('private.update_live_location(text)') IS NULL AND to_regprocedure('private.read_live_location(text)') IS NULL") == "t"
assert sql("SELECT has_schema_privilege('authenticated','private','USAGE')") == "t"
assert sql("SELECT NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='fixture_gps_helper')") == "t"
assert sql("SELECT to_regclass('public.fixture_gps_export') IS NULL") == "t"
assert sql("SELECT NOT EXISTS(SELECT 1 FROM pg_publication WHERE pubname='fixture_gps_export')") == "t"
assert sql("SELECT NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('fixture_gps_reader','fixture_gps_bypass'))") == "t"
print("PASS: precision migration rejects drifted guard/RPC/ACL/RLS/export/quantizer and elevated role membership/share trigger/rewrite configurations atomically")
print("PASS: precision migration rejects missing, non-cascading, unvalidated, deferrable or disabled account FK enforcement atomically")

# A partial old installation or unexpected overload must be rejected before
# column DDL, not silently adopted with old ownership or execute grants.
# Simulate a clean RPC namespace within a transaction on the disposable
# fixture, then introduce one conflicting routine at a time. On failure,
# the original installed definitions and ACL must be restored by rollback.
precision_routines = """SELECT string_agg(p.oid::text||':'||md5(pg_get_functiondef(p.oid))
 ||':'||p.proowner::text||':'||coalesce(p.proacl::text,''),',' ORDER BY p.oid)
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname IN ('public','private') AND p.proname IN
 ('set_live_location_precision','update_live_location_v2','read_live_location_v2','write_live_location_fix')"""
installed_routines = sql(precision_routines)
assert installed_routines
drop_routines = """
DROP FUNCTION public.set_live_location_precision(uuid,boolean,bigint);
DROP FUNCTION public.update_live_location_v2(uuid,double precision,double precision,double precision,bigint);
DROP FUNCTION public.read_live_location_v2(uuid);
DROP FUNCTION private.set_live_location_precision(uuid,boolean,bigint);
DROP FUNCTION private.read_live_location_v2(uuid);
DROP FUNCTION private.update_live_location_v2(uuid,double precision,double precision,double precision,bigint);
DROP FUNCTION private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint);
"""
conflicts = (
    "",  # an attempted repeat installation
    drop_routines + "CREATE FUNCTION public.read_live_location_v2(share text) RETURNS text LANGUAGE sql AS $fixture$SELECT share$fixture$",
    drop_routines + "CREATE FUNCTION private.set_live_location_precision(share uuid,precise boolean,expected_revision bigint) RETURNS boolean LANGUAGE sql AS $fixture$SELECT true$fixture$",
    drop_routines + "CREATE FUNCTION public.update_live_location_v2(share uuid) RETURNS boolean LANGUAGE sql AS $fixture$SELECT true$fixture$",
    drop_routines + "CREATE FUNCTION private.write_live_location_fix() RETURNS boolean LANGUAGE sql AS $fixture$SELECT true$fixture$",
)
for conflict in conflicts:
    rejected = subprocess.run(PSQL + ["-c", "BEGIN; " + (conflict or "SELECT 1"), "-f", str(candidate)],
                              capture_output=True, text=True, timeout=15)
    assert rejected.returncode != 0 and "GPS precision RPC namespace must be clean before first install" in rejected.stderr, rejected.stderr
    assert sql(precision_routines) == installed_routines
    assert sql(catalog) == original and sql(functions) == original_functions
assert sql("SELECT to_regprocedure('public.read_live_location_v2(text)') IS NULL AND to_regprocedure('public.update_live_location_v2(uuid)') IS NULL") == "t"
print("PASS: precision migration rejects repeat/partial/overloaded RPC installations atomically")

# Exercise the postflight from a clean precision namespace. Default privileges
# can grant new functions to a third-party role even after direct revocations.
# NOINHERIT does not eliminate the membership path. Neither an anonymous
# EXECUTE path nor a client-reachable grant option may survive installation.
# All fixture DDL is rolled back on the expected error before COMMIT.
legacy_routine = """SELECT md5(pg_get_functiondef(p.oid))||':'||coalesce(p.proacl::text,'')
 FROM pg_proc p WHERE p.oid=to_regprocedure('private.update_live_location(uuid,double precision,double precision,double precision)')"""
original_legacy = sql(legacy_routine)
# The empty-fix constraint is independent of the precision columns. Remove it
# explicitly in the simulated clean installation, and verify rollback restores it.
empty_fix_constraint = """SELECT pg_get_constraintdef(oid)||\':\'||convalidated::text
 FROM pg_constraint WHERE conrelid=\'public.live_location_shares\'::regclass
 AND conname=\'live_location_precision_empty_fix_time_check\'"""
original_empty_fix_constraint = sql(empty_fix_constraint)
assert original_empty_fix_constraint
for client, grant in (("anon", "EXECUTE"), ("authenticated", "EXECUTE WITH GRANT OPTION")):
    # SQL GRANT places WITH GRANT OPTION after TO, not after EXECUTE.
    option = " WITH GRANT OPTION" if grant.endswith("OPTION") else ""
    drift = (drop_routines + "ALTER TABLE public.live_location_shares "
             "DROP CONSTRAINT live_location_precision_empty_fix_time_check, "
             "DROP COLUMN precision_mode, DROP COLUMN precision_revision; "
             "CREATE ROLE fixture_gps_helper NOLOGIN; "
             f"GRANT fixture_gps_helper TO {client} WITH INHERIT FALSE; "
             "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS "
             f"TO fixture_gps_helper{option};")
    rejected = subprocess.run(PSQL + ["-c", "BEGIN; " + drift, "-f", str(candidate)],
                              capture_output=True, text=True, timeout=15)
    assert rejected.returncode != 0 and "GPS precision RPC owner or effective ACL mismatch" in rejected.stderr, rejected.stderr
    assert sql(precision_routines) == installed_routines
    assert sql(legacy_routine) == original_legacy
    assert sql(empty_fix_constraint) == original_empty_fix_constraint
    assert sql(catalog) == original and sql(functions) == original_functions
    assert sql("SELECT NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='fixture_gps_helper')") == "t"
print("PASS: precision migration rejects SET ROLE helper and inherited default RPC grant paths atomically")

drift = (drop_routines + "ALTER TABLE public.live_location_shares "
         "DROP CONSTRAINT live_location_precision_empty_fix_time_check, "
             "DROP COLUMN precision_mode, DROP COLUMN precision_revision; "
         "CREATE ROLE fixture_gps_helper NOLOGIN; "
         "GRANT fixture_gps_helper TO authenticated WITH INHERIT FALSE; "
         "ALTER DEFAULT PRIVILEGES IN SCHEMA private GRANT EXECUTE ON FUNCTIONS TO fixture_gps_helper;")
rejected = subprocess.run(PSQL + ["-c", "BEGIN; " + drift, "-f", str(candidate)],
                          capture_output=True, text=True, timeout=15)
assert rejected.returncode != 0 and "GPS precision internal writer ACL mismatch" in rejected.stderr, rejected.stderr
assert sql(precision_routines) == installed_routines
assert sql(legacy_routine) == original_legacy
assert sql(empty_fix_constraint) == original_empty_fix_constraint
assert sql(catalog) == original and sql(functions) == original_functions
assert sql("SELECT NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='fixture_gps_helper')") == "t"
print("PASS: internal GPS writer denies inherited default EXECUTE paths atomically")

for table in ("user_blocks", "premium_entitlements", "live_location_shares"):
    holder = subprocess.Popen(PSQL, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True)
    try:
        holder.stdin.write(f"BEGIN; LOCK TABLE public.{table} IN ROW EXCLUSIVE MODE; SELECT 'ready';\n")
        holder.stdin.flush()
        assert holder.stdout.readline().strip() == "ready"
        refused = subprocess.run(PSQL + ["-f", str(candidate)], capture_output=True,
                                 text=True, timeout=15)
        assert refused.returncode != 0 and "could not obtain lock" in refused.stderr, refused.stderr
    finally:
        if holder.poll() is None:
            holder.stdin.write("ROLLBACK;\n\\q\n")
            holder.stdin.flush()
            holder.wait(timeout=5)
    assert holder.returncode == 0
    assert sql(catalog) == original
    assert sql(authority_catalog) == original_authorities
print("PASS: precision migration refuses any busy authority or share table before DDL")

opt_out = f"SELECT public.set_live_location_precision('{SHARE}',false,1)"
legacy_write = f"SELECT public.update_live_location('{SHARE}',{LAT},{LON},5)"
precise_write = f"SELECT public.update_live_location_v2('{SHARE}',{LAT},{LON},5,1)"
race(opt_out, legacy_write, "approximate:rounded")
race(precise_write, opt_out, "approximate:empty")
print("Both real two-session precision downgrade races passed")


# A lock-only holder leaves the row version unchanged. The RPC must not
# accept a consent change or a GPS fix after waiting past the expiry.
def expires_while_locked(mode, operation):
    sql(f"UPDATE public.live_location_shares SET precision_mode='{mode}', precision_revision=1, "
        f"latitude=NULL,longitude=NULL,accuracy_m=NULL,updated_at=NULL,stopped_at=NULL, "
        f"expires_at=clock_timestamp()+interval '6 seconds' WHERE id='{SHARE}'")
    holder = subprocess.Popen(PSQL, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True)
    caller = None
    try:
        holder.stdin.write(f"BEGIN; SELECT id FROM public.live_location_shares WHERE id='{SHARE}' FOR UPDATE; SELECT 'ready';\n")
        holder.stdin.flush()
        assert holder.stdout.readline().strip() == SHARE
        assert holder.stdout.readline().strip() == "ready"
        caller = rpc(operation, "gps_precision_expiry")
        await_state("gps_precision_expiry", "wait_event_type='Lock'", caller)
        assert sql(f"SELECT expires_at>clock_timestamp() FROM public.live_location_shares WHERE id='{SHARE}'") == "t", "RPC must start before expiry"
        sql(f"SELECT pg_sleep(greatest(0,extract(epoch from expires_at-clock_timestamp())+0.2)::double precision) FROM public.live_location_shares WHERE id='{SHARE}'")
        holder.stdin.write("COMMIT;\n\\q\n")
        holder.stdin.flush()
        holder.wait(timeout=5)
        out, err = caller.communicate(timeout=10)
        assert caller.returncode == 0, err
        assert "f" in out.splitlines(), (out, err)
        assert sql(f"SELECT precision_mode='{mode}' AND precision_revision=1 AND latitude IS NULL AND longitude IS NULL AND accuracy_m IS NULL FROM public.live_location_shares WHERE id='{SHARE}'") == "t"
    finally:
        for proc in (caller, holder):
            if proc is not None and proc.poll() is None:
                proc.kill()
                proc.communicate()

expires_while_locked("approximate", f"SELECT public.set_live_location_precision('{SHARE}',true,1)")
expires_while_locked("precise", opt_out)
expires_while_locked("precise", precise_write)
print("PASS: lock-only waits beyond expiry deny both consent changes and precise GPS writes")
