"""Two real PostgreSQL sessions; run only after the disposable GPS SQL fixture."""
import os
import subprocess
import tempfile
import time

A = "00000000-0000-4000-8000-000000000002"
B = "00000000-0000-4000-8000-000000000003"
FIXTURE_IDS = "'00000000-0000-4000-8000-000000000001','" + A + "','" + B + "'"
PSQL = ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"]


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def sql(query):
    return subprocess.check_output(PSQL + ["-c", query], text=True, timeout=15).strip()


def wait_for(predicate, label):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.05)
    raise AssertionError("Timed out: " + label)


def start(sender, recipient):
    return (
        "set local role authenticated;\n"
        f"select set_config('request.jwt.claim.sub','{sender}',true);\n"
        f"select public.start_live_location('{recipient}',15) as share_id \\gset\n"
        "select public.update_live_location(:'share_id',1,2,3);\n"
    )


def block(blocker, blocked):
    return f"insert into public.user_blocks(blocker_id,blocked_id) values('{blocker}','{blocked}');\n"


def race(first_sql, second_sql, expect_second_denial=False, *, row_lock=False, second_result=None, rollback_first=False, denial_message="Sharing unavailable", before_release=None):
    """Hold transaction 1 until transaction 2 is confirmed waiting for the expected lock."""
    first = second = None
    with tempfile.TemporaryFile(mode="w+t") as log:
        try:
            first = subprocess.Popen(
                ["stdbuf", "-oL"] + PSQL,
                stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT,
                text=True, env={**os.environ, "PGAPPNAME": "gps-fixture-first"},
            )
            first.stdin.write("begin;\nset local statement_timeout='20s';\n" + first_sql + "\\echo GPS_READY\n")
            first.stdin.flush()

            def ready():
                log.seek(0)
                data = log.read()
                require(first.poll() is None, "First transaction failed: " + data)
                return "GPS_READY" in data.splitlines()

            wait_for(ready, "first transaction ready")
            second = subprocess.Popen(
                PSQL, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, env={**os.environ, "PGAPPNAME": "gps-fixture-second"},
            )
            second.stdin.write("begin;\nset local statement_timeout='20s';\n" + second_sql + "commit;\n")
            second.stdin.flush()

            def waiting():
                require(second.poll() is None, "Second transaction finished before pair lock")
                lock_events = "('transactionid','tuple')" if row_lock else "('advisory')"
                return sql("select exists(select 1 from pg_stat_activity "
                           "where application_name='gps-fixture-second' "
                           "and wait_event_type='Lock' and wait_event in " + lock_events + ")") == "t"

            wait_for(waiting, "second transaction waiting for expected lock")
            if before_release is not None:
                before_release()
            first.stdin.write(("rollback;" if rollback_first else "commit;") + "\n\\q\n")
            first.stdin.flush()
            first.stdin.close()
            require(first.wait(timeout=10) == 0, "First transaction failed to finish")
            # Closing the input through communicate also lets psql exit after COMMIT.
            out, err = second.communicate(timeout=10)
            if expect_second_denial:
                require(second.returncode != 0 and denial_message in err,
                        "GPS start should fail: " + out + err)
            else:
                require(second.returncode == 0, "Concurrent GPS operation failed: " + out + err)
                if second_result is not None:
                    require(out.splitlines()[-1:] == [second_result],
                            "Unexpected concurrent RPC result: " + out + err)
        finally:
            for process in (second, first):
                if process is not None and process.poll() is None:
                    process.kill()
                    process.wait(timeout=5)


def verify_revoked():
    pair = f"((sender_id='{A}' and recipient_id='{B}') or (sender_id='{B}' and recipient_id='{A}'))"
    require(sql("select count(*)>0 and bool_and(stopped_at is not null and "
                "latitude is null and longitude is null and accuracy_m is null) "
                "from public.live_location_shares where " + pair) == "t",
            "Every existing pair grant must remain revoked")
    sql(f"delete from public.user_blocks where (blocker_id='{A}' and blocked_id='{B}') "
        f"or (blocker_id='{B}' and blocked_id='{A}')")
    require(sql("select not exists(select 1 from public.live_location_shares where "
                + pair + " and stopped_at is null)") == "t", "Unblock revived a grant")


def new_share():
    share = sql("begin; set local role authenticated; "
                f"set local request.jwt.claim.sub='{A}'; "
                f"select public.start_live_location('{B}',15); commit;")
    require(len(share) == 36 and all(c in "0123456789abcdef-" for c in share),
            "Expected fresh fixture share ID")
    return share


