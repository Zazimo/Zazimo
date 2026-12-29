"""HTTP-level GPS regression against a disposable PostgREST + PostgreSQL fixture.

No Supabase project, real accounts, production keys or external HTTP endpoint.
The fixture database is destroyed by the CI runner after this job.
"""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import sys
import subprocess
import time
import urllib.error
import urllib.request
import uuid

A, B, C = [f"00000000-0000-4000-8000-00000000000{i}" for i in (1, 2, 3)]
BASE = "http://127.0.0.1:38081"
SECRET = "gps-ci-only-not-a-real-signing-key-20261215"
PASSWORD = "gps-http-fixture-only"
IMAGE = "postgrest/postgrest:v14.18"
CONTAINER = "zazimo-gps-http-fixture"
checks = 0


def require(condition, message):
    global checks
    if not condition:
        raise AssertionError(message)
    checks += 1


def sql(statement):
    return subprocess.run(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", statement],
        check=True, capture_output=True, text=True, timeout=15
    ).stdout.strip()


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def token(subject=None, secret=SECRET):
    claims = {"role": "authenticated", "exp": int(time.time()) + 600}
    if subject is not None:
        claims["sub"] = subject
    parts = b".".join(b64(json.dumps(obj).encode()) for obj in
                      ({"alg": "HS256", "typ": "JWT"}, claims))
    return (parts + b"." + b64(hmac.new(secret.encode(), parts, hashlib.sha256).digest())).decode()


def request(path, body=None, jwt=None, method=None):
    headers = {"Accept": "application/json"}
    if jwt:
        headers["Authorization"] = "Bearer " + jwt
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            status, raw = response.status, response.read()
    except urllib.error.HTTPError as error:
        status, raw = error.code, error.read()
    return status, json.loads(raw) if raw else None


def rpc(name, body, jwt, query=""):
    status, data = request("/rpc/" + name + query, body, jwt)
    require(status == 200, f"{name}: expected HTTP 200, got {status}: {data}")
    return data


def denied(name, body, jwt, statuses, message=None):
    status, data = request("/rpc/" + name, body, jwt)
    require(status in statuses, f"{name}: expected denial, got {status}")
    if message is not None:
        require(isinstance(data, dict) and data.get("message") == message,
                f"{name}: expected {message}, got {data}")


def start(target, duration, jwt):
    value = rpc("start_live_location", {"target": target, "duration_minutes": duration}, jwt)
    require(isinstance(value, str) and str(uuid.UUID(value)) == value, "Expected scalar UUID")
    return value


def read(share, jwt):
    return rpc("read_live_location", {"share": share}, jwt)


def recovery(jwt, cursor=None):
    query = "?order=share_id.asc&limit=30"
    if cursor:
        query += "&share_id=gt." + cursor
    rows = rpc("my_active_live_locations", {}, jwt, query)
    require(isinstance(rows, list) and len(rows) <= 30, "Recovery page shape")
    ids = [row["share_id"] for row in rows]
    require(ids == sorted(set(ids)), "Recovery IDs ordered and unique")
    require(all(set(row) == {"share_id", "recipient_id", "expires_at", "updated_at"}
                for row in rows), "Recovery must not return coordinates")
    return ids


