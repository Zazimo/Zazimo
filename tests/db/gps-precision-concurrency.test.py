"""Real PostgreSQL row-lock interleavings against the disposable precision fixture."""
import os
import subprocess
import time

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

opt_out = f"SELECT public.set_live_location_precision('{SHARE}',false,1)"
legacy_write = f"SELECT public.update_live_location('{SHARE}',{LAT},{LON},5)"
precise_write = f"SELECT public.update_live_location_v2('{SHARE}',{LAT},{LON},5,1)"
race(opt_out, legacy_write, "approximate:rounded")
race(precise_write, opt_out, "approximate:empty")
print("Both real two-session precision downgrade races passed")
