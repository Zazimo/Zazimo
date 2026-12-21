#!/usr/bin/env bash
# Run only a new disposable local stack, never a linked or hosted project.
set -euo pipefail
umask 077
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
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
cp "$repo/tests/integration/event-attachment-local-fixture.sql" supabase/migrations/20261221000000_fixture.sql
cp "$repo/supabase/drafts/event_attachment_canonical_insert.sql" supabase/migrations/20261221000001_policy.sql
if ! supabase start -x studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor >"$tmp/start.log" 2>&1; then
  echo 'Disposable Supabase startup failed; sanitized log tail:'
  tail -n 40 "$tmp/start.log" | sed -E 's/eyJ[A-Za-z0-9._-]+/[redacted-local-jwt]/g; s/sb_(secret|publishable)_[A-Za-z0-9_-]+/[redacted-local-key]/g'
  exit 1
fi
supabase status -o json >"$tmp/status.json"
cd "$repo"
ZAZIMO_LOCAL_ATTACHMENT_STATUS="$tmp/status.json" deno test --allow-env=ZAZIMO_LOCAL_ATTACHMENT_STATUS --allow-read="$tmp/status.json",supabase/drafts/event-attachment-upload --allow-net=127.0.0.1:54321 tests/integration/event-attachment.local.mjs