def run_cases():
    a, b, c = token(A), token(B), token(C)
    missing = token()
    invalid = token(A, "wrong-fixture-signing-key-123456789")
    for name, body in (
        ("start_live_location", {"target": B, "duration_minutes": 15}),
        ("my_active_live_locations", {}),
        ("read_live_location", {"share": A}),
        ("update_live_location", {"share": A, "lat": 1, "lon": 2, "accuracy": 3}),
        ("stop_live_location", {"share": A}),
    ):
        denied(name, body, None, (401, 403, 404))
        denied(name, body, invalid, (401,))
    for jwt in (None, a):
        status, _ = request("/live_location_shares?select=id", jwt=jwt)
        require(status in (401, 403, 404), "Direct GPS table read forbidden")
        status, _ = request("/live_location_shares?id=eq." + A, {"latitude": 0}, jwt, "PATCH")
        require(status in (401, 403, 404), "Direct GPS table write forbidden")
    require(rpc("my_active_live_locations", {}, missing) == [], "No-sub recovery denied")
    denied("start_live_location", {"target": B, "duration_minutes": 15}, missing, (400,), "Invalid participants")
    for duration in (60, 240, 480, 720, 1440):
        denied("start_live_location", {"target": B, "duration_minutes": duration}, a, (400,), "Premium required")
    for duration in (15, 60, 240, 480, 720, 1440):
        share = start(A, duration, b)
        require(sql(f"select expires_at-started_at=make_interval(mins=>{duration}) "
                    f"from public.live_location_shares where id='{share}'") == "t", "Premium duration")
        require(rpc("stop_live_location", {"share": share}, b) is True, "Premium stop")
    share = start(B, 15, a)
    require(sql(f"select expires_at-started_at=interval '15 minutes' "
                f"from public.live_location_shares where id='{share}'") == "t", "Free duration")
    require(rpc("update_live_location", {"share": share, "lat": 1, "lon": 2, "accuracy": 3}, a) is True,
            "Sender update")
    for jwt in (a, b):
        rows = read(share, jwt)
        require(len(rows) == 1 and rows[0]["latitude"] == 1 and rows[0]["longitude"] == 2,
                "Participants can read fresh GPS")
    # A grant can be active while its last coordinate fix is no longer live.
    for offset in ("-120 seconds", "-121 seconds", "60 seconds"):
        sql(f"update public.live_location_shares set updated_at=now()+interval '{offset}' where id='{share}'")
        for jwt in (a, b):
            rows = read(share, jwt)
            require(len(rows) == 1 and all(rows[0][key] is None for key in
                    ("latitude", "longitude", "accuracy_m")),
                    "Stale/future fix must not expose coordinates through RPC")
        require(share in recovery(a), "Stale fix does not revoke active grant")
    require(rpc("update_live_location", {"share": share, "lat": 1, "lon": 2, "accuracy": 3}, a) is True,
            "Fresh sender update after stale fix")
    require(read(share, b)[0]["latitude"] == 1, "Fresh fix restores recipient access")
    require(read(share, c) == [], "Third party cannot read GPS")
    for jwt in (b, c):
        require(rpc("update_live_location", {"share": share, "lat": 4, "lon": 5}, jwt) is False,
                "Non-sender cannot update")
        require(rpc("stop_live_location", {"share": share}, jwt) is False, "Non-sender cannot stop")
        require(share not in recovery(jwt), "Non-sender cannot recover")
    require(share in recovery(a), "Sender reload recovers grant")
    require(rpc("stop_live_location", {"share": share}, a) is True, "Sender stop")
    require(read(share, b) == [], "Stopped share not readable")
    require(share not in recovery(a), "Stopped share not recovered")
    require(rpc("update_live_location", {"share": share, "lat": 1, "lon": 2}, a) is False, "Late update denied")
    require(sql(f"select latitude is null and longitude is null and accuracy_m is null "
                f"from public.live_location_shares where id='{share}'") == "t", "Stop clears coordinates")

    expired = start(B, 15, a)
    require(rpc("update_live_location", {"share": expired, "lat": 1, "lon": 2}, a) is True, "Expiry fixture update")
    sql(f"update public.live_location_shares set expires_at=now() where id='{expired}'")
    require(read(expired, b) == [], "Expired grant unreadable before purge")
    require(expired not in recovery(a), "Expired grant not recovered")
    require(rpc("update_live_location", {"share": expired, "lat": 1, "lon": 2}, a) is False, "Expired update denied")

    blocked = start(B, 15, a)
    require(rpc("update_live_location", {"share": blocked, "lat": 1, "lon": 2}, a) is True, "Block fixture update")
    reverse = start(A, 15, b)
    unrelated = start(C, 15, a)
    require(rpc("update_live_location", {"share": reverse, "lat": 3, "lon": 4}, b) is True,
            "Reverse fixture fix")
    require(rpc("update_live_location", {"share": unrelated, "lat": 5, "lon": 6}, a) is True,
            "Unrelated fixture fix")
    pair = {"blocker_id": B, "blocked_id": A}
    block_path = "/user_blocks?blocker_id=eq." + B + "&blocked_id=eq." + A
    # Exercise the actual app REST mutation under authenticated RLS, not an
    # administrator insert. A forged block must not trigger GPS revocation.
    for jwt in (None, a, c, missing):
        status, _ = request("/user_blocks", pair, jwt)
        require(status in (401, 403), "Only the blocker can insert their own block")
    require(read(blocked, b)[0]["latitude"] == 1, "Rejected block preserves the forward grant")
    require(read(reverse, a)[0]["latitude"] == 3, "Rejected block preserves the reverse grant")
    status, _ = request("/user_blocks", pair, b)
    require(status == 201, "Authenticated recipient can block the sender")
    for share_id, jwt in ((blocked, b), (blocked, a), (reverse, a), (reverse, b)):
        require(read(share_id, jwt) == [], "Block revokes GPS in both directions")
    require(blocked not in recovery(a) and reverse not in recovery(b), "Block removes both recovery grants")
    require(read(unrelated, c)[0]["latitude"] == 5, "Unrelated GPS stays readable")
    denied("start_live_location", {"target": B, "duration_minutes": 15}, a, (400,), "Sharing unavailable")
    denied("start_live_location", {"target": A, "duration_minutes": 15}, b, (400,), "Sharing unavailable")
    # DELETE under RLS can return 204 even when no row was authorized.
    for jwt in (a, c, missing):
        status, _ = request(block_path, jwt=jwt, method="DELETE")
        require(status == 204, "Unauthorized delete has no visible row")
        status, rows = request(block_path + "&select=blocker_id", jwt=b)
        require(status == 200 and rows == [{"blocker_id": B}], "Third party cannot remove someone else's block")
    status, rows = request(block_path + "&select=blocker_id", jwt=a)
    require(status == 200 and rows == [], "Only blocker may see own block")
    status, _ = request(block_path, jwt=b, method="DELETE")
    require(status == 204, "Block owner may unblock")
    status, rows = request(block_path + "&select=blocker_id", jwt=b)
    require(status == 200 and rows == [], "Own unblock removes the row")
    require(read(blocked, b) == [] and blocked not in recovery(a), "Unblock does not revive GPS")
    require(read(reverse, a) == [] and reverse not in recovery(b), "Unblock does not revive reverse GPS")
    require(rpc("update_live_location", {"share": blocked, "lat": 1, "lon": 2}, a) is False, "Old watcher denied")
    require(rpc("update_live_location", {"share": reverse, "lat": 3, "lon": 4}, b) is False, "Reverse old watcher denied")
    require(rpc("stop_live_location", {"share": unrelated}, a) is True, "Unrelated fixture cleanup")

    # The actual frontend uses ordered keyset filtering on the table-valued RPC.
    sql(f"insert into public.live_location_shares(sender_id,recipient_id,expires_at) "
        f"select '{A}','{B}',now()+interval '15 minutes' from generate_series(1,35)")
    page = recovery(a)
    require(len(page) == 30, "First page has 30 rows")
    tail = recovery(a, page[-1])
    require(len(tail) >= 5 and not set(page).intersection(tail), "Second page has remaining rows")
    expected = int(sql(f"select count(*) from public.live_location_shares where sender_id='{A}' "
                       "and stopped_at is null and expires_at>now()"))
    require(len(page) + len(tail) == expected, "No silently truncated active grants")
    sql("select private.purge_expired_live_locations()")
    require(sql(f"select count(*) from public.live_location_shares where id in ('{share}','{expired}','{blocked}')") == "0",
            "Purge removes only inaccessible fixture rows")


