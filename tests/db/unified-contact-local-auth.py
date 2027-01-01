"""Login and contact checks against a disposable Supabase stack on the CI runner."""
import argparse
import http.client
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import subprocess
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
REHEARSAL = runpy.run_path(str(HERE / "unified-contact-rehearsal.py"))
DRAFTS = REHEARSAL["DRAFTS"]
ROOT = REHEARSAL["ROOT"]
API = "http://127.0.0.1:54321"


def require(condition, label):
    if not condition:
        raise RuntimeError(label)



def cli_failure_category(result):
    # CLI output may include local signing keys, connection strings or
    # credentials. Never print it, even on a disposable runner.
    output = (result.stdout + "\n" + result.stderr).lower()
    categories = (
        ("registry rate limit", ("toomanyrequests", "pull rate limit", "429 too many requests")),
        ("image download/network", ("failed to pull", "error pulling", "i/o timeout",
                                    "tls handshake timeout", "connection reset by peer",
                                    "temporary failure in name resolution")),
        ("port conflict", ("port is already allocated", "address already in use")),
        ("docker unavailable", ("cannot connect to the docker daemon", "docker daemon is not running")),
        ("container health", ("unhealthy", "health check failed", "healthcheck failed")),
        ("disk capacity", ("no space left on device",)),
        ("configuration", ("failed to parse config", "invalid config", "unknown flag")),
    )
    for category, markers in categories:
        if any(marker in output for marker in markers):
            return category
    return "unclassified"


def checked_cli_result(result, label):
    if result.returncode:
        raise RuntimeError(f"{label} (exit {result.returncode}; category: {cli_failure_category(result)})")
    return result


def verify_cli_diagnostics():
    # Keep the classifier executable even when stack startup fails. Verify
    # that an arbitrary secret is not interpolated into the exception.
    for raw, expected in (
        ("error: toomanyrequests: pull rate limit", "registry rate limit"),
        ("failed to pull image", "image download/network"),
        ("port is already allocated", "port conflict"),
        ("container is unhealthy", "container health"),
        ("no space left on device", "disk capacity"),
        ("unexpected output containing synthetic-secret", "unclassified"),
    ):
        result = subprocess.CompletedProcess([], 1, raw, "")
        require(cli_failure_category(result) == expected, "CLI diagnostic classification mismatch")
        try:
            checked_cli_result(result, "Test failure")
        except RuntimeError as err:
            require(str(err) == f"Test failure (exit 1; category: {expected})",
                    "CLI diagnostic disclosed raw output")
        else:
            raise RuntimeError("CLI failure incorrectly accepted")


def local_config(raw):
    candidates = []
    for m in re.finditer(r"(?m)^[ \t]*\{", raw):
        try:
            config, _ = json.JSONDecoder().raw_decode(raw[m.start():].lstrip())
        except ValueError:
            continue
        if isinstance(config, dict) and "API_URL" in config:
            candidates.append(config)
    require(len(candidates) == 1, "One local Supabase config required")
    cfg = candidates[0]
    require(cfg["API_URL"] in (API, "http://localhost:54321"), "Unexpected local API origin")
    require(cfg["DB_URL"].split("@")[-1] in ("127.0.0.1:54322/postgres", "localhost:54322/postgres"),
            "Unexpected local database")
    require(cfg["ANON_KEY"] and cfg["SERVICE_ROLE_KEY"] and cfg["ANON_KEY"] != cfg["SERVICE_ROLE_KEY"],
            "Expected separate local roles")
    return cfg


def sql(statement, *, expected_error=None):
    # No external DSN, config file, proxy or credentials. Only the fresh runner's DB.
    result = subprocess.run(
        ["psql", "-X", "-w", "-qAt", "-h", "127.0.0.1", "-p", "54322", "-U", "postgres",
         "-d", "postgres", "-v", "ON_ERROR_STOP=1"], input=statement,
        env={"PATH": os.environ["PATH"], "PGPASSWORD": "postgres", "PGCONNECT_TIMEOUT": "5"},
        check=expected_error is None, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE if expected_error else None, text=True, timeout=40)
    if expected_error is not None:
        require(result.returncode == 3 and expected_error in result.stderr,
                "The transaction did not stop at the required permission guard")
    return result.stdout.strip()


