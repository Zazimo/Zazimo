#!/usr/bin/env bash
# Disposable CI runner only. Neither the test certificate nor the synthetic
# writer key enters a build context. Never start a live Supabase session here.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
node --test tests/integration/chat-photo-https.host.cjs tests/integration/chat-photo-https.deployment.cjs
deno run --no-prompt tests/integration/chat-photo-https.worker.mjs

# Each subshell tears down its loopback listener before the next host takes
# port 443. Keep the two projects, secrets and build environments separate.
exercise_host() (
  mode="$1"
  tmp="$(mktemp -d)"
  project="chat-host-$(openssl rand -hex 6)"
  bundle="$tmp/host"
  compose=(docker compose --env-file /dev/null -p "$project" -f "$bundle/compose.json")
  started=0
  cleanup() {
    if [[ "$started" == 1 ]]; then
      "${compose[@]}" down --timeout 5 --rmi local --volumes >/dev/null 2>&1 || true
    fi
    rm -rf -- "$tmp"
  }
  trap cleanup EXIT
  if [[ "$mode" == staging ]]; then
    host=chat-stage.example.invalid
    env -i PATH="$PATH" ZAZIMO_ALLOW_STAGING_TESTS=true ZAZIMO_STAGING_PROJECT_REF=abcdefghijklmnopqrst \
      ZAZIMO_STAGING_URL=https://abcdefghijklmnopqrst.supabase.co \
      ZAZIMO_STAGING_ANON_KEY=sb_publishable_fake_stage_only ZAZIMO_CHAT_STAGING_ORIGIN="https://$host" \
      node supabase/chat-photos/build-staging-host.mjs "$bundle"
  else
    host=chat-release.example.invalid
    env -i PATH="$PATH" ZAZIMO_CHAT_RELEASE_PROJECT=yurqbwylqbzuvpgdcyvv ZAZIMO_CHAT_RELEASE_ORIGIN="https://$host" \
      node supabase/chat-photos/build-host.mjs "$bundle"
  fi
  export ZAZIMO_BIND_IP=127.0.0.1
  export ZAZIMO_TLS_CERT_FILE="$tmp/tls.crt" ZAZIMO_TLS_KEY_FILE="$tmp/tls.key" ZAZIMO_SIGNING_KEY_FILE="$tmp/sign"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$host" -addext "subjectAltName=DNS:$host" \
    -keyout "$tmp/tls.key" -out "$tmp/tls.crt" 2>/dev/null
  openssl rand -hex 32 > "$tmp/sign"
  # Temporary, isolated material inside a mode-0700 directory. File-backed
  # secrets retain their numeric ownership when mounted to non-root processes.
  chmod 0444 "$tmp"/{tls.crt,tls.key,sign}
  "${compose[@]}" config --quiet
  started=1
  "${compose[@]}" up --detach --build
  url="https://$host"
  upload="/event-chat-photos/abcde012-3456-4abc-8123-abcde0123456/photo.webp"
  probe() {
    curl --noproxy '*' --cacert "$tmp/tls.crt" --resolve "$host:443:127.0.0.1" \
      --max-time 4 --silent --output "$tmp/result" --write-out '%{http_code}' "$@"
  }
  # No token is ever supplied to a running host. Authentication fails locally
  # before contacting the provider. A cold decoder service must not look ready.
  status=000
  for _ in {1..25}; do
    status="$(probe -H "Origin: $url" -H "Content-Type: image/webp" --data-binary x "$url$upload")" || true
    [[ "$status" == 401 ]] && break
    sleep 1
  done
  if [[ "$status" != 401 ]] || ! grep -q '"sign_in_required"' "$tmp/result"; then
    echo "Disposable HTTPS host startup failed (HTTP $status)" >&2
    "${compose[@]}" logs --tail 8 | grep -Ei 'nginx:|startup failed|error:|permission denied' | cut -c1-160 >&2 || true
    exit 1
  fi
  [[ "$(probe "$url/Zazimo/")" == 200 ]]
  cmp "$bundle/proxy/web/Zazimo/index.html" "$tmp/result"
  [[ "$(probe -H 'Origin: https://other.invalid' -H 'Content-Type: image/webp' --data-binary x "$url$upload")" == 403 ]]
  [[ "$(probe -H 'Host: other.invalid' "$url/Zazimo/")" == 421 ]]
  for path in /run/secrets/signing_key /run/secrets/tls_key /service/chat-photos/{release,staging}.json /compose.json /Zazimo/supabase/chat-photos/install.sql; do
    [[ "$(probe "$url$path")" == 404 ]]
  done
  echo "Verified $mode HTTPS certificate, web build, private paths, host, origin and login enforcement."
  # Run the real packaged image as its unprivileged user without networking or
  # secrets. Mount only the two test files, leaving the built module tree intact.
  image_id="$("${compose[@]}" images -q upload)"
  mkdir -p "$tmp/check/tests/integration" "$tmp/check/supabase/drafts/event-attachment-upload"
  cp tests/integration/chat-photo-https.runtime.mjs "$tmp/check/tests/integration/"
  cp supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs "$tmp/check/supabase/drafts/event-attachment-upload/"
  chmod -R a+rX "$tmp/check"
  docker run --rm --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
    --memory=384m --pids-limit=64 --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
    --mount "type=bind,src=$tmp/check,dst=/check,readonly" --entrypoint deno "$image_id" \
    run --no-config --cached-only --no-lock --no-prompt --allow-read=/srv/service \
    /check/tests/integration/chat-photo-https.runtime.mjs /srv "$mode"
)
exercise_host release
exercise_host staging
