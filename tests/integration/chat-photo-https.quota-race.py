"""Race two commands against one remaining photo slot on loopback CI only."""
import os
import subprocess
import time

assert os.environ.get("PGHOST") == "127.0.0.1" and os.environ.get("PGUSER") == "postgres"
assert os.environ["PGPORT"].isdigit()
db = "zazimo_conversation_test"
profile = "zazimo_profile_test"
owner = "11111111-1111-4111-8111-111111111111"
sender = "00000000-0000-4000-8000-000000000001"
target = "00000000-0000-4000-8000-000000000002"
free_sender = "00000000-0000-4000-8000-000000000003"


def session(name, app="quota_monitor"):
    assert name in (db, profile)
    return subprocess.Popen(
        ["psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1", "-d", name],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env={**os.environ, "PGAPPNAME": app, "PGOPTIONS": "-c statement_timeout=15000"},
        text=True,
    )


def read(name, query):
    with session(name) as process:
        out, err = process.communicate(query, timeout=18)
        assert process.returncode == 0, err
        return out.strip()


def race(name, kind, query, expected, rejection, final=None):
    assert read(name, expected) == "t", "Unexpected fixture counts before " + kind
    # Hold the last committed slot open, then prove the other writer really
    # waited for this transaction before allowing the first one to commit.
    with session(name, "quota_first") as first, session(name, "quota_second") as second:
        try:
            first.stdin.write("begin;\n" + query(1) + "\n\\echo ready\n")
            first.stdin.flush()
            while True:
                line = first.stdout.readline()
                assert line, first.stderr.read()
                if line.strip() == "ready":
                    break
            second.stdin.write("begin;\n" + query(2) + "\ncommit;\n")
            second.stdin.flush()
            deadline = time.monotonic() + 8
            # The competing profile client must wait while reserving, before
            # it can issue a Storage INSERT or encounter the unique name index.
            waiting = " and strpos(b.query,'reserve_profile_photo')>0" if name == profile else ""
            while read(name, f"""select exists (
              select from pg_stat_activity a join pg_stat_activity b
                on a.pid=any(pg_blocking_pids(b.pid))
              where a.application_name='quota_first' and b.application_name='quota_second'
                and a.datname=current_database() and b.datname=current_database()
                {waiting}
            );""") != "t":
                assert time.monotonic() < deadline and second.poll() is None, "Concurrent " + kind + " write did not wait"
                time.sleep(0.06)
            _, err = first.communicate("commit;\n", timeout=10)
            assert first.returncode == 0, err
            _, err = second.communicate(timeout=10)
            assert second.returncode != 0 and rejection in err, err
        finally:
            for process in (first, second):
                if process.poll() is None:
                    process.kill()
    assert read(name, final or expected.replace("=49", "=50")) == "t"
    print(kind + " concurrent requests verified with exact final count")


for kind, prefix in [("dm", "direct_messages"), ("event", "event_chat_messages")]:
    photos = "chat_photos" if kind == "dm" else "event_chat_photos"
    actor = "sender_id" if kind == "dm" else "author_id"
    owner_column = "author" if kind == "dm" else "author_id"

    def counts(user, n):
        return (f"select (select count(*)={n} from public.{prefix} where {actor}='{user}') and "
                f"(select count(*)={n} from public.{photos} where {owner_column}='{user}');")

    for user, cap in [(sender, 20), (free_sender, 5)]:
        race(db, f"{kind} limit {cap}",
             lambda _: f"select private.quota_ci_send('{kind}','{user}','{target}');",
             counts(user, cap-1), "chat_photo_limit", counts(user, cap))

    # A sixth photo sent while a downgrade is pending must wait for that
    # transaction. It must not be approved using a stale Premium snapshot.
    read(db, f"insert into public.premium_entitlements values ('{free_sender}',clock_timestamp()+interval '1 day');")
    race(db, kind + " downgrade",
         lambda i: (f"delete from public.premium_entitlements where user_id='{free_sender}';" if i == 1
                    else f"select private.quota_ci_send('{kind}','{free_sender}','{target}');"),
         counts(free_sender, 5), "chat_photo_limit", counts(free_sender, 5))

race(profile, "profile",
     lambda _: rf"""set local role authenticated;
       select set_config('request.jwt.claim.sub','{owner}',true);
       select public.reserve_profile_photo() as reserved_path \gset
       insert into storage.objects(bucket_id,name) values('avatars',:'reserved_path');""",
     "select count(*)=49 from storage.objects;", "profile_photo_limit")