def baseline_parts():
    # Keep real Supabase roles and auth.uid(). Model only the application
    # tables under test. Never load the fake CI identity helper or any users.
    fixture = (HERE / "unified-contact-fixture.sql").read_text()
    chat = (HERE / "unified-contact-chat-dependencies.sql").read_text()
    between = REHEARSAL["between"]
    inner = REHEARSAL["inner_sql"]
    parts = [
        """SET LOCAL search_path = public, extensions;
        DO $$ BEGIN
          IF current_database()<>'postgres' OR current_user<>'postgres'
            OR to_regnamespace('private') IS NOT NULL OR EXISTS (SELECT FROM auth.users)
            OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace
                       AND relkind IN ('r','p'))
          THEN RAISE EXCEPTION 'Fresh local Supabase required'; END IF;
        END $$;
        CREATE SCHEMA private;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon,authenticated;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon,authenticated;
        """,
        between(fixture, "CREATE TABLE public.direct_messages", r"\ir ../../supabase/drafts/revoke_client_non_dml_grants.sql"),
        between(fixture, "-- Enable conversation RLS", "CREATE TEMP TABLE quota_original_friend_guard"),
        # Use the deployed role grants and restrictive pair policy, while the
        # separate drift tests deliberately use a permissive fixture.
        """GRANT USAGE ON SCHEMA private TO authenticated;
        GRANT INSERT ON public.direct_messages TO authenticated;
        GRANT SELECT,DELETE ON public.friendships TO authenticated;
        GRANT INSERT(requester_id,recipient_id),UPDATE(status) ON public.friendships TO authenticated;
        ALTER TABLE public.event_comments ENABLE ROW LEVEL SECURITY;
        CREATE POLICY dm_insert ON public.direct_messages FOR INSERT TO authenticated
          WITH CHECK(sender_id=(SELECT auth.uid()) AND private.message_allowed(sender_id,recipient_id));
        CREATE POLICY dm_active ON public.direct_messages AS RESTRICTIVE FOR INSERT TO authenticated
          WITH CHECK(NOT (SELECT private.account_is_suspended()));
        CREATE FUNCTION private.visit_pair_allowed(a uuid,b uuid) RETURNS boolean
          LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
          SELECT (SELECT auth.uid()) IN (a,b) AND NOT EXISTS(SELECT 1 FROM public.user_blocks
           WHERE (blocker_id=a AND blocked_id=b) OR (blocker_id=b AND blocked_id=a)) $$;
        CREATE POLICY friend_send ON public.friendships FOR INSERT TO authenticated
          WITH CHECK(requester_id=(SELECT auth.uid()) AND status='pending');
        CREATE POLICY friend_pair_allowed ON public.friendships AS RESTRICTIVE FOR INSERT TO authenticated
          WITH CHECK(private.visit_pair_allowed(requester_id,recipient_id));
        CREATE POLICY friend_accept ON public.friendships FOR UPDATE TO authenticated
          USING(recipient_id=(SELECT auth.uid()) AND status='pending')
          WITH CHECK(recipient_id=(SELECT auth.uid()) AND status='accepted');
        """,
        chat[chat.index("ALTER TABLE public.direct_messages ADD COLUMN"):],
    ]
    return parts


