#!/usr/bin/env bash
# No network connection to Supabase and no real credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."
cid="$(docker run --rm -d --network none -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=zazimo_community_photo_ci postgres:17-alpine)"
trap 'docker rm -f "$cid" >/dev/null 2>&1 || true' EXIT
ready=false
for attempt in $(seq 1 40); do
  if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres -d zazimo_community_photo_ci >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then echo "Disposable PostgreSQL failed to start" >&2; exit 1; fi
cat tests/sql/community-photo-fixture.sql supabase/drafts/community_photo_owner_path.sql tests/sql/community-photo-rls.sql |
  docker exec -i "$cid" psql -X -U postgres -d zazimo_community_photo_ci --set ON_ERROR_STOP=1
