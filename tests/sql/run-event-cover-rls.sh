#!/usr/bin/env bash
# Synthetic PostgreSQL fixture only. No Supabase credentials, ports, or external database access.
set -euo pipefail
cd "$(dirname "$0")/../.."
cid="$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=zazimo_cover_ci postgres:17-alpine)"
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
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
trap 'rm -rf -- "$quota_dir"; docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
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