def mutate(share, operation):
    expression = (f"public.stop_live_location('{share}')" if operation == "stop"
                  else f"public.update_live_location('{share}',7,8,9)")
    return ("set local role authenticated;\n"
            f"select set_config('request.jwt.claim.sub','{A}',true);\n"
            f"select {expression};\n")


def verify_share_cleared(share):
    require(sql("select stopped_at is not null and latitude is null and longitude is null "
                f"and accuracy_m is null from public.live_location_shares where id='{share}'") == "t",
            "Late GPS update must not resurrect stopped coordinates")


def migration_lock_timeout():
    """An existing write lock must abort the complete migration, not hang deployment."""
    migration = "db/live-location-block-revocation-draft.sql"
    fingerprint = ("select md5(pg_get_functiondef('private.start_live_location(uuid,integer)'::regprocedure)"
                   " || pg_get_functiondef('private.my_active_live_locations()'::regprocedure)"
                   " || pg_get_functiondef('private.revoke_gps_on_block()'::regprocedure)"
                   " || (select pg_get_triggerdef(oid) from pg_trigger where tgname='revoke_gps_on_block'"
                   " and tgrelid='public.user_blocks'::regclass))")
    reviewed = sql(fingerprint)
    require(len(reviewed) == 32, "Missing migration fingerprint")
    # Deliberately drift an early DDL statement, only in the disposable fixture.
    # A failed migration must roll it back to this distinct pre-attempt state.
    sql("alter function private.start_live_location(uuid,integer) set search_path to pg_catalog")
    before = sql(fingerprint)
    require(before != reviewed, "Rollback sentinel did not change the function definition")
    holder = None
    with tempfile.TemporaryFile(mode="w+t") as log:
        try:
            holder = subprocess.Popen(
                ["stdbuf", "-oL"] + PSQL, stdin=subprocess.PIPE, stdout=log,
                stderr=subprocess.STDOUT, text=True)
            holder.stdin.write("begin;\nlock table public.user_blocks in access exclusive mode;\n\\echo GPS_READY\n")
            holder.stdin.flush()

            def ready():
                log.seek(0)
                data = log.read()
                require(holder.poll() is None, "Lock holder failed: " + data)
                return "GPS_READY" in data.splitlines()

            wait_for(ready, "migration lock holder ready")
            result = subprocess.run(PSQL + ["-f", migration], capture_output=True,
                                    text=True, timeout=12)
            require(result.returncode != 0 and "lock timeout" in result.stderr.lower(),
                    "Migration should fail on lock timeout: " + result.stdout + result.stderr)
        finally:
            if holder is not None and holder.poll() is None:
                holder.kill()
                holder.wait(timeout=5)
    require(sql(fingerprint) == before, "Failed migration changed installed definitions")
    subprocess.run(PSQL + ["-f", migration], check=True, timeout=20)
    require(sql(fingerprint) == reviewed, "Reapplying migration did not restore reviewed definitions")
    print("GPS migration lock timeout and safe reapply passed")


def verify_pair_isolation_guard():
    """Stale transaction snapshots cannot safely serialize GPS start and block."""
    pair = f"((sender_id='{A}' and recipient_id='{B}') or (sender_id='{B}' and recipient_id='{A}'))"
    before = sql("select count(*) from public.live_location_shares where " + pair)
    share = new_share()
    require(sql("begin; set local role authenticated; "
                f"set local request.jwt.claim.sub='{A}'; "
                f"select public.update_live_location('{share}',7,8,9); commit;") == "t",
            "Could not set control GPS fix")
    for isolation in ("repeatable read", "serializable"):
        for statement in (
            "set local role authenticated; "
            f"set local request.jwt.claim.sub='{A}'; "
            f"select public.start_live_location('{B}',15);",
            block(B, A),
        ):
            result = subprocess.run(
                PSQL + ["-c", f"begin isolation level {isolation}; " + statement + " commit;"],
                capture_output=True, text=True, timeout=15)
            require(result.returncode != 0 and
                    "GPS pair changes require READ COMMITTED semantics" in result.stderr,
                    f"{isolation}: unsafe pair operation not rejected: " + result.stdout + result.stderr)
            require(sql("select count(*) from public.live_location_shares where " + pair) == str(int(before) + 1),
                    "Rejected transaction created a GPS grant")
            require(sql(f"select not exists(select 1 from public.user_blocks where blocker_id='{B}' and blocked_id='{A}')") == "t",
                    "Rejected block transaction left a block")
            require(sql("select stopped_at is null and latitude=7 and longitude=8 and accuracy_m=9 "
                        f"from public.live_location_shares where id='{share}'") == "t",
                    "Rejected transaction mutated the control GPS fix")
    # PostgreSQL treats READ UNCOMMITTED as READ COMMITTED. Exercise the
    # supported alternative as well as the normal READ COMMITTED race suite.
    sql("begin isolation level read uncommitted; " + block(B, A) + " commit;")
    verify_share_cleared(share)
    verify_revoked()
    print("GPS pair isolation guard passed: unsupported snapshots rejected atomically")