def install(permissions_only):
    inner = REHEARSAL["inner_sql"]
    parts = baseline_parts()
    if permissions_only:
        parts.append((HERE / "unified-contact-permission-fixture.sql").read_text())
    else:
        parts.extend([
            inner(DRAFTS / "revoke_client_non_dml_grants.sql"),
            inner(ROOT / "db" / "direct-message-server-timestamps-draft.sql"),
            (DRAFTS / "unified_contact_on_accept.sql").read_text(),
        ])
    parts.append("NOTIFY pgrst, 'reload schema';")
    require(not any(REHEARSAL["BOUNDARY"].search(p) or re.search(r"(?m)^\s*\\",p) for p in parts),
            "No embedded transaction boundaries or meta commands")
    sql("BEGIN;\n" + "\n".join(parts) + "\nCOMMIT;")
    if permissions_only:
        verify_permissions_release()
        return
    print("PASS: applied #39, #15 and #55 together with real Supabase roles", flush=True)
    evidence = sql((HERE / "unified-contact-privileges.sql").read_text()).splitlines()
    failed = [r.split("|")[0] for r in evidence if not r.endswith("|t")]
    require(len(evidence) == 15 and not failed, f"Unexpected local permissions: {failed}")
    print("PASS: 15 permission checks including the real Auth table", flush=True)
    result = sql((HERE / "unified-contact-trusted-writers.sql").read_text())
    require(result == "trusted_writers_rolled_back", "Trusted writer cleanup not confirmed")
    print("PASS: service role pending request, member-only acceptance and messages, "
          "block and suspension checks, quota ownership and rollback", flush=True)


def verify_permissions_release():
    release = runpy.run_path(str(ROOT / "db" / "build-client-permissions.py"))["render"]()
    require(not REHEARSAL["BOUNDARY"].search(release), "Expected one transaction body")
    audit = (HERE / "unified-contact-privileges.sql").read_text()
    before = sql(audit)
    require(len(before.splitlines()) == 15 and {row for row in before.splitlines() if not row.endswith("|t")} == {
        "non_dml_public.direct_messages|f", "non_dml_public.event_comments|f",
        "non_dml_public.user_blocks|f", "dm_insert_only_message_fields|f",
        "quota_helpers_private|f"}, "Unexpected original privilege conditions")
    snapshot = """
      SELECT jsonb_agg(to_jsonb(t) ORDER BY t.relname) FROM (
        SELECT c.relname,c.relacl,
        (SELECT jsonb_agg(a.attacl ORDER BY a.attnum) FROM pg_attribute a
         WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS cols,
        (SELECT jsonb_agg(pg_get_triggerdef(p.oid) ORDER BY p.oid) FROM pg_trigger p
         WHERE p.tgrelid=c.oid) AS triggers
        FROM pg_class c WHERE c.relnamespace='public'::regnamespace
        AND c.relname IN ('direct_messages','user_blocks','event_comments','friendships')
      ) t;
    """
    original = sql(snapshot)
    for grant in ("GRANT INSERT(body) ON public.direct_messages TO authenticated;",
                  "GRANT INSERT ON public.direct_messages TO authenticated WITH GRANT OPTION;"):
        sql("BEGIN;\n" + grant + "\n" + release + "\nROLLBACK;",
            expected_error="Unexpected client grant layout")
        require(sql(snapshot) == original, "Rejected permissions persisted")
    print("PASS: unexpected column and delegable grants stopped the migration")
    sql("BEGIN;\n" + release + "\nROLLBACK;")
    require(sql(snapshot) == original and sql(audit) == before, "Rollback changed the ACL or triggers")
    print("PASS: stand-alone permission rollback restored all original grants and trigger bindings")
    sql("BEGIN;\n" + release + "\nCOMMIT;")
    evidence = sql(audit).splitlines()
    require(len(evidence) == 15 and [r for r in evidence if not r.endswith("|t")] == ["quota_helpers_private|f"],
            "The four permission differences did not clear independently")
    require(sql("select to_regprocedure('private.record_established_contact(uuid,uuid)') is null") == "t",
            "Unexpected change to contact rules")
    after = sql(snapshot)
    sql("BEGIN;\n" + release + "\nCOMMIT;")
    require(sql(snapshot) == after and sql(audit).splitlines() == evidence, "Repeat changed client permissions")
    print("PASS: repeat preserved final grants and triggers")
    print("PASS: 14 of 15 local checks, only the deliberately absent #55 helpers remain")


