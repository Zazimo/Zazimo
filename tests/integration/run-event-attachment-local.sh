#!/usr/bin/env bash
# Run only a new disposable local stack, never a linked or hosted project.
set -euo pipefail
umask 077
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
repo="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
initialized=0
edge_id=""
cleanup() {
  if [ -n "$edge_id" ]; then docker rm -f "$edge_id" >/dev/null 2>&1 || true; fi
  if [ "$initialized" = 1 ]; then (cd "$tmp" && supabase stop --no-backup >/dev/null 2>&1) || true; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
if [[ "${ZAZIMO_CHAT_TEST_MODE:-legacy}" == signed && "${GITHUB_ACTIONS:-}" == true ]]; then
  (cd "$repo" && node --test tests/integration/chat-photo-https.reader.cjs tests/integration/chat-photo-https.reader.browser.cjs)
  bash "$repo/tests/integration/chat-photo-https.host.sh"
fi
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
    # Check the disposable host before installation. A repeated install must
    # fail the same read-only check after the new objects have been created.
    preflight() {
      PGPASSWORD=postgres "${local_psql[@]}" -qAt -F '|' -f supabase/chat-photos/preflight.sql
    }
    checks="$(preflight)"
    if ! grep -Eq '^t(\|t)+$' <<<"$checks"; then
      echo 'Unexpected database prerequisites on disposable stack' >&2
      PGPASSWORD=postgres "${local_psql[@]}" -x -f supabase/chat-photos/preflight.sql
      exit 1
    fi
    check_chat_projection() {
      deno run --no-prompt --allow-read="$tmp/status.json" --allow-net=127.0.0.1:54321 \
        tests/integration/chat-photo-https.schema.mjs "$tmp/status.json" "$1"
    }
    PGPASSWORD=postgres "${local_psql[@]}" -c "notify pgrst, 'reload schema'"
    check_chat_projection before
    PGPASSWORD=postgres "${local_psql[@]}" -f supabase/chat-photos/install.sql
    PGPASSWORD=postgres "${local_psql[@]}" -f supabase/chat-photos/conversation-limit.sql
    check_chat_projection after
    postflight() {
      local state
      state="$(PGPASSWORD=postgres "${local_psql[@]}" -qAt -F '|' -f supabase/chat-photos/postflight.sql)"
      if ! grep -Eq "^$1(\|t){3,}$" <<<"$state"; then
        echo 'Unexpected chat photo grants, schema or signer state' >&2
        PGPASSWORD=postgres "${local_psql[@]}" -x -f supabase/chat-photos/postflight.sql
        exit 1
      fi
      echo "Chat photo schema and access checks passed (signer provisioned: $1)."
    }
    postflight f
    # A column-level grant must invalidate reader readiness. Exercise only
    # the disposable stack, before provisioning, and never commit the change.
    drift="$(PGPASSWORD=postgres "${local_psql[@]}" -qAt -F '|' \
      -c 'begin; grant update(mime) on public.event_chat_photos to authenticated' \
      -f supabase/chat-photos/postflight.sql -c 'rollback')"
    [[ "$drift" == f\|f\|t\|* ]] || { echo 'Expected column grant drift detection' >&2; exit 1; }
    drift="$(PGPASSWORD=postgres "${local_psql[@]}" -qAt -F '|' \
      -c 'begin; alter table public.event_chat_photos disable trigger retained_photo_limit' \
      -f supabase/chat-photos/postflight.sql -c 'rollback')"
    [[ "$drift" == f\|t\|f\|* ]] || { echo 'Expected missing quota detection' >&2; exit 1; }
    checks="$(preflight)"
    [[ "$checks" == f\|* ]] || { echo 'Expected existing chat photo installation' >&2; exit 1; }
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
    postflight t
    # Mount only the test TLS materials, configuration and a small browser
    # build. Never expose the checkout, CLI status, service key or DB proof.
    edge="$tmp/edge"
    mkdir "$edge"
    cp supabase/chat-photos/nginx-chat.conf "$edge/"
    cp tests/integration/chat-photo-https.conf "$edge/nginx.conf"
    cp tests/integration/chat-photo-https.read.conf "$edge/read.conf"
    python3 -c 'import json,pathlib,sys
cfg=json.loads(pathlib.Path(sys.argv[1]).read_text())
if cfg["ANON_KEY"] == cfg["SERVICE_ROLE_KEY"]:
    raise SystemExit("Local anonymous credential required")
print(cfg["ANON_KEY"],end="")' "$tmp/status.json" |
      node --input-type=module -e '
        import {buildLoopback, buildLoopbackReader} from "./supabase/chat-photos/build-staging.mjs";
        let anon="";
        for await(const part of process.stdin) anon+=part;
        await buildLoopback(process.argv[1],anon);
        await buildLoopbackReader(process.argv[2],anon);
      ' "$edge/public" "$edge/reader"
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=127.0.0.1' \
      -addext 'subjectAltName=IP:127.0.0.1' -keyout "$edge/test.key" -out "$edge/test.crt" >/dev/null 2>&1
    openssl x509 -in "$edge/test.crt" -pubkey -noout | openssl pkey -pubin -outform DER |
      openssl dgst -sha256 -binary | openssl base64 -A |
      python3 -c 'import json,pathlib,sys
p=pathlib.Path(sys.argv[1])
cfg=json.loads(p.read_text())
cfg["TLS_SPKI"]=sys.stdin.read().strip()
p.write_text(json.dumps(cfg))' "$tmp/status.json"
    edge_id="$(docker run --detach --network host --user "$(id -u):$(id -g)" \
      --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
      --cap-drop ALL --security-opt no-new-privileges --memory 96m --pids-limit 16 \
      --mount "type=bind,src=$edge,dst=/stage,readonly" --entrypoint nginx \
      nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236 -e stderr -c /stage/nginx.conf -g 'daemon off;')"
    if ! curl --noproxy '*' --cacert "$edge/test.crt" --silent --fail --retry 5 --retry-connrefused \
      --retry-delay 1 --max-time 4 https://127.0.0.1:54989/Zazimo/ >/dev/null; then
      docker logs --tail 8 "$edge_id" >&2
      exit 1
    fi
    node tests/integration/chat-photo-https.check.mjs "$edge/test.crt"
    # No upload route or forwarding to a writer on the reader's listener.
    code="$(curl --noproxy '*' --cacert "$edge/test.crt" --silent --show-error --max-time 5 \
      -H 'Origin: https://127.0.0.1:54990' -H 'Content-Type: image/webp' --data-binary x \
      -o /dev/null -w '%{http_code}' https://127.0.0.1:54990/event-chat-photos/abcde012-3456-4abc-8123-abcde0123456/photo.webp)"
    [[ "$code" == 404 ]] || { echo "Unexpected static reader upload route" >&2; exit 1; }
    ;;
  legacy)
    PGPASSWORD=postgres "${local_psql[@]}" -v photo_gate_digest="$digest" -f supabase/drafts/event-attachment-upload/chat-photo.sql
    PGPASSWORD=postgres "${local_psql[@]}" -f supabase/chat-photos/conversation-limit.sql
    ;;
  *) exit 2 ;;
esac
ZAZIMO_LOCAL_ATTACHMENT_STATUS="$tmp/status.json" deno test --allow-env=ZAZIMO_LOCAL_ATTACHMENT_STATUS --allow-read="$tmp/status.json",supabase/drafts/event-attachment-upload --allow-run=node --allow-net=127.0.0.1:54321,127.0.0.1:54988 tests/integration/event-attachment-gateway.local.mjs
if [ "${ZAZIMO_CHAT_TEST_MODE:-legacy}" = signed ]; then
  PGPASSWORD=postgres "${local_psql[@]}" -f tests/integration/chat-photo-pause.sql
  postflight f
fi