def verify_wall_clock_decisions():
    """A transaction's old timestamp must not extend consent or entitlement."""
    share = new_share()
    # Perform all reads in the same transaction, across both actual boundaries.
    # Roll back fixture coordinate changes; never wait 15 real minutes.
    result = sql(f"""begin;
      update public.live_location_shares
      set latitude=7,longitude=8,accuracy_m=9,
          updated_at=clock_timestamp()-interval '118 seconds',
          expires_at=clock_timestamp()+interval '5 seconds'
      where id='{share}';
      set local role authenticated;
      set local request.jwt.claim.sub='{A}';
      select exists(select 1 from public.read_live_location('{share}') where latitude=7);
      select pg_sleep(2.2);
      select exists(select 1 from public.read_live_location('{share}') where latitude is null and longitude is null and accuracy_m is null);
      select exists(select 1 from public.my_active_live_locations() where share_id='{share}');
      select pg_sleep(3.2);
      select not exists(select 1 from public.read_live_location('{share}'));
      select not exists(select 1 from public.my_active_live_locations() where share_id='{share}');
      reset role;
      rollback;""")
    require(result.split().count("t")==5 and "f" not in result.split(),
            "Wall-clock stale/expiry boundaries failed: " + result)
    # A new grant's duration begins at its decision time, not an earlier
    # transaction timestamp. Keep exact Free duration and sender ACL.
    result = sql(f"""begin;
      select pg_sleep(0.3);
      set local role authenticated;
      set local request.jwt.claim.sub='{B}';
      select set_config('test.wall_clock_share',public.start_live_location('{A}',15)::text,true);
      reset role;
      select started_at>now() and expires_at-started_at=interval '15 minutes'
      from public.live_location_shares where id=current_setting('test.wall_clock_share')::uuid;
      rollback;""")
    require(result.splitlines()[-1:] == ["t"], "Grant duration backdated: " + result)
    # B is the Free fixture. Temporarily grant Premium, then start while a
    # canonical pair lock is held and release only after Premium expires.
    require(sql(f"select not exists(select 1 from public.premium_entitlements where user_id='{B}')")=="t",
            "Unexpected Premium fixture")
    before = sql(f"select count(*) from public.live_location_shares where sender_id='{B}'")
    sql(f"insert into public.premium_entitlements values('{B}',clock_timestamp()+interval '6 seconds')")
    try:
        lock = (f"select pg_advisory_xact_lock(hashtextextended('zazimo:gps:'||"
                f"least('{A}'::uuid,'{B}'::uuid)::text||':'||greatest('{A}'::uuid,'{B}'::uuid)::text,0));\n")
        start_long = ("set local role authenticated;\n"
                      f"set local request.jwt.claim.sub='{B}';\n"
                      f"select public.start_live_location('{A}',60);\n")
        def wait_premium_expiry():
            require(sql(f"select valid_until>clock_timestamp() from public.premium_entitlements where user_id='{B}'")=="t",
                    "Start must wait before Premium expiry")
            sql(f"select pg_sleep(greatest(0,extract(epoch from valid_until-clock_timestamp())+0.2)::double precision) from public.premium_entitlements where user_id='{B}'")
        race(lock, start_long, expect_second_denial=True, denial_message="Premium required",
             before_release=wait_premium_expiry)
        require(sql(f"select count(*) from public.live_location_shares where sender_id='{B}'")==before,
                "Expired Premium wait created a grant")
    finally:
        sql(f"delete from public.premium_entitlements where user_id='{B}'")
    sql(f"begin; set local role authenticated; set local request.jwt.claim.sub='{A}'; select public.stop_live_location('{share}'); commit;")
    print("PASS: real-time GPS stale/read/recovery expiry, exact duration and Premium expiry during pair-lock wait")