def call(path, key, token, body=None, method=None, prefer=None):
    # HTTPConnection never follows redirects and ignores proxy variables.
    require(path.startswith(("/auth/v1/", "/rest/v1/")), "Unsupported service")
    headers = {"apikey": key, "Authorization": "Bearer " + token, "Accept": "application/json"}
    if prefer:
        headers["Prefer"] = prefer
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    conn = http.client.HTTPConnection("127.0.0.1", 54321, timeout=12)
    try:
        conn.request(method or ("POST" if body is not None else "GET"), path, data, headers)
        res = conn.getresponse()
        raw = res.read()
        require(not 300 <= res.status < 400, "Local API redirected")
        try:
            return res.status, json.loads(raw) if raw else None
        except ValueError:
            raise RuntimeError(f"Unexpected local API response, HTTP {res.status}") from None
    finally:
        conn.close()


def verify_service_rest(admin, ids):
    """Probe real PostgREST service-role claims using existing local fixture IDs."""
    require(len(ids) == 8 and len(set(ids)) == 8, "Expected existing contact fixtures")
    sender, recipient = (str(uuid.UUID(value)) for value in ids[:2])
    fid, mid = str(uuid.uuid4()), str(uuid.uuid4())
    pair = {"id": fid, "requester_id": sender, "recipient_id": recipient}
    route = (f"/rest/v1/friendships?id=eq.{fid}&requester_id=eq.{sender}"
             f"&recipient_id=eq.{recipient}")
    empty = """select not exists(select from public.friendships)
       and not exists(select from public.direct_messages)
       and not exists(select from private.new_contact_log)
       and not exists(select from private.friend_request_log)
       and not exists(select from private.push_delivery_queue)"""
    require(sql(empty) == "t", "Service HTTP checks require untouched local contact fixtures")

    def denied(result, status, message):
        code, error = result
        require(code == status and isinstance(error, dict) and error.get("message") == message,
                f"Service HTTP guard did not reject as expected: {message}, HTTP {code}")

    try:
        # A service JWT has a role but no member subject. Do not equate
        # bypassing RLS with authorization to establish a member contact.
        denied(call("/rest/v1/direct_messages", admin, admin,
                    {"id": mid, "sender_id": sender, "recipient_id": recipient,
                     "body": "Disposable service probe"}), 400, "Invalid sender")
        denied(call("/rest/v1/friendships", admin, admin, {**pair, "status": "accepted"}),
               403, "Friendship must start pending")
        status, rows = call("/rest/v1/friendships", admin, admin, {**pair, "status": "pending"},
                            prefer="return=representation")
        require(status == 201 and isinstance(rows, list) and len(rows) == 1
                and all(rows[0].get(k) == v for k, v in pair.items())
                and rows[0].get("status") == "pending", "Trusted pending insert failed through HTTP")
        denied(call(route, admin, admin, {"status": "accepted"}, method="PATCH",
                    prefer="return=representation"), 400, "Only recipient can accept")
        status, rows = call(route, admin, admin)
        require(status == 200 and isinstance(rows, list) and len(rows) == 1
                and rows[0].get("id") == fid and rows[0].get("status") == "pending",
                "Denied service acceptance changed the pending row")
        require(sql("""select not exists(select from public.direct_messages)
             and not exists(select from private.new_contact_log)
             and not exists(select from private.friend_request_log)
             and not exists(select from private.push_delivery_queue)""") == "t",
                "Service HTTP probe left a message, charge or notification")
    finally:
        # Only the generated local fixture row, never a wildcard cleanup.
        sql(f"delete from public.friendships where id='{fid}' and requester_id='{sender}'"
            f" and recipient_id='{recipient}'")
    require(sql(empty) == "t", "Service HTTP fixture did not restore the clean baseline")
    print("PASS: real service-role HTTP pending insert, member-only DM and acceptance, no charge or residue",
          flush=True)


