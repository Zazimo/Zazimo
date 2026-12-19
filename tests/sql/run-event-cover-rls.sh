#!/usr/bin/env bash
# Synthetic PostgreSQL fixture only. No Supabase credentials, ports, or external database access.
set -euo pipefail
cd "$(dirname "$0")/../.."
# CI uses a GitHub Actions-managed disposable service; local runs still
# create their own isolated container. Never accept a database URL.
owns_container=false
if [[ -n "${ZAZIMO_COVER_CI_CONTAINER:-}" ]]; then
  [[ "${GITHUB_ACTIONS:-}" == true && "$ZAZIMO_COVER_CI_CONTAINER" =~ ^[0-9a-f]{64}$ ]] || { echo 'Invalid CI service container' >&2; exit 1; }
  cid="$ZAZIMO_COVER_CI_CONTAINER"
  [[ "$(docker inspect --format '{{.Config.Image}}' "$cid")" == postgres:17 ]] || { echo 'Unexpected CI service image' >&2; exit 1; }
  docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$cid" | grep -Fxq 'POSTGRES_DB=zazimo_cover_ci' || { echo 'Unexpected CI service database' >&2; exit 1; }
else
  cid="$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=zazimo_cover_ci postgres:17)"
  owns_container=true
fi
cleanup() {
  if [[ -n "${quota_dir:-}" ]]; then rm -rf -- "$quota_dir"; fi
  if [[ "$owns_container" == true ]]; then docker rm -f "$cid" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
ready=false
for attempt in $(seq 1 40); do
  if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres -d zazimo_cover_ci >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then echo "Disposable PostgreSQL failed to start" >&2; exit 1; fi
# Deliberately hold the policy target in a second session. Each migration must
# fail with lock_timeout and roll back all changes before a normal application.
sql() {
  docker exec "$cid" psql -X -qAt -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 -c "$1"
}
expect_atomic_lock_failure() {
  local migration="$1" rollback_check="$2" locker ready_lock=false output
  sql "set application_name='cover_migration_lock_fixture'; begin; lock table storage.objects in access exclusive mode; select pg_sleep(60);" >/dev/null 2>&1 &
  locker=$!
  for _ in $(seq 1 40); do
    if [[ "$(sql "select exists(select 1 from pg_locks l join pg_stat_activity a on a.pid=l.pid where a.application_name='cover_migration_lock_fixture' and l.relation='storage.objects'::regclass and l.mode='AccessExclusiveLock' and l.granted);")" == t ]]; then
      ready_lock=true; break
    fi
    sleep 0.1
  done
  if [[ "$ready_lock" != true ]]; then echo "Fixture lock was not acquired" >&2; exit 1; fi
  if output="$(docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 <"$migration" 2>&1)"; then
    echo "Migration unexpectedly succeeded under a conflicting lock: $migration" >&2; exit 1
  fi
  sql "select pg_terminate_backend(pid) from pg_stat_activity where application_name='cover_migration_lock_fixture' and datname=current_database();" >/dev/null
  wait "$locker" || true
  if [[ "$output" != *"canceling statement due to lock timeout"* ]]; then
    echo "Expected lock timeout for $migration; got: $output" >&2; exit 1
  fi
  if [[ "$(sql "$rollback_check")" != t ]]; then echo "Incomplete rollback: $migration" >&2; exit 1; fi
  echo "Lock timeout and atomic rollback verified: $migration"
}
# Refuse to touch any pre-existing auth/storage schema or application fixture.
[[ "$(sql "select current_database()='zazimo_cover_ci' and to_regnamespace('auth') is null and to_regnamespace('storage') is null and to_regclass('public.events') is null;")" == t ]] || { echo 'Nonempty or wrong fixture database' >&2; exit 1; }
docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 <tests/sql/event-cover-fixture.sql
expect_atomic_lock_failure supabase/drafts/event_cover_photos.sql "select to_regclass('public.event_cover_photos') is null and not exists(select 1 from storage.buckets where id='event-cover-photos');"
cat supabase/drafts/event_cover_photos.sql tests/sql/event-cover-rls.sql |
  docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1

bash tests/sql/event-cover-races.sh "$cid"

docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 <tests/sql/event-cover-gateway-fixture.sql
expect_atomic_lock_failure supabase/drafts/event_cover_upload_gateway.sql "select to_regclass('private.event_cover_upload_limits') is null and not exists(select 1 from pg_policies where schemaname='storage' and policyname='event_cover_gateway_upload_only');"
cat supabase/drafts/event_cover_upload_gateway.sql tests/sql/event-cover-gateway.sql |
  docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1

expect_atomic_lock_failure supabase/drafts/event_cover_read_gateway.sql "select to_regclass('private.event_cover_read_limits') is null and not exists(select 1 from pg_policies where schemaname='storage' and policyname='event_cover_viewer_read_gateway');"
cat supabase/drafts/event_cover_read_gateway.sql tests/sql/event-cover-read-gateway.sql |
  docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1

# Separate sessions competing for the last available reservation.
docker exec "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 -c   "update private.event_cover_read_limits set window_started_at=clock_timestamp(),attempt_count=119 where user_id='00000000-0000-4000-8000-000000000001';" >/dev/null
quota_dir="$(mktemp -d)"
# cleanup trap also removes quota_dir; Actions owns service lifetime.
reserve_last() {
  docker exec "$cid" psql -X -qAt -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 -c     "set role service_role; select public.reserve_event_cover_read('00000000-0000-4000-8000-000000000001');"
}
reserve_last >"$quota_dir/a" & pid_a=$!
reserve_last >"$quota_dir/b" & pid_b=$!
wait "$pid_a"
wait "$pid_b"
if [[ "$(sort "$quota_dir/a" "$quota_dir/b" | tr '\n' ' ')" != 'f t ' ]]; then
  echo 'Concurrent last-slot reservation did not admit exactly one caller' >&2
  exit 1
fi
echo 'Concurrent cover read quota assertion passed'

# Upload quota has two independently binding windows. Race the final slot in
# each window using distinct database sessions; the losing request must not
# increment either counter or reserve an object path.
upload_a='00000000-0000-4000-8000-000000000001'
upload_b='00000000-0000-4000-8000-000000000002'
event_a='10000000-0000-4000-8000-000000000001'
event_b='10000000-0000-4000-8000-000000000004'
# The orphan test already deleted event 003. Create a fresh independent event.
sql "insert into public.events(id,organizer_id,group_id) values('$event_b','$upload_b',null);" >/dev/null
reserve_upload() {
  docker exec "$cid" psql -X -qAt -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 -c "set role service_role; select public.reserve_event_cover_upload('$upload_a','$event_a') is not null;"
}
check_upload_race() {
  local burst="$1" daily="$2" label="$3" actual
  sql "insert into private.event_cover_upload_limits(user_id,burst_started_at,burst_count,day_started_at,day_count) values('$upload_a',clock_timestamp(),$burst,clock_timestamp(),$daily) on conflict(user_id) do update set burst_started_at=excluded.burst_started_at,burst_count=excluded.burst_count,day_started_at=excluded.day_started_at,day_count=excluded.day_count;" >/dev/null
  reserve_upload >"$quota_dir/upload-a" & pid_a=$!
  reserve_upload >"$quota_dir/upload-b" & pid_b=$!
  wait "$pid_a"
  wait "$pid_b"
  if [[ "$(sort "$quota_dir/upload-a" "$quota_dir/upload-b" | tr '\n' ' ')" != 'f t ' ]]; then
    echo "Concurrent upload $label quota did not admit exactly one caller" >&2
    exit 1
  fi
  actual="$(sql "select burst_count||':'||day_count from private.event_cover_upload_limits where user_id='$upload_a';")"
  [[ "$actual" == "$((burst+1)):$((daily+1))" ]] || { echo "Incorrect upload counters after $label contention" >&2; exit 1; }
  echo "Concurrent upload $label quota assertion passed"
}
check_upload_race 4 10 burst
check_upload_race 1 19 daily
[[ "$(sql "set role service_role; select public.reserve_event_cover_upload('$upload_b','$event_b') is not null;")" == t ]] || { echo 'Independent uploader denied by another account quota' >&2; exit 1; }

# An upload may wait on the quota row after its first ownership check.
# A concurrent committed ownership/scope change must deny the old caller,
# while the already reserved expensive-work attempt is still counted.
check_upload_authorization_wait() {
  local mutation="$1" restore="$2" label="$3" holder caller ready=false locked=false result
  sql "update private.event_cover_upload_limits set burst_started_at=clock_timestamp(),burst_count=1,day_started_at=clock_timestamp(),day_count=1 where user_id='$upload_a';" >/dev/null
  mkfifo "$quota_dir/auth-$label.in"
  docker exec -i "$cid" psql -X -qAt -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 <"$quota_dir/auth-$label.in" >"$quota_dir/auth-$label.holder" 2>&1 &
  holder=$!
  exec 3>"$quota_dir/auth-$label.in"
  printf '%s\n' "begin; select user_id from private.event_cover_upload_limits where user_id='$upload_a' for update; update public.events set $mutation where id='$event_a'; select 'ready';" >&3
  for _ in $(seq 1 50); do
    if grep -qx ready "$quota_dir/auth-$label.holder"; then ready=true; break; fi
    sleep .1
  done
  [[ "$ready" == true ]] || { cat "$quota_dir/auth-$label.holder" >&2; exit 1; }
  docker exec -e PGAPPNAME=cover-upload-authorization-wait "$cid" psql -X -qAt -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 -c "set lock_timeout='15s'; set role service_role; select public.reserve_event_cover_upload('$upload_a','$event_a') is not null;" >"$quota_dir/auth-$label.caller" 2>&1 &
  caller=$!
  for _ in $(seq 1 50); do
    if [[ "$(sql "select exists(select 1 from pg_stat_activity where application_name='cover-upload-authorization-wait' and wait_event_type='Lock');")" == t ]]; then locked=true; break; fi
    sleep .1
  done
  [[ "$locked" == true ]] || { cat "$quota_dir/auth-$label.caller" >&2; exit 1; }
  printf 'commit;\n\\q\n' >&3
  exec 3>&-
  wait "$holder" || { cat "$quota_dir/auth-$label.holder" >&2; exit 1; }
  wait "$caller" || { cat "$quota_dir/auth-$label.caller" >&2; exit 1; }
  result="$(cat "$quota_dir/auth-$label.caller")"
  [[ "$result" == f ]] || { echo "Stale upload authorization after $label change: $result" >&2; exit 1; }
  [[ "$(sql "select burst_count||':'||day_count from private.event_cover_upload_limits where user_id='$upload_a';")" == 2:2 ]] || { echo "Unexpected quota charge after $label change" >&2; exit 1; }
  sql "update public.events set $restore where id='$event_a';" >/dev/null
  echo "Concurrent cover upload rejects $label change during quota wait"
}
check_upload_authorization_wait "organizer_id='$upload_b'" "organizer_id='$upload_a'" ownership
check_upload_authorization_wait "group_id='20000000-0000-4000-8000-000000000001'" "group_id=null" group

# A full window expires while a caller is actually waiting for its row.
# Move the fixture's old start to the boundary only after observing the
# wait; the old pre-wait clock would reject these otherwise valid attempts.
check_quota_expiry_wait() {
  local table="$1" full="$2" expired="$3" call="$4" assertion="$5" label="$6"
  local holder caller ready=false locked=false
  sql "update private.$table set $full where user_id='$upload_a';" >/dev/null
  mkfifo "$quota_dir/time-$label.in"
  docker exec -i "$cid" psql -X -qAt -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 <"$quota_dir/time-$label.in" >"$quota_dir/time-$label.holder" 2>&1 &
  holder=$!
  exec 3>"$quota_dir/time-$label.in"
  printf '%s\n' "begin; select user_id from private.$table where user_id='$upload_a' for update; select 'ready';" >&3
  for _ in $(seq 1 50); do
    if grep -qx ready "$quota_dir/time-$label.holder"; then ready=true; break; fi
    sleep .1
  done
  [[ "$ready" == true ]] || { cat "$quota_dir/time-$label.holder" >&2; exit 1; }
  docker exec -e PGAPPNAME=cover-quota-expiry-wait "$cid" psql -X -qAt -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 -c "set lock_timeout='15s'; set role service_role; select $call;" >"$quota_dir/time-$label.caller" 2>&1 &
  caller=$!
  for _ in $(seq 1 50); do
    if [[ "$(sql "select exists(select 1 from pg_stat_activity where application_name='cover-quota-expiry-wait' and wait_event_type='Lock');")" == t ]]; then locked=true; break; fi
    sleep .1
  done
  [[ "$locked" == true ]] || { cat "$quota_dir/time-$label.caller" >&2; exit 1; }
  printf '%s\n' "update private.$table set $expired where user_id='$upload_a'; select clock_timestamp(); commit;" >&3
  printf '\\q\n' >&3
  exec 3>&-
  wait "$holder" || { cat "$quota_dir/time-$label.holder" >&2; exit 1; }
  wait "$caller" || { cat "$quota_dir/time-$label.caller" >&2; exit 1; }
  [[ "$(cat "$quota_dir/time-$label.caller")" == t ]] || { echo "Expired $label quota denied after lock wait" >&2; exit 1; }
  local release_at
  release_at="$(tail -n 1 "$quota_dir/time-$label.holder")"
  assertion="${assertion//\$release_at/$release_at}"
  [[ "$(sql "select ($assertion) from private.$table where user_id='$upload_a';")" == t ]] || { echo "Incorrect or backdated $label quota after lock wait" >&2; exit 1; }
  echo "Concurrent cover $label quota uses post-lock decision time"
}
check_quota_expiry_wait event_cover_read_limits \
  "window_started_at=clock_timestamp(),attempt_count=120" \
  "window_started_at=clock_timestamp()-interval '60 seconds'" \
  "public.reserve_event_cover_read('$upload_a')" \
  "attempt_count=1 and window_started_at>='\$release_at'::timestamptz" read
check_quota_expiry_wait event_cover_upload_limits \
  "burst_started_at=clock_timestamp(),burst_count=5,day_started_at=clock_timestamp(),day_count=20" \
  "burst_started_at=clock_timestamp()-interval '15 minutes',day_started_at=clock_timestamp()-interval '24 hours'" \
  "public.reserve_event_cover_upload('$upload_a','$event_a') is not null" \
  "burst_count=1 and day_count=1 and burst_started_at=day_started_at and burst_started_at>='\$release_at'::timestamptz" upload

# Both per-account ledgers must disappear when a synthetic account is deleted.
sql "delete from auth.users where id='$upload_a';" >/dev/null
[[ "$(sql "select not exists(select 1 from private.event_cover_read_limits where user_id='$upload_a') and not exists(select 1 from private.event_cover_upload_limits where user_id='$upload_a') and exists(select 1 from private.event_cover_read_limits where user_id='$upload_b') and exists(select 1 from private.event_cover_upload_limits where user_id='$upload_b');")" == t ]] || { echo 'Account quota cascade/isolation failed' >&2; exit 1; }
echo 'Both quota ledgers cascade on account deletion without affecting other accounts'
