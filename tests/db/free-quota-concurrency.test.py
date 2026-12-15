"""Disposable READ COMMITTED quota concurrency tests; never use a hosted DB."""
import os
from pathlib import Path
import subprocess
import time

assert os.environ.get("PGHOST") == "127.0.0.1", "Local CI only"
assert os.environ.get("PGDATABASE") == "zazimo_quota_test", "Fixture DB only"
assert os.environ.get("PGUSER") == "postgres", "Fixture role only"
BASE = ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"]
ENV = dict(os.environ, PGOPTIONS="-c statement_timeout=15000 -c lock_timeout=12000")

def sql(query):
    return subprocess.run(BASE, input=query, text=True, capture_output=True,
                          env=ENV, check=True, timeout=20).stdout.strip()

def session(name):
    return subprocess.Popen(BASE + ["-f", "-"], stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, env=dict(ENV, PGAPPNAME=name))

def send(proc, query):
    proc.stdin.write(query + "\n")
    proc.stdin.flush()

def wait_for(query):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if sql(query) == "t":
            return
        time.sleep(0.1)
    raise AssertionError("Expected advisory lock state was not observed")

def lock_state(name, granted):
    return ("SELECT EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a "
            "ON a.pid=l.pid WHERE l.locktype='advisory' AND a.application_name="
            f"'{name}' AND l.granted={'true' if granted else 'false'});")

def finish(proc):
    proc.stdin.close()
    proc.stdin = None
    stdout, stderr = proc.communicate(timeout=20)
    return proc.returncode, stdout, stderr

fixture = Path(__file__).with_name("free-quota-guards.test.sql").read_text()
setup, marker, _ = fixture.partition("\nDO $$\nDECLARE u uuid")
assert marker and setup.endswith("END $$;"), "Unexpected fixture layout"
# Reuse the exact checked-in trigger bodies and fresh database guard. Commit
# only the disposable schema so two independent sessions can see it.
sql(setup + "\nCOMMIT;")

def uid(n):
    return f"private.fixture_id({n})"

def insert(kind, user, target):
    if kind == "contact":
        return (f"INSERT INTO public.direct_messages(sender_id,recipient_id,body) "
                f"VALUES({uid(user)},{uid(target)},'fixture');")
    return (f"INSERT INTO public.profile_photo_likes(user_id,profile_id) "
            f"VALUES({uid(user)},{uid(target)});")

def auth(user):
    return f"SELECT set_config('request.jwt.claim.sub',{uid(user)}::text,true);"

def run_case(kind, user, rollback, same_target=False):
    table = "new_contact_log" if kind == "contact" else "photo_like_log"
    limit = ("Free: daily new contact limit reached" if kind == "contact"
             else "Free: daily photo like limit reached")
    sql("BEGIN;" + auth(user) + "".join(insert(kind, user, i) for i in range(10,14)) + "COMMIT;")
    leader_name = f"quota_leader_{user}"
    follower_name = f"quota_follower_{user}"
    leader, follower = session(leader_name), None
    try:
        send(leader, "BEGIN ISOLATION LEVEL READ COMMITTED;" + auth(user) + insert(kind, user,14))
        wait_for(lock_state(leader_name, True))
        follower = session(follower_name)
        send(follower, "BEGIN ISOLATION LEVEL READ COMMITTED;" + auth(user)
             + insert(kind,user,14 if same_target else 15) + "COMMIT;")
        wait_for(lock_state(follower_name, False))
        send(leader, "ROLLBACK;" if rollback else "COMMIT;")
        rc, _, err = finish(leader)
        assert rc == 0, err
        rc, _, err = finish(follower)
        if rollback or same_target:
            assert rc == 0, err
        else:
            assert rc != 0 and limit in err, (rc, err)
        assert sql(f"SELECT count(*) FROM private.{table} WHERE user_id={uid(user)};") == "5"
        if kind == "contact":
            assert sql(f"SELECT count(*) FROM public.direct_messages WHERE sender_id={uid(user)};") == ("6" if same_target else "5")
        else:
            assert sql(f"SELECT count(*) FROM public.profile_photo_likes WHERE user_id={uid(user)};") == "5"
        print(f"PASS {kind}: leader {'rollback' if rollback else 'commit'}, same target={same_target}")
    finally:
        for proc in (leader, follower):
            if proc is not None and proc.poll() is None:
                proc.kill()
                proc.communicate()

for kind, user in (("contact",101), ("like",103)):
    run_case(kind,user,False)
    run_case(kind,user+1,True)
run_case("contact",105,False,True)
