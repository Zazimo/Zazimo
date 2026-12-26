#!/usr/bin/env bash
# Start a fresh local copy of the exact limited staging schema. Keys never
# enter argv, the browser build (except the public API key), or job artifacts.
set -euo pipefail
umask 077
unset SUPABASE_ACCESS_TOKEN SUPABASE_DB_PASSWORD SUPABASE_PROJECT_ID
repo="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
edge="$tmp/edge"
edge_id="" server="" initialized=0
cleanup() {
  if [[ -n "$server" ]]; then kill "$server" >/dev/null 2>&1 || true; wait "$server" || true; fi
  if [[ -n "$edge_id" ]]; then docker rm -f "$edge_id" >/dev/null 2>&1 || true; fi
  if [[ "$initialized" == 1 ]]; then (cd "$tmp" && supabase stop --no-backup >/dev/null 2>&1) || true; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
# Resolve the public clients and check their exact bytes before creating
# disposable credentials. Never open a live chat or forward a real session.
verified_client() {
  local revision="$1" digest="$2" target="$3"
  if ! git -C "$repo" show "$revision:index.html" >"$target" 2>/dev/null; then
    curl -q --proto '=https' --fail --silent --show-error --max-time 30 --retry 2 \
      "https://raw.githubusercontent.com/Zazimo/Zazimo/$revision/index.html" -o "$target"
  fi
  echo "$digest  $target" | sha256sum --check --status
  echo "Verified client $revision"
}
verified_client fe26e0879585e1ebd131f0026793fca1597f13ce \
  cb278c5d47899e674171ae8be75bafbe856400ef5220d5d8c342688adf39dddb "$tmp/pages.html"
verified_client 7e5db1cd0b1dd6484044e72069d6421b6560d330 \
  3f4e7dfdae00e751c52cea8ea9de9fb83dcc99ceefa68c5a98785e89df26723f "$tmp/mobile.html"
verified_client 48f591956984b156f7fb1d2b30638b98804f1c9e \
  04cdd0f811981edaba0b6c099df751444ac9952f715298e30f3770a0527d22e5 "$tmp/photo-fix.html"
# This branch also tracks whether the immutable Pages baseline still matches
# the public site. Never execute different or unverified remote bytes.
if curl -q --proto '=https' --fail --silent --show-error --max-time 20 \
   'https://zazimo.github.io/Zazimo/' -o "$tmp/public.html" &&
   cmp -s "$tmp/pages.html" "$tmp/public.html"; then
  echo "Public Pages response matches the verified baseline byte for byte."
else
  if cmp -s "$tmp/photo-fix.html" "$tmp/public.html"; then
    echo "Public Pages response matches the verified photo fix byte for byte."
  else
    echo "::warning::Could not confirm public Pages response. Testing only pinned clients."
  fi
fi
cd "$tmp"
supabase init
initialized=1
# The function authorizes the caller through Auth /user and checks the
# member's bearer token again on every database request. Exercise that path
# with the same publishable API key scheme used on Pages.
printf '\n[functions.activity-chat-photo]\nverify_jwt = false\n' >> supabase/config.toml
# Exercise the exact Edge entry point, image parser and pinned decoder on the
# disposable local Supabase runtime. No hosted credentials or browser secrets.
fn=supabase/functions/activity-chat-photo
mkdir -p "$fn"
cp "$repo"/supabase/chat-photos/edge/index.ts "$fn/"
sed 's#../../drafts/event-attachment-upload/#./#g' "$repo"/supabase/chat-photos/edge/gateway.mjs >"$fn/gateway.mjs"
cp "$repo"/supabase/drafts/event-attachment-upload/photo-{jpeg-validation,preflight,privacy}.mjs "$fn/"
if ! supabase start -x studio,postgres-meta,realtime,logflare,vector,supavisor >"$tmp/start.log" 2>&1; then
  echo 'Could not start the disposable Supabase service' >&2
  exit 1
fi
supabase status -o json >"$tmp/status.json"
cd "$repo"
python3 - "$tmp/status.json" <<'PY'
import json,pathlib,re,sys
# Some CLI releases prefix --output json with a warning about function
# authorization. Keep only the one verified local configuration, never log it.
path=pathlib.Path(sys.argv[1])
raw=path.read_text()
matches=[]
for match in re.finditer(r'(?m)^\s*\{',raw):
    try:
        candidate,_=json.JSONDecoder().raw_decode(raw[match.start():].lstrip())
    except ValueError:
        continue
    if isinstance(candidate,dict) and 'API_URL' in candidate:
        matches.append(candidate)
assert len(matches)==1, 'Expected one local CLI JSON object'
cfg=matches[0]
assert cfg["API_URL"] in ("http://127.0.0.1:54321","http://localhost:54321")
assert cfg["DB_URL"].split("@")[-1] in ("127.0.0.1:54322/postgres","localhost:54322/postgres")
assert cfg["ANON_KEY"] and cfg["ANON_KEY"] != cfg["SERVICE_ROLE_KEY"]
assert cfg.get("PUBLISHABLE_KEY","").startswith("sb_publishable_"), 'Local publishable key missing'
path.write_text(json.dumps(cfg))
PY
local_sql() {
  PGPASSWORD=postgres psql -X -w -qAt -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}
local_sql --single-transaction -f supabase/chat-photos/staging-base.sql
local_sql -f supabase/chat-photos/install.sql
local_sql -f supabase/chat-photos/conversation-limit.sql
local_sql -f supabase/chat-photos/activity-quota.sql
local_sql -c 'grant usage on schema private to service_role'
local_sql -f supabase/chat-photos/edge-authorize.sql
local_sql --single-transaction -f supabase/chat-photos/staging-chat.sql
local_sql --single-transaction -v zazimo_disposable_pair=local-only -f tests/integration/chat-photo-https.leave-ci.sql
local_sql -f tests/integration/chat-photo-https.staging.sql
local_sql -v zazimo_disposable_pair=local-only -f tests/integration/chat-photo-https.profile-local.sql
local_sql -c "insert into private.event_chat_photo_writer(signing_key) values(extensions.gen_random_bytes(32)) returning encode(signing_key,'hex')" |
  python3 -c 'import json,pathlib,re,sys
key=sys.stdin.read().strip()
assert re.fullmatch("[0-9a-f]{64}",key)
cfg=json.loads(pathlib.Path(sys.argv[1]).read_text())
print(json.dumps(dict(anon=cfg["ANON_KEY"],key=key)))' "$tmp/status.json" >"$tmp/service.json"
grep -Eq '^t(\|t)+$' <<<"$(local_sql -F '|' -f supabase/chat-photos/postflight.sql)"
mkdir "$edge"
cp supabase/chat-photos/nginx-chat.conf "$edge/"
cp tests/integration/chat-photo-https.pair.conf "$edge/nginx.conf"
node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { buildLoopback } from "./supabase/chat-photos/build-staging.mjs";
  await buildLoopback(process.argv[1], JSON.parse(readFileSync(process.argv[2],"utf8")).ANON_KEY);
' "$edge/public" "$tmp/status.json"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=127.0.0.1' -addext 'subjectAltName=IP:127.0.0.1' \
  -keyout "$edge/test.key" -out "$edge/test.crt" >/dev/null 2>&1
openssl x509 -in "$edge/test.crt" -pubkey -noout | openssl pkey -pubin -outform DER |
  openssl dgst -sha256 -binary | openssl base64 -A > "$tmp/spki"
deno test --no-lock --allow-read=supabase/drafts/event-attachment-upload supabase/chat-photos/edge/gateway_test.mjs
deno cache --no-lock tests/integration/chat-photo-https.pair-server.mjs \
  supabase/drafts/event-attachment-upload/photo-{validation-worker,jpeg-validation}.mjs
deno run --cached-only --no-lock --no-prompt --allow-read=supabase/drafts/event-attachment-upload \
  --allow-net=127.0.0.1:54321,127.0.0.1:54988 tests/integration/chat-photo-https.pair-server.mjs <"$tmp/service.json" &
server=$!
edge_id="$(docker run --detach --network host --user "$(id -u):$(id -g)" \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges --memory 96m --pids-limit 16 \
  --mount "type=bind,src=$edge,dst=/stage,readonly" --entrypoint nginx \
  nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236 -e stderr -c /stage/nginx.conf -g 'daemon off;')"
curl --noproxy '*' --cacert "$edge/test.crt" --silent --fail --retry 5 --retry-connrefused \
  --retry-delay 1 --max-time 4 https://127.0.0.1:54989/Zazimo/ >/dev/null
kill -0 "$server"
code="$(curl --noproxy '*' --cacert "$edge/test.crt" --silent --show-error --max-time 8 \
  -H 'Origin: https://127.0.0.1:54989' -H 'Content-Type: image/webp' --data-binary x \
  -o "$tmp/rejected.json" -w '%{http_code}' https://127.0.0.1:54989/event-chat-photos/abcde012-3456-4abc-8123-abcde0123456/photo.webp)"
[[ "$code" == 401 ]] && grep -q '"sign_in_required"' "$tmp/rejected.json" || { echo "Unexpected unauthenticated reply" >&2; exit 1; }
node tests/integration/chat-photo-https.pair-local.cjs "$tmp/status.json" "$tmp/spki" "$tmp/pages.html" "$tmp/mobile.html" "$tmp/photo-fix.html"
local_sql -f supabase/chat-photos/pause.sql
grep -Eq '^f(\|t)+$' <<<"$(local_sql -F '|' -f supabase/chat-photos/postflight.sql)"