def main():
    require(os.environ.get("PGHOST") == "127.0.0.1"
            and os.environ.get("PGDATABASE") == "zazimo_gps_test"
            and os.environ.get("PGUSER") == "postgres",
            "Refusing to run outside the isolated CI database")
    require(sql("select current_database()='zazimo_gps_test' and current_user='postgres'") == "t",
            "Unexpected database identity")
    require(sql("select count(*)=3 and count(*) filter(where id in (" + FIXTURE_IDS
                + "))=3 from public.profiles") == "t", "Expected only synthetic fixture profiles")
    require(sql(f"select not exists(select 1 from public.user_blocks where blocker_id in ('{A}','{B}') "
                f"and blocked_id in ('{A}','{B}'))") == "t", "Unexpected fixture block")
    # Start holds pair lock, then block must wait, revoke and clear the new grant.
    race(start(A, B), block(B, A))
    verify_revoked()
    # Block holds pair lock, then a new start must wait and fail after the block commits.
    race(block(A, B), start(B, A), expect_second_denial=True)
    verify_revoked()
    # A late GPS sample waiting on a stop must recheck the stopped row after commit.
    share = new_share()
    race(mutate(share, "stop"), mutate(share, "update"), row_lock=True, second_result="f")
    verify_share_cleared(share)
    # A stop waiting on a GPS sample must erase the coordinates just written.
    share = new_share()
    race(mutate(share, "update"), mutate(share, "stop"), row_lock=True, second_result="t")
    verify_share_cleared(share)
    # A late GPS sample must also fail after a concurrent permanent block.
    share = new_share()
    race(block(B, A), mutate(share, "update"), row_lock=True, second_result="f")
    verify_share_cleared(share)
    verify_revoked()
    # Aborted starts and blocks must not leave a grant, revocation, or pair lock.
    pair = f"((sender_id='{A}' and recipient_id='{B}') or (sender_id='{B}' and recipient_id='{A}'))"
    before = sql("select count(*) from public.live_location_shares where " + pair)
    race(start(A, B), block(B, A), rollback_first=True)
    require(sql("select count(*) from public.live_location_shares where " + pair) == before,
            "Rolled-back start left a grant")
    verify_revoked()
    race(block(A, B), start(B, A), rollback_first=True, second_result="t")
    share = sql("select id from public.live_location_shares where " + pair +
                " and stopped_at is null and sender_id='" + B + "' and latitude=1 and longitude=2")
    require(len(share) == 36, "Rolled-back block prevented a valid new grant")
    require(sql("begin; set local role authenticated; "
                f"set local request.jwt.claim.sub='{B}'; "
                f"select public.stop_live_location('{share}'); commit;") == "t",
            "Fixture grant could not be stopped")
    verify_share_cleared(share)
    # A GPS update waiting on a block must proceed if the block is rolled back.
    share = new_share()
    race(block(B, A), mutate(share, "update"), row_lock=True, rollback_first=True, second_result="t")
    require(sql("select stopped_at is null and latitude=7 and longitude=8 and accuracy_m=9 "
                f"from public.live_location_shares where id='{share}'") == "t",
            "Aborted block revoked an existing grant")
    require(sql("begin; set local role authenticated; "
                f"set local request.jwt.claim.sub='{A}'; "
                f"select public.stop_live_location('{share}'); commit;") == "t",
            "Fixture grant could not be stopped")
    verify_share_cleared(share)
    verify_revoked()
    print("GPS concurrent rollback of start and block passed")
    # Cron's invoker-only purge can race an explicit stop of an expired grant.
    # A committed delete must not resurrect the row, while an aborted purge
    # must allow the waiting stop to clear the coordinates. Preserve a live
    # control grant across both races.
    control = new_share()
    for rollback_purge in (False, True):
        expired = new_share()
        sql("update public.live_location_shares set expires_at=now()-interval '1 second', "
            f"latitude=1,longitude=2,accuracy_m=3 where id='{expired}'")
        race("select private.purge_expired_live_locations();\n",
             mutate(expired, "stop"), row_lock=True,
             rollback_first=rollback_purge, second_result="t" if rollback_purge else "f")
        if rollback_purge:
            verify_share_cleared(expired)
        else:
            require(sql(f"select not exists(select 1 from public.live_location_shares where id='{expired}')") == "t",
                    "Concurrent stop resurrected a purged grant")
        require(sql(f"select stopped_at is null and expires_at>now() from public.live_location_shares where id='{control}'") == "t",
                "Purge removed or stopped a live control grant")
    require(sql("begin; set local role authenticated; "
                f"set local request.jwt.claim.sub='{A}'; "
                f"select public.stop_live_location('{control}'); commit;") == "t",
            "Live control grant could not be stopped")
    verify_share_cleared(control)
    print("GPS concurrent cron purge/stop commit and rollback passed")
    verify_pair_isolation_guard()
    verify_wall_clock_decisions()
    migration_lock_timeout()
    print("GPS concurrent start/block, block/start, stop/update, update/stop and block/update passed (real PostgreSQL sessions)")


if __name__ == "__main__":
    main()
