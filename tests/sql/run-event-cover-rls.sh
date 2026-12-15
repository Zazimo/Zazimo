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
cat tests/sql/event-cover-fixture.sql supabase/drafts/event_cover_photos.sql tests/sql/event-cover-rls.sql |
  docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1

bash tests/sql/event-cover-races.sh "$cid"

cat tests/sql/event-cover-gateway-fixture.sql supabase/drafts/event_cover_upload_gateway.sql tests/sql/event-cover-gateway.sql |
  docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1

cat supabase/drafts/event_cover_read_gateway.sql tests/sql/event-cover-read-gateway.sql |
  docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1
