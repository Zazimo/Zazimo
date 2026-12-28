#!/usr/bin/env bash
# No linked or hosted project: migrations only in a new temporary directory.
set -euo pipefail
umask 077
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD
repo="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
initialized=0
cleanup() {
  if [ "$initialized" = 1 ]; then (cd "$tmp" && supabase stop --no-backup >/dev/null 2>&1) || true; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
cd "$tmp"
supabase init
initialized=1
mkdir -p supabase/migrations
cp "$repo/tests/integration/event-cover-local-fixture.sql" supabase/migrations/20261215000000_fixture.sql
cp "$repo/supabase/drafts/event_cover_photos.sql" supabase/migrations/20261215000001_cover.sql
cp "$repo/supabase/drafts/event_cover_upload_gateway.sql" supabase/migrations/20261215000002_gateway.sql
cp "$repo/supabase/drafts/event_cover_read_gateway.sql" supabase/migrations/20261215000003_read_gateway.sql
# The fixture uses confirmed admin-created local identities and password login.
# No email delivery is exercised; avoid binding Mailpit's unused port 54324.
if ! supabase start -x studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor,mailpit >"$tmp/start.log" 2>&1; then
  echo 'Disposable Supabase startup failed; sanitized log tail:'
  tail -n 40 "$tmp/start.log" | sed -E 's/eyJ[A-Za-z0-9._-]+/[redacted-local-jwt]/g; s/sb_(secret|publishable)_[A-Za-z0-9_-]+/[redacted-local-key]/g'
  exit 1
fi
supabase status -o json >"$tmp/status.json"
cd "$repo"
ZAZIMO_LOCAL_COVER_STATUS="$tmp/status.json" deno test --allow-env=ZAZIMO_LOCAL_COVER_STATUS --allow-read="$tmp/status.json" --allow-net=127.0.0.1:54321 tests/integration/event-cover.local.mjs
