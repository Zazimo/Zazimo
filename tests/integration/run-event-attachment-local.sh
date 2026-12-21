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

# The baseline direct-route test above must still pass before the stricter
# overlay is installed. Provision a different proof on every disposable run.
digest="$(python3 - "$tmp/status.json" <<'PY'
import hashlib, json, pathlib, secrets, sys
p = pathlib.Path(sys.argv[1])
cfg = json.loads(p.read_text())
if cfg["API_URL"] not in ("http://127.0.0.1:54321", "http://localhost:54321"):
    raise SystemExit("Local API required")
cfg["PHOTO_GATE"] = secrets.token_hex(32)
p.write_text(json.dumps(cfg))
print(hashlib.sha256(cfg["PHOTO_GATE"].encode("ascii")).hexdigest())
PY
)"
# Pin the DB endpoint to the default local CLI port. Require our test-only
# fixture policy before applying any changes to the loopback database.
local_psql=(psql -X -w -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1)
test "$(PGPASSWORD=postgres "${local_psql[@]}" -qAt -c "select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname='local_deliberately_permissive_test'")" = 1
PGPASSWORD=postgres "${local_psql[@]}" -v photo_gate_digest="$digest" -f supabase/drafts/event-attachment-upload/photo-gate.sql
PGPASSWORD=postgres "${local_psql[@]}" -f tests/integration/event-chat-photo-fixture.sql
case "${ZAZIMO_CHAT_TEST_MODE:-legacy}" in
  signed)
    PGPASSWORD=postgres "${local_psql[@]}" -f tests/integration/chat-photo-host-fixture.sql
    PGPASSWORD=postgres "${local_psql[@]}" -f supabase/chat-photos/install.sql
    # Fresh key only in the isolated database and the mode-0600 status file.
    # No key in a shell argument, migration, workflow log or browser context.
    PGPASSWORD=postgres "${local_psql[@]}" -qAt -c "insert into private.event_chat_photo_writer(signing_key)
      values(extensions.gen_random_bytes(32)) returning encode(signing_key,'hex')" |
      python3 -c 'import json,pathlib,re,sys
p=pathlib.Path(sys.argv[1])
cfg=json.loads(p.read_text())
key=sys.stdin.read().strip()
assert re.fullmatch("[0-9a-f]{64}",key) and key!=cfg["PHOTO_GATE"]
cfg["CHAT_SIGNING_KEY"]=key
p.write_text(json.dumps(cfg))' "$tmp/status.json"
    ;;
  legacy)
    PGPASSWORD=postgres "${local_psql[@]}" -v photo_gate_digest="$digest" -f supabase/drafts/event-attachment-upload/chat-photo.sql
    ;;
  *) exit 2 ;;
esac
ZAZIMO_LOCAL_ATTACHMENT_STATUS="$tmp/status.json" deno test --allow-env=ZAZIMO_LOCAL_ATTACHMENT_STATUS --allow-read="$tmp/status.json",supabase/drafts/event-attachment-upload --allow-run=node --allow-net=127.0.0.1:54321,127.0.0.1:54988 tests/integration/event-attachment-gateway.local.mjs
if [ "${ZAZIMO_CHAT_TEST_MODE:-legacy}" = signed ]; then
  PGPASSWORD=postgres "${local_psql[@]}" -f tests/integration/chat-photo-pause.sql
fi