def run_precision_cases():
    """Exercise the actual v2 contract through PostgREST's JWT and schema cache."""
    a, b, c = token(A), token(B), token(C)
    missing = token()
    invalid = token(A, "wrong-fixture-signing-key-123456789")
    lat, lon = 48.137154, 11.576124
    def read_v2(share, jwt):
        return rpc("read_live_location_v2", {"share": share}, jwt)
    def read_consent(share, jwt):
        return rpc("read_live_location_v2", {"share": share}, jwt,
                   "?select=precision_mode,precision_revision")
    def consent(share, precise, revision, jwt):
        return rpc("set_live_location_precision", {
            "share": share, "precise": precise, "expected_revision": revision}, jwt)
    def fix(share, revision, jwt):
        return rpc("update_live_location_v2", {
            "share": share, "lat": lat, "lon": lon, "accuracy": 5,
            "expected_revision": revision}, jwt)
    def legacy_fix(share, jwt):
        return rpc("update_live_location", {
            "share": share, "lat": lat, "lon": lon, "accuracy": 5}, jwt)
    def assert_row(share, jwt, mode, revision, exact=None):
        rows = read_v2(share, jwt)
        require(len(rows) == 1, "Exactly one authorized v2 row")
        row = rows[0]
        require(set(row) == {"latitude", "longitude", "accuracy_m", "updated_at",
                             "expires_at", "precision_mode", "precision_revision"},
                "Exact v2 response shape")
        require(row["precision_mode"] == mode and row["precision_revision"] == revision,
                "Expected server consent epoch and mode")
        require(read_consent(share, jwt) == [{"precision_mode": mode, "precision_revision": revision}],
                "Consent-only projection must never include coordinates")
        if exact is None:
            require(all(row[k] is None for k in ("latitude", "longitude", "accuracy_m")),
                    "No coordinates before a fix or after consent change")
        elif exact:
            require((row["latitude"], row["longitude"], row["accuracy_m"]) == (lat, lon, 5),
                    "Exact fix only at explicitly approved revision")
        else:
            require(row["latitude"] != lat and row["longitude"] != lon and
                    abs(row["latitude"] - lat) < 0.006 and abs(row["longitude"] - lon) < 0.01
                    and row["accuracy_m"] == 1000, "Coarsened fix, never raw input")
        return row

    require(sql("select count(*)=0 from public.live_location_shares where "
                "latitude is not null or longitude is not null or accuracy_m is not null") == "t",
            "Migration clears existing exact coordinates")
    for name, body in (
        ("read_live_location_v2", {"share": A}),
        ("set_live_location_precision", {"share": A, "precise": True, "expected_revision": 0}),
        ("update_live_location_v2", {"share": A, "lat": lat, "lon": lon, "accuracy": 5,
                                     "expected_revision": 0}),
    ):
        denied(name, body, None, (401, 403, 404))
        denied(name, body, invalid, (401,))
    for duration in (60, 240, 480, 720, 1440):
        denied("start_live_location", {"target": B, "duration_minutes": duration},
               a, (400,), "Premium required")
    for duration in (15, 60, 240, 480, 720, 1440):
        premium = start(A, duration, b)
        require(sql(f"select expires_at-started_at=make_interval(mins=>{duration}) "
                    f"from public.live_location_shares where id='{premium}'") == "t", "Premium duration")
        assert_row(premium, b, "approximate", 0)
        require(rpc("stop_live_location", {"share": premium}, b) is True, "Premium stop")

    share = start(B, 15, a)
    require(sql(f"select expires_at-started_at=interval '15 minutes' "
                f"from public.live_location_shares where id='{share}'") == "t", "Free duration")
    for jwt in (a, b):
        assert_row(share, jwt, "approximate", 0)
    for jwt in (None, invalid):
        status, _ = request("/rpc/read_live_location_v2?select=precision_mode,precision_revision",
                            {"share": share}, jwt)
        require(status in (401, 403, 404), "Projected RPC must not bypass authentication")
    for jwt in (c, missing):
        require(read_v2(share, jwt) == [], "Unrelated or missing identity cannot read v2")
        require(read_consent(share, jwt) == [], "Projection must not bypass authorization")
        require(consent(share, True, 0, jwt) is False, "Unrelated or missing identity cannot consent")
    for jwt in (b, c):
        require(consent(share, True, 0, jwt) is False and fix(share, 0, jwt) is False,
                "Only sender may consent or write")
        require(share not in recovery(jwt), "Only sender may recover share")
    for jwt in (None, a, b):
        for method, path, body in (
            ("GET", "/live_location_shares?select=precision_mode,precision_revision,latitude", None),
            ("PATCH", "/live_location_shares?id=eq." + share, {"precision_mode": "precise"}),
        ):
            status, _ = request(path, body, jwt, method)
            require(status in (401, 403, 404), "Direct table precision access denied")
    require(legacy_fix(share, a) is True, "Old client may write approximate fix")
    coarse = assert_row(share, b, "approximate", 0, False)
    require(read(share, b)[0]["latitude"] == coarse["latitude"], "Legacy read is also coarsened")
    # Current clients quantize before transport and bind even approximate
    # updates to the consent epoch. Re-quantization must preserve the cell.
    require(rpc("update_live_location_v2", {
        "share": share, "lat": coarse["latitude"], "lon": coarse["longitude"],
        "accuracy": 1000, "expected_revision": 0}, a) is True,
            "Versioned approximate write at initial revision")
    current_coarse = assert_row(share, b, "approximate", 0, False)
    require((current_coarse["latitude"], current_coarse["longitude"]) ==
            (coarse["latitude"], coarse["longitude"]),
            "Client-side quantized cell survives server quantization")
    require(fix(share, 1, a) is False, "Unconfirmed approximate revision rejected")
    require(fix(share, None, a) is False, "Explicit NULL revision rejected in approximate v2")
    require(read_v2(share, b) == [current_coarse],
            "Rejected approximate revision changes neither coordinates nor timestamp")
    require(share in recovery(a), "Sender recovery includes active share without coordinates")
    require(consent(share, True, 0, a) is True, "Explicit opt-in accepted")
    assert_row(share, b, "precise", 1)
    require(legacy_fix(share, a) is False and fix(share, 0, a) is False,
            "Legacy and stale-revision precise writes denied")
    require(fix(share, None, a) is False, "Explicit NULL revision rejected in precise v2")
    require(fix(share, 1, a) is True, "Precise fix with correct consent epoch")
    for jwt in (a, b):
        assert_row(share, jwt, "precise", 1, True)
    require(consent(share, False, 1, b) is False, "Recipient cannot change consent")
    require(consent(share, False, 1, a) is True, "Sender can downgrade")
    assert_row(share, b, "approximate", 2)
    require(read(share, b)[0]["latitude"] is None, "Legacy read also clears precise fix")
    require(sql(f"select latitude is null and longitude is null and accuracy_m is null and "
                f"updated_at is null from public.live_location_shares where id='{share}'") == "t",
            "Downgrade atomically clears stored exact fix")
    require(fix(share, 1, a) is False and consent(share, True, 0, a) is False,
            "Delayed exact fix and old opt-in cannot undo downgrade")
    require(fix(share, 2, a) is True, "New revision can write approximate fix")
    assert_row(share, b, "approximate", 2, False)
    require(consent(share, True, 2, a) is True and fix(share, 3, a) is True,
            "New explicit opt-in may write fresh precise fix")
    require(rpc("stop_live_location", {"share": share}, b) is False, "Recipient cannot stop")
    require(rpc("stop_live_location", {"share": share}, a) is True, "Sender stops precise grant")
    require(read_v2(share, b) == [] and read(share, b) == [] and share not in recovery(a),
            "Stopped grant hidden from both read APIs and recovery")
    require(read_consent(share, a) == [] and read_consent(share, b) == [], "Stopped consent projection denied")
    require(fix(share, 3, a) is False and consent(share, True, 3, a) is False,
            "Stopped share cannot accept updates or consent")
    require(sql(f"select latitude is null and longitude is null and accuracy_m is null "
                f"from public.live_location_shares where id='{share}'") == "t", "Stop clears exact fix")

    expired = start(B, 15, a)
    require(consent(expired, True, 0, a) is True and fix(expired, 1, a) is True, "Expiry fixture")
    sql(f"update public.live_location_shares set expires_at=clock_timestamp() where id='{expired}'")
    require(read_v2(expired, b) == [] and expired not in recovery(a), "Expiry hides exact fix")
    require(read_consent(expired, a) == [] and read_consent(expired, b) == [], "Expired consent projection denied")
    require(fix(expired, 1, a) is False and consent(expired, False, 1, a) is False,
            "Expired consent and update denied")

    blocked = start(B, 15, a)
    require(consent(blocked, True, 0, a) is True and fix(blocked, 1, a) is True, "Block fixture")
    status, _ = request("/user_blocks", {"blocker_id": B, "blocked_id": A}, b)
    require(status == 201, "Recipient can block via authenticated REST")
    require(read_v2(blocked, b) == [] and read_v2(blocked, a) == [], "Block revokes both reads")
    require(read_consent(blocked, a) == [] and read_consent(blocked, b) == [], "Blocked consent projection denied")
    require(fix(blocked, 1, a) is False and consent(blocked, True, 1, a) is False, "Blocked writes denied")
    status, _ = request("/user_blocks?blocker_id=eq." + B + "&blocked_id=eq." + A, jwt=b, method="DELETE")
    require(status == 204, "Recipient can unblock")
    require(read_v2(blocked, b) == [] and blocked not in recovery(a), "Unblock does not restore exact fix")
    require(read_consent(blocked, a) == [] and read_consent(blocked, b) == [], "Unblock never restores old consent")
    require(sql(f"select latitude is null and longitude is null and accuracy_m is null "
                f"from public.live_location_shares where id='{blocked}'") == "t", "Block clears exact fix")
    sql("select private.purge_expired_live_locations()")
    require(sql(f"select count(*) from public.live_location_shares "
                f"where id in ('{share}','{expired}','{blocked}')") == "0", "Purge removes retired precision grants")


