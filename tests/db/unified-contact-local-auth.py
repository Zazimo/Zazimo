"""Login and contact checks against a disposable Supabase stack on the CI runner."""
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


def sql(statement):
    # No external DSN, config file, proxy or credentials. Only the fresh runner's DB.
    result = subprocess.run(
        ["psql", "-X", "-w", "-qAt", "-h", "127.0.0.1", "-p", "54322", "-U", "postgres",
         "-d", "postgres", "-v", "ON_ERROR_STOP=1"], input=statement,
        env={"PATH": os.environ["PATH"], "PGPASSWORD": "postgres", "PGCONNECT_TIMEOUT": "5"},
        check=True, stdout=subprocess.PIPE, text=True, timeout=40)
    return result.stdout.strip()


def install():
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
        inner(DRAFTS / "revoke_client_non_dml_grants.sql"),
        inner(ROOT / "db" / "direct-message-server-timestamps-draft.sql"),
        (DRAFTS / "unified_contact_on_accept.sql").read_text(),
        "NOTIFY pgrst, 'reload schema';",
    ]
    require(not any(REHEARSAL["BOUNDARY"].search(p) or re.search(r"(?m)^\s*\\",p) for p in parts),
            "No embedded transaction boundaries or meta commands")
    sql("BEGIN;\n" + "\n".join(parts) + "\nCOMMIT;")
    print("PASS: applied #39, #15 and #55 together with real Supabase roles", flush=True)
    evidence = sql((HERE / "unified-contact-privileges.sql").read_text()).splitlines()
    failed = [r.split("|")[0] for r in evidence if not r.endswith("|t")]
    require(len(evidence) == 15 and not failed, f"Unexpected local permissions: {failed}")
    print("PASS: 15 permission checks including the real Auth table", flush=True)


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


def exercise(cfg):
    anon, admin = cfg["ANON_KEY"], cfg["SERVICE_ROLE_KEY"]
    ids, sessions = [], []
    try:
        for i in range(8):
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
        require(len(set(ids)) == len(set(sessions)) == 8, "Distinct Auth sessions required")
        print("PASS: eight disposable users signed in through Auth and verified their own identities", flush=True)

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
        runpy.run_path(str(HERE / "unified-contact-auth-cases.py"))["run_cases"](ids, request, sql)
    finally:
        for uid in ids:
            status, _ = call("/auth/v1/admin/users/" + uid, admin, admin, method="DELETE")
            require(status in (200, 204), f"Disposable Auth cleanup failed, HTTP {status}")
        require(sql("select count(*) from auth.users") == "0", "Disposable users remain")
        print("PASS: no local Auth accounts remain", flush=True)


def main():
    require(os.getenv("GITHUB_ACTIONS") == "true" and os.getenv("RUNNER_ENVIRONMENT") == "github-hosted",
            "Only run on an isolated GitHub-hosted runner")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="quota55-") as work:
        def cli(*args):
            return subprocess.run(["supabase", *args], cwd=work, capture_output=True, text=True,
                                  env={k:os.environ[k] for k in ("PATH","HOME","CI") if k in os.environ})
        require(cli("init").returncode == 0, "Local Supabase initialization failed")
        try:
            require(cli("start", "-x", "studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor").returncode == 0,
                    "Local Supabase startup failed")
            status = cli("status", "-o", "json")
            require(status.returncode == 0, "Local status unavailable")
            cfg = local_config(status.stdout)
            install()
            exercise(cfg)
        finally:
            require(cli("stop", "--no-backup").returncode == 0, "Could not discard local stack")
            print("PASS: disposable Supabase stack stopped without backup", flush=True)


if __name__ == "__main__":
    main()