def exercise(cfg, permissions_only):
    anon, admin = cfg["ANON_KEY"], cfg["SERVICE_ROLE_KEY"]
    ids, sessions = [], []
    try:
        size = 3 if permissions_only else 8
        for i in range(size):
            credentials = {"email": f"member-{uuid.uuid4().hex}@example.test",
                           "password": secrets.token_urlsafe(27) + "Aa1!"}
            status, new = call("/auth/v1/admin/users", admin, admin, {**credentials, "email_confirm": True})
            require(status in (200, 201) and new.get("id"), f"Create disposable user {i}: HTTP {status}")
            uid = str(uuid.UUID(new["id"]))
            ids.append(uid)
            status, login = call("/auth/v1/token?grant_type=password", anon, anon, credentials)
            require(status == 200 and login["user"]["id"] == uid, f"Password login {i}: HTTP {status}")
            token = login["access_token"]
            status, who = call("/auth/v1/user", anon, token)
            require(status == 200 and who["id"] == uid, "Session identity mismatch")
            sessions.append(token)
        require(len(set(ids)) == len(set(sessions)) == size, "Distinct Auth sessions required")
        print(f"PASS: {size} disposable users signed in through Auth and verified their own identities", flush=True)

        def request(actor_index, path, body=None, method=None, prefer=None):
            require(path.startswith("/") and not path.startswith("//"), "Invalid REST route")
            access = anon if actor_index is None else sessions[actor_index]
            return call("/rest/v1" + path, anon, access, body, method, prefer)

        for _ in range(30):
            status, rows = request(0, "/direct_messages?select=id&limit=1")
            if status == 200 and rows == []:
                break
            time.sleep(0.5)
        else:
            raise RuntimeError(f"Fresh PostgREST schema unavailable, HTTP {status}")
        if not permissions_only:
            verify_service_rest(admin, ids)
        cases = "unified-contact-auth-cases.py"
        if permissions_only:
            sql(f"insert into public.events(id,organizer_id) values('{ids[0]}','{ids[0]}')")
            cases = "unified-contact-permission-cases.py"
        runpy.run_path(str(HERE / cases))["run_cases"](ids, request, sql)
        runpy.run_path(str(HERE / "unified-contact-receipts.py"))["check_batch"](ids, request, sql)
        if permissions_only:
            runpy.run_path(str(HERE / "unified-contact-comment-privacy.py"))["run_cases"](ids, request, sql)
    finally:
        for uid in ids:
            status, _ = call("/auth/v1/admin/users/" + uid, admin, admin, method="DELETE")
            require(status in (200, 204), f"Disposable Auth cleanup failed, HTTP {status}")
        require(sql("select count(*) from auth.users") == "0", "Disposable users remain")
        print("PASS: no local Auth accounts remain", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--permissions-only", action="store_true")
    args = parser.parse_args()
    require(os.getenv("GITHUB_ACTIONS") == "true" and os.getenv("RUNNER_ENVIRONMENT") == "github-hosted",
            "Only run on an isolated GitHub-hosted runner")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="quota55-") as work:
        def cli(*args):
            return subprocess.run(["supabase", *args], cwd=work, capture_output=True, text=True,
                                  env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ})
        verify_cli_diagnostics()
        checked_cli_result(cli("init"), "Local Supabase initialization failed")
        try:
            checked_cli_result(cli("start", "-x", "studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor"),
                               "Local Supabase startup failed")
            status = checked_cli_result(cli("status", "-o", "json"), "Local status unavailable")
            cfg = local_config(status.stdout)
            install(args.permissions_only)
            exercise(cfg, args.permissions_only)
        finally:
            checked_cli_result(cli("stop", "--no-backup"), "Could not discard local stack")
            print("PASS: disposable Supabase stack stopped without backup", flush=True)


if __name__ == "__main__":
    main()