def main():
    require(sys.argv[1:] in ([], ["--precision"]), "Unknown HTTP fixture argument")
    precision = sys.argv[1:] == ["--precision"]
    require(os.getenv("PGHOST") == "127.0.0.1" and os.getenv("PGDATABASE") == "zazimo_gps_test"
            and os.getenv("PGUSER") == "postgres" and os.getenv("PGPASSWORD") == "local-gps-fixture-only"
            and os.getenv("GITHUB_ACTIONS") == "true", "Refusing non-CI database")
    port = int(os.environ["PGPORT"])
    require(0 < port < 65536, "Expected local fixture port")
    require(sql("select current_database()='zazimo_gps_test' and current_user='postgres' "
                "and to_regnamespace('private') is not null") == "t", "Fixture database identity")
    require(sql(f"select count(*)=3 and count(*) filter(where id in ('{A}','{B}','{C}'))=3 "
                "from public.profiles") == "t", "Only synthetic fixture profiles allowed")
    # The preceding test suite intentionally creates historical blocks. Reset only
    # the synthetic A/B pair so entitlement tests cannot pass for the wrong reason.
    sql(f"begin; delete from public.user_blocks where (blocker_id='{A}' and blocked_id='{B}') "
        f"or (blocker_id='{B}' and blocked_id='{A}'); commit;")
    require(sql(f"select not exists(select 1 from public.user_blocks where "
                f"(blocker_id='{A}' and blocked_id='{B}') or (blocker_id='{B}' and blocked_id='{A}'))") == "t",
            "Fixture pair must be unblocked before HTTP cases")
    # Emulate Supabase auth.uid() reading PostgREST's transaction-scoped JWT JSON.
    # Preserve the old scalar claim for the other PostgreSQL regression fixtures.
    sql("""begin;
      -- Reproduce the deployed user_blocks policies, verified 2026-12-15.
      alter table public.user_blocks enable row level security;
      alter table public.premium_entitlements enable row level security;
      grant select on public.premium_entitlements to authenticated;
      alter table public.user_blocks add constraint user_blocks_no_self check(blocker_id <> blocked_id);
      revoke all on public.user_blocks from public, anon, authenticated;
      grant select, insert, delete on public.user_blocks to authenticated;
      create policy "Block users" on public.user_blocks for insert to authenticated
        with check (blocker_id = (select auth.uid()));
      create policy "Unblock users" on public.user_blocks for delete to authenticated
        using (blocker_id = (select auth.uid()));
      create policy "View own blocks" on public.user_blocks for select to authenticated
        using (blocker_id = (select auth.uid()));
      create role gps_http_authenticator login noinherit password 'gps-http-fixture-only';
      grant anon, authenticated to gps_http_authenticator;
      create or replace function auth.uid() returns uuid language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
          nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
      $$;
      commit;""")
    if precision:
        # Apply the real candidate before the schema cache starts. No hosted
        # service or privileged application JWT is needed.
        root = Path(__file__).resolve().parents[2]
        for name in ("approximate_location_1km.sql", "enforce_live_location_precision.sql"):
            subprocess.run(["psql", "-X", "-v", "ON_ERROR_STOP=1",
                            "-f", str(root / "supabase" / "drafts" / name)],
                           check=True, timeout=30)
        subprocess.run([sys.executable, str(root / "tests/db/live-location-release-check.test.py"),
                        "--precision"], check=True, timeout=120)
    command = ["docker", "run", "--rm", "-d", "--name", CONTAINER, "--network", "host",
               "-e", f"PGRST_DB_URI=postgres://gps_http_authenticator:{PASSWORD}@127.0.0.1:{port}/zazimo_gps_test",
               "-e", "PGRST_DB_SCHEMAS=public", "-e", "PGRST_DB_ANON_ROLE=anon",
               "-e", "PGRST_SERVER_HOST=127.0.0.1", "-e", "PGRST_SERVER_PORT=38081",
               "-e", f"PGRST_JWT_SECRET={SECRET}", IMAGE]
    subprocess.run(command, check=True, timeout=90)
    try:
        for _ in range(30):
            try:
                status, _ = request("/rpc/my_active_live_locations", {}, token(A))
                if status == 200:
                    break
            except (OSError, ValueError):
                pass
            time.sleep(1)
        else:
            raise RuntimeError("PostgREST did not become ready")
        if precision:
            run_precision_cases()
            print(f"GPS precision PostgREST HTTP regression: {checks} checks passed")
        else:
            run_cases()
            print(f"GPS PostgREST HTTP regression: {checks} checks passed")
    except Exception:
        subprocess.run(["docker", "logs", "--tail", "30", CONTAINER], check=False, timeout=10)
        raise
    finally:
        subprocess.run(["docker", "rm", "-f", CONTAINER], check=False, timeout=15)


if __name__ == "__main__":
    main()
