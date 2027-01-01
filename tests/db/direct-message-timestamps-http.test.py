"""PostgREST wire-contract checks for the direct-message ACL draft.
Disposable GitHub CI only; fixture UUIDs and keys are not accounts.
Tests the actual applied migration, participant/block/suspension RLS snapshot
and the deployed photo RPC shape. Does not emulate every production entitlement
or anti-spam trigger.
"""
import base64
import hashlib
import hmac
import json
import os
import subprocess
import time
import urllib.error
import urllib.request

A, B, C = [f"00000000-0000-4000-8000-00000000000{i}" for i in (1, 2, 3)]
BASE = "http://127.0.0.1:38082"
SECRET = "chat-ci-only-not-a-real-signing-key-20261215"
PASSWORD = "chat-http-fixture-only"
IMAGE = "postgrest/postgrest:v14.18"
CONTAINER = "zazimo-chat-http-fixture"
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


def token(subject=None, secret=SECRET, lifetime=600):
    claims = {"role": "authenticated", "exp": int(time.time()) + lifetime}
    if subject is not None:
        claims["sub"] = subject
    parts = b".".join(b64(json.dumps(obj).encode()) for obj in
                      ({"alg": "HS256", "typ": "JWT"}, claims))
    return (parts + b"." + b64(hmac.new(secret.encode(), parts, hashlib.sha256).digest())).decode()


def request(path, body=None, jwt=None, method=None, prefer=None):
    headers = {"Accept": "application/json"}
    if prefer:
        headers["Prefer"] = prefer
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


MID = "00000000-0000-4000-8000-000000000011"
PHOTO = "00000000-0000-4000-8000-000000000012"


def run_cases():
    a, b, c = token(A), token(B), token(C)
    message = {"id": MID, "sender_id": A, "recipient_id": B, "body": "fixture"}
    path = "/direct_messages?id=eq." + MID
    for extra in ({"created_at": "2000-01-01T00:00:00Z"},
                  {"created_at": "2099-01-01T00:00:00Z"},
                  {"read_at": None}, {"read_at": "2026-01-01T00:00:00Z"}):
        status, _ = request("/direct_messages", {**message, **extra}, a)
        require(status == 403, "Client timestamps denied over HTTP")
    require(request("/direct_messages", message)[0] in (401, 403), "Anonymous send denied")
    require(request("/direct_messages", message, c)[0] == 403, "Forged sender denied")
    require(request("/direct_messages", message, token())[0] == 403,
            "Authenticated role without subject cannot send")
    require(request("/direct_messages", message, token(A, secret=SECRET+"wrong"))[0] == 401,
            "Invalid JWT signature cannot send")
    # A bulk insert with one unauthorized row must not leave the permitted
    # row committed, even when it appears first in the request.
    batch_id = "00000000-0000-4000-8000-000000000021"
    forged_id = "00000000-0000-4000-8000-000000000022"
    batch = [{**message, "id": batch_id},
             {**message, "id": forged_id, "sender_id": C}]
    require(request("/direct_messages", batch, a)[0] == 403,
            "Mixed authorized/forged bulk insert denied")
    require(sql("select count(*)=0 from public.direct_messages") == "t",
            "Mixed bulk request rolled back every row")
    require(request("/direct_messages", message, a)[0] == 201, "App text insert works")
    status, rows = request(path, jwt=b)
    require(status == 200 and len(rows) == 1 and rows[0]["created_at"] and
            rows[0]["read_at"] is None, "Recipient sees server-created unread message")
    require(request(path, jwt=c) == (200, []), "Third party cannot read")
    require(request(path)[0] in (401, 403), "Anonymous message read denied")
    require(request(path, jwt=token()) == (200, []), "Missing subject cannot read")
    require(request(path, {"read_at": "2026-01-01T00:00:00Z"}, method="PATCH")[0] in (401, 403),
            "Anonymous read receipt denied")
    for identity in (c, token()):
        require(request(path, {"read_at": "2026-01-01T00:00:00Z"}, identity, "PATCH")[0] == 204,
                "Unrelated or missing subject cannot match an authorized update row")
        require(request(path, jwt=b)[1] == rows,
                "Unauthorized read receipt leaves the message unchanged")
    require(request("/direct_messages", message, a)[0] == 409, "Client ID retry is a conflict")
    # PostgREST merge-duplicates translates POST into INSERT ON CONFLICT
    # DO UPDATE. It must not bypass the column UPDATE restrictions.
    for identity in (a, b, c):
        require(request("/direct_messages?on_conflict=id",
                        {**message, "body": "upsert tamper"}, identity,
                        prefer="resolution=merge-duplicates")[0] == 403,
                "Merge upsert cannot overwrite message content")
        require(request(path, jwt=b)[1] == rows,
                "Rejected upsert leaves message unchanged")
    # An expired or incorrectly signed token must be rejected before RLS.
    for invalid in (token(B, lifetime=-600), token(B, secret=SECRET+"wrong")):
        require(request(path, jwt=invalid)[0] == 401, "Invalid token cannot read")
        require(request(path, {"read_at": "2026-01-01T00:00:00Z"},
                        invalid, "PATCH")[0] == 401, "Invalid token cannot mark read")
        require(request(path, jwt=invalid, method="DELETE")[0] == 401,
                "Invalid token cannot delete")
        require(request(path, jwt=b)[1] == rows, "Invalid token leaves message unchanged")
    require(request(path, {"read_at": "2026-01-01T00:00:00Z"}, a, "PATCH")[0] == 204,
            "Sender read update has no authorized row")
    require(request(path, jwt=b)[1][0]["read_at"] is None, "Sender cannot mark read")
    require(request(path, {"body": "tampered"}, b, "PATCH")[0] == 403,
            "Recipient cannot edit content")
    require(request(path, {"created_at": "2000-01-01T00:00:00Z"}, b, "PATCH")[0] == 403,
            "Recipient cannot change server timestamp")
    for extra in ({"sender_id": C}, {"recipient_id": C}, {"id": batch_id},
                  {"body": "tampered"}, {"created_at": "2099-01-01T00:00:00Z"}):
        require(request(path, {"read_at": "2026-01-01T00:00:00Z", **extra}, b, "PATCH")[0] == 403,
                "Combined read receipt and forbidden mutation denied")
        require(request(path, jwt=b)[1] == rows,
                "Forbidden combined patch leaves whole message unchanged")
    # Snapshot of deployed INSERT pair guard and restrictive suspension RLS.
    # Blocking stops new sends in either direction, not reads of old messages.
    for blocker, blocked in ((A, B), (B, A)):
        sql(f"insert into public.user_blocks values('{blocker}','{blocked}')")
        try:
            require(request("/direct_messages", {**message, "id": batch_id}, a)[0] == 403,
                    "Blocked pair cannot send forward")
            require(request("/direct_messages", {**message, "id": batch_id,
                            "sender_id": B, "recipient_id": A}, b)[0] == 403,
                    "Blocked pair cannot send in reverse")
            require(request("/rpc/send_chat_photo", {"mid": PHOTO, "target": B,
                            "caption": "📷 blocked photo", "picture": "fixture"}, a)[0] == 403,
                    "Blocked pair cannot send a photo")
            require(request("/direct_messages", {"sender_id": A, "recipient_id": B,
                            "body": "🛰 Live-Standort: fixture"}, a)[0] == 403,
                    "Blocked pair cannot send GPS invitation")
            require(request(path, jwt=b)[1] == rows,
                    "Existing message remains readable under deployed policy")
            require(sql("select count(*)=1 from public.direct_messages") == "t",
                    "Blocked attempts leave no new messages")
            require(sql("select count(*)=0 from public.chat_photos") == "t",
                    "Blocked photo attempt leaves no attachment")
        finally:
            sql(f"delete from public.user_blocks where blocker_id='{blocker}' and blocked_id='{blocked}'")
    sql(f"insert into private.account_suspensions values('{A}',null,now()+interval '1 hour')")
    try:
        require(request("/direct_messages", {**message, "id": batch_id}, a)[0] == 403,
                "Suspended sender cannot insert text")
        require(request("/rpc/send_chat_photo", {"mid": PHOTO, "target": B,
                        "caption": "📷 suspended photo", "picture": "fixture"}, a)[0] == 403,
                "Suspended sender cannot insert photo")
        require(sql("select count(*)=1 from public.direct_messages") == "t",
                "Suspended sender attempts leave no message")
    finally:
        sql(f"delete from private.account_suspensions where user_id='{A}'")
    sql(f"insert into private.account_suspensions values('{B}',null,now()+interval '1 hour')")
    try:
        require(request(path, {"read_at": "2026-01-01T00:00:00Z"}, b, "PATCH")[0] == 204,
                "Suspended recipient cannot match a writable receipt row")
        require(request(path, jwt=b)[1] == rows,
                "Suspended receipt leaves existing message unchanged")
    finally:
        sql(f"delete from private.account_suspensions where user_id='{B}'")
    require(request(path + "&read_at=is.null", {"read_at": "2026-01-01T00:00:00Z"}, b,
                    "PATCH")[0] == 204, "App recipient read update works")
    require(request(path, jwt=a)[1][0]["read_at"] is not None, "Read receipt persists")
    photo = {"mid": PHOTO, "target": B, "caption": "📷 fixture photo", "picture": "fixture"}
    require(request("/rpc/send_chat_photo", {**photo, "caption": "plain text"}, a)[0] == 403,
            "Photo attachment requires the production photo message prefix")
    require(sql(f"select count(*)=0 from public.direct_messages where id='{PHOTO}'") == "t",
            "Rejected photo policy rolls back its message")
    require(request("/chat_photos", {"message_id": MID, "author": A, "viewer": B, "jpeg": "fixture"}, a)[0] == 403,
            "Cannot attach a photo to an ordinary text message")
    # A failure in the second INSERT must also roll back the message created
    # by the first INSERT, so the client can safely retry its original ID.
    require(request("/rpc/send_chat_photo", {**photo, "picture": None}, a)[0] == 400,
            "Invalid attachment is rejected")
    require(sql(f"select count(*)=0 from public.direct_messages where id='{PHOTO}'") == "t",
            "Failed photo RPC rolls back its message")
    require(sql(f"select count(*)=0 from public.chat_photos where message_id='{PHOTO}'") == "t",
            "Failed photo RPC leaves no attachment")
    require(request("/rpc/send_chat_photo", photo, a)[0] in (200, 204), "Invoker photo RPC retry works")
    require(request("/rpc/send_chat_photo", photo, a)[0] == 409,
            "Photo retry after commit does not create duplicates")
    require(sql(f"select count(*)=1 from public.chat_photos where message_id='{PHOTO}'") == "t",
            "Photo persisted with message")
    photo_path = "/chat_photos?message_id=eq." + PHOTO
    for identity in (a, b):
        status, attachments = request(photo_path, jwt=identity)
        require(status == 200 and len(attachments) == 1 and attachments[0]["jpeg"] == "fixture",
                "Both participants can read the photo")
    for identity in (c, token()):
        require(request(photo_path, jwt=identity) == (200, []), "Non-participant cannot read the photo")
    require(request(photo_path)[0] in (401, 403), "Anonymous photo read denied")
    require(request("/chat_photos", {"message_id": PHOTO, "author": A, "viewer": C, "jpeg": "fixture"}, a)[0] == 403,
            "Sender cannot attach a photo for a different recipient")
    require(request("/chat_photos", {"message_id": PHOTO, "author": A, "viewer": B, "jpeg": "fixture"}, c)[0] == 403,
            "Third party cannot forge photo author")
    require(request("/direct_messages?id=eq." + PHOTO, jwt=b)[1][0]["read_at"] is None,
            "Photo message starts unread")
    require(sql("select count(*)=2 from public.direct_messages") == "t",
            "Rejected inserts never added rows")

    # GPS invitations use the three-field body without a client-generated ID.
    # Preserve that real PostgREST path under the narrower INSERT column ACL.
    invite = {"sender_id": A, "recipient_id": B,
              "body": "🛰 Live-Standort: 00000000-0000-4000-8000-000000000033"}
    require(request("/direct_messages", {**invite, "created_at": "2099-01-01T00:00:00Z"}, a)[0] == 403,
            "GPS invitation cannot supply a future timestamp")
    require(request("/direct_messages", {**invite, "read_at": None}, a)[0] == 403,
            "GPS invitation cannot supply read state even as null")
    require(request("/direct_messages", invite, c)[0] == 403,
            "Third party cannot forge GPS invitation")
    require(request("/direct_messages", invite, a)[0] == 201,
            "GPS invitation works without a client ID")
    status, invites = request("/direct_messages?body=like.*Live-Standort*", jwt=b)
    require(status == 200 and len(invites) == 1, "Recipient sees one GPS invitation")
    item = invites[0]
    require(item["id"] and item["body"] == invite["body"] and item["created_at"]
            and item["read_at"] is None, "GPS invitation gets server ID and unread timestamp defaults")
    require(request("/direct_messages?id=eq." + item["id"], jwt=c) == (200, []),
            "Third party cannot read GPS invitation")
    require(sql("select count(*)=3 from public.direct_messages") == "t",
            "Rejected GPS invitations never created extra rows")
    # Preserve the reviewed sender-only deletion policy after tightening INSERT.
    # The photo fixture now mirrors the deployed ON DELETE CASCADE contract.
    require(request(path, method="DELETE")[0] in (401, 403),
            "Anonymous cannot delete a message")
    for identity in (b, c, token()):
        require(request(path, jwt=identity, method="DELETE")[0] == 204,
                "Non-sender cannot match a deletable message")
        require(sql(f"select count(*)=1 from public.direct_messages where id='{MID}'") == "t",
                "Unauthorized deletion left message intact")
    require(request(path, jwt=a, method="DELETE")[0] == 204, "Sender can delete own text")
    require(request(path, jwt=b) == (200, []), "Recipient no longer sees deleted text")
    require(sql(f"select count(*)=0 from public.direct_messages where id='{MID}'") == "t",
            "Sender deletion removed the intended message")
    require(sql("select count(*)=2 from public.direct_messages") == "t",
            "Sender deletion preserved other messages")

    # The production FK cascades message deletion into the stored photo.
    # Verify both the sender-only policy and the cascade through PostgREST.
    photo_message_path = "/direct_messages?id=eq." + PHOTO
    require(request(photo_message_path, method="DELETE")[0] in (401, 403),
            "Anonymous cannot delete a photo message")
    for identity in (b, c, token()):
        require(request(photo_message_path, jwt=identity, method="DELETE")[0] == 204,
                "Non-sender cannot delete photo message")
        require(sql(f"select count(*)=1 from public.chat_photos where message_id='{PHOTO}'") == "t",
                "Unauthorized deletion preserves attachment")
        require(request(photo_path, jwt=b)[1][0]["jpeg"] == "fixture",
                "Recipient retains photo after unauthorized deletion")
    require(request(photo_message_path, jwt=a, method="DELETE")[0] == 204,
            "Sender can delete own photo message")
    for identity in (a, b):
        require(request(photo_message_path, jwt=identity) == (200, []),
                "Deleted photo message is no longer readable")
        require(request(photo_path, jwt=identity) == (200, []),
                "Deleted attachment is no longer readable")
    require(sql(f"select count(*)=0 from public.chat_photos where message_id='{PHOTO}'") == "t",
            "Foreign-key cascade removed the stored photo")
    require(sql("select count(*)=1 from public.direct_messages") == "t",
            "Photo deletion preserved the unrelated GPS invitation")



def apply_draft():
    return subprocess.run(
        ["psql", "-X", "-v", "ON_ERROR_STOP=1",
         "-f", "db/direct-message-server-timestamps-draft.sql"],
        capture_output=True, text=True, timeout=30
    )


def test_migration_lock():
    # Capture table and column ACLs, RLS state and defaults before attempting
    # the draft. Do not query the relation while another session holds DDL lock.
    snapshot_query = """select jsonb_build_object(
        'table_acl',c.relacl::text,'rls',c.relrowsecurity,
        'columns',(select jsonb_agg(jsonb_build_object(
            'name',a.attname,'acl',a.attacl::text,
            'default',pg_get_expr(d.adbin,d.adrelid)) order by a.attnum)
            from pg_attribute a left join pg_attrdef d
              on d.adrelid=a.attrelid and d.adnum=a.attnum
            where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped))
        from pg_class c where c.oid='public.direct_messages'::regclass"""
    baseline=sql(snapshot_query)
    for mode in ("row exclusive", "access exclusive"):
        holder=subprocess.Popen(
            ["psql","-X","-qAt","-v","ON_ERROR_STOP=1"],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True
        )
        try:
            holder.stdin.write(f"begin; lock table public.direct_messages in {mode} mode; select 'ready';\n")
            holder.stdin.flush()
            require(holder.stdout.readline().strip()=="ready", "Conflicting fixture lock acquired")
            result=apply_draft()
            require(result.returncode!=0 and "could not obtain lock" in result.stderr,
                    "Busy message table refuses migration: "+mode)
        finally:
            if holder.poll() is None:
                holder.stdin.write("rollback;\n\\q\n")
                holder.stdin.flush()
                holder.wait(timeout=5)
        require(holder.returncode==0, "Fixture lock holder released")
        require(sql(snapshot_query)==baseline, "Refused migration preserves ACLs and schema")
        require(apply_draft().returncode==0, "Migration retries after lock released")
        require(sql(snapshot_query)==baseline, "Idempotent retry preserves ACLs and schema")


def test_drift_rollback():
    # Test fail-closed behavior against disposable catalog drift only.
    # An unexpected column grant must survive rollback rather than allow a
    # partly applied migration to be reported as a successful release.
    # REVOKE of a table privilege also clears direct column grants, so model
    # a surviving effective grant through an inherited role instead.
    sql("alter table public.direct_messages add column fixture_internal boolean; "
        "create role chat_fixture_inherited nologin; "
        "grant chat_fixture_inherited to authenticated; "
        "grant insert(fixture_internal) on public.direct_messages to chat_fixture_inherited; "
        "grant insert on public.direct_messages to authenticated")
    try:
        result = apply_draft()
        require(result.returncode != 0 and
                "Unexpected effective direct message write privileges" in result.stderr,
                "Unexpected column grant blocks migration")
        require(sql("select has_table_privilege('authenticated','public.direct_messages','INSERT')") == "t",
                "Failed migration atomically restores table INSERT grant")
    finally:
        sql("revoke insert on public.direct_messages from authenticated; "
            "alter table public.direct_messages drop column fixture_internal; "
            "revoke chat_fixture_inherited from authenticated; "
            "drop role chat_fixture_inherited")

    # Direct revokes cannot remove privileges inherited from another role.
    # TRUNCATE bypasses row-level security, so residual grants must fail closed.
    sql("create role chat_fixture_aux nologin; "
        "grant chat_fixture_aux to authenticated; "
        "grant truncate on public.direct_messages to chat_fixture_aux")
    try:
        result = apply_draft()
        require(result.returncode != 0 and
                "Unexpected effective direct message write privileges" in result.stderr,
                "Inherited TRUNCATE privilege blocks migration")
        require(sql("select has_table_privilege('authenticated','public.direct_messages','TRUNCATE')") == "t",
                "Failed migration leaves inherited privilege unchanged")
    finally:
        sql("revoke truncate on public.direct_messages from chat_fixture_aux; "
            "revoke chat_fixture_aux from authenticated; drop role chat_fixture_aux")

    # Non-inherited membership does not appear in the effective ACL, but a
    # SET ROLE path can access message data or change protected timestamps.
    for app_role, privilege, acl_check in (
        ("authenticated", "truncate", "has_table_privilege('authenticated','public.direct_messages','TRUNCATE')"),
        ("authenticated", "insert(created_at)", "has_column_privilege('authenticated','public.direct_messages','created_at','INSERT')"),
        ("anon", "select(body)", "has_column_privilege('anon','public.direct_messages','body','SELECT')"),
    ):
        sql("create role chat_fixture_alternate nologin; "
            "grant " + privilege + " on public.direct_messages to chat_fixture_alternate; "
            "grant chat_fixture_alternate to " + app_role + " with inherit false, set true")
        try:
            require(sql("select " + acl_check) == "f", "Fixture must not inherit alternate ACL")
            result = apply_draft()
            require(result.returncode != 0 and
                    "Unexpected alternate direct message role privileges" in result.stderr,
                    "Alternate message role blocks migration: " + privilege)
            require(sql("select " + acl_check) == "f", "Migration does not grant alternate ACL")
        finally:
            sql("revoke chat_fixture_alternate from " + app_role + "; "
                "revoke " + privilege + " on public.direct_messages from chat_fixture_alternate; "
                "drop role chat_fixture_alternate")

    sql("create role chat_fixture_ordinary nologin; "
        "grant chat_fixture_ordinary to authenticated with inherit false, set true")
    try:
        require(apply_draft().returncode == 0, "Unprivileged alternate role does not block migration")
    finally:
        sql("revoke chat_fixture_ordinary from authenticated; drop role chat_fixture_ordinary")

    sql("grant update(read_at) on public.direct_messages to anon")
    try:
        result = apply_draft()
        require(result.returncode != 0 and
                "Unexpected effective direct message write privileges" in result.stderr,
                "Unexpected anonymous write access blocks migration")
    finally:
        sql("revoke update(read_at) on public.direct_messages from anon")

    # Missing required capabilities must also block deployment. An ACL-only
    # repair must not silently certify chat that cannot read or delete messages.
    for privilege in ("select", "delete"):
        sql("revoke " + privilege + " on public.direct_messages from authenticated")
        try:
            result = apply_draft()
            require(result.returncode != 0 and
                    "Missing required direct message read/delete privileges" in result.stderr,
                    "Missing authenticated chat privilege blocks migration: " + privilege)
            require(sql("select has_table_privilege('authenticated','public.direct_messages','" + privilege + "')") == "f",
                    "Failed migration does not silently grant missing privilege")
        finally:
            sql("grant " + privilege + " on public.direct_messages to authenticated")

    # The deployed chat has no anonymous read/delete access. Even if RLS
    # currently filters those rows, the migration must not bless ACL drift.
    for privilege in ("select", "delete", "select(body)"):
        sql("grant " + privilege + " on public.direct_messages to anon")
        try:
            result = apply_draft()
            require(result.returncode != 0 and
                    "Unexpected effective direct message write privileges" in result.stderr,
                    "Unexpected anonymous chat privilege blocks migration: " + privilege)
        finally:
            sql("revoke " + privilege + " on public.direct_messages from anon")

    for mutation, restore in (
        ("alter role authenticated bypassrls", "alter role authenticated nobypassrls"),
        ("alter role anon createrole", "alter role anon nocreaterole"),
        ("create role chat_fixture_elevated nologin bypassrls; "
         "create role chat_fixture_nested nologin noinherit; "
         "grant chat_fixture_elevated to chat_fixture_nested; "
         "grant chat_fixture_nested to authenticated",
         "revoke chat_fixture_nested from authenticated; "
         "drop role chat_fixture_nested; drop role chat_fixture_elevated"),
    ):
        sql(mutation)
        try:
            result = apply_draft()
            require(result.returncode != 0 and
                    "Unexpected privileged direct message app role" in result.stderr,
                    "Privileged app role blocks migration")
        finally:
            sql(restore)

    sql("alter table public.direct_messages disable row level security")
    try:
        result = apply_draft()
        require(result.returncode != 0 and "Direct message RLS is not enabled" in result.stderr,
                "Disabled RLS blocks migration")
    finally:
        sql("alter table public.direct_messages enable row level security")

    for mutation, restore in (
        ("alter column created_at drop default", "alter column created_at set default now()"),
        ("alter column created_at set default '2000-01-01'::timestamptz", "alter column created_at set default now()"),
        ("alter column read_at set default now()", "alter column read_at drop default"),
        ("alter column read_at set not null", "alter column read_at drop not null"),
    ):
        sql("alter table public.direct_messages " + mutation)
        try:
            result = apply_draft()
            require(result.returncode != 0 and
                    "Unexpected direct message timestamp defaults" in result.stderr,
                    "Unexpected timestamp schema blocks migration: " + mutation)
        finally:
            sql("alter table public.direct_messages " + restore)

    # GPS invitations use the generated ID, while ordinary chat retries use a
    # client-supplied UUID. Both contracts must survive the ACL migration.
    for mutation, restore in (
        ("alter column id drop default", "alter column id set default gen_random_uuid()"),
        ("alter column id set default '00000000-0000-4000-8000-000000000099'::uuid",
         "alter column id set default gen_random_uuid()"),
        ("drop constraint direct_messages_pkey", "add primary key(id)"),
        ("drop constraint direct_messages_pkey, add primary key(id) deferrable initially deferred",
         "drop constraint direct_messages_pkey, add primary key(id)"),
    ):
        sql("alter table public.direct_messages " + mutation)
        try:
            result = apply_draft()
            require(result.returncode != 0 and
                    "Unexpected direct message ID contract" in result.stderr,
                    "Unexpected ID schema blocks migration: " + mutation)
        finally:
            sql("alter table public.direct_messages " + restore)

    result = apply_draft()
    require(result.returncode == 0, "Restored fixture permits idempotent migration")


def main():
    require(os.getenv("PGHOST") == "127.0.0.1" and os.getenv("PGDATABASE") == "zazimo_chat_fixture"
            and os.getenv("PGUSER") == "postgres" and os.getenv("PGPASSWORD") == "local-chat-fixture-only"
            and os.getenv("GITHUB_ACTIONS") == "true", "Refusing non-CI database")
    port = int(os.environ["PGPORT"])
    require(0 < port < 65536, "Expected local fixture port")
    require(sql("select current_database()='zazimo_chat_fixture' and current_user='postgres' "
                "and to_regclass('public.direct_messages') is not null") == "t", "Fixture database identity")
    require(sql("select count(*)=0 from public.direct_messages") == "t", "Empty fixture required")
    test_migration_lock()
    test_drift_rollback()
    sql("""begin;
      create role chat_http_authenticator login noinherit password 'chat-http-fixture-only';
      grant anon, authenticated to chat_http_authenticator;
      create schema auth;
      grant usage on schema auth to authenticated;
      create function auth.uid() returns uuid language sql stable as $$
        select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
      $$;
      commit;""")
    sql("""begin;
      create or replace function public.fixture_uid() returns uuid language sql stable
        as $$ select auth.uid() $$;
      -- Copy only the relevant deployed policy contract (catalog 2026-12-17).
      create schema private;
      create table public.user_blocks(blocker_id uuid not null, blocked_id uuid not null,
        primary key(blocker_id,blocked_id));
      create table private.account_suspensions(user_id uuid not null, revoked_at timestamptz,
        expires_at timestamptz not null);
      create function private.message_allowed(a uuid,b uuid) returns boolean
        language sql stable security definer set search_path to ''
        as $pair$ select not exists(select 1 from public.user_blocks where
          (blocker_id=a and blocked_id=b) or (blocker_id=b and blocked_id=a)) $pair$;
      create function private.account_is_suspended() returns boolean
        language sql stable security definer set search_path to ''
        as $suspended$ select exists(select 1 from private.account_suspensions s
          where s.user_id=auth.uid() and s.revoked_at is null and s.expires_at>now()) $suspended$;
      revoke all on function private.message_allowed(uuid,uuid),private.account_is_suspended() from public;
      grant usage on schema private to authenticated;
      grant execute on function private.message_allowed(uuid,uuid),private.account_is_suspended() to authenticated;
      alter policy send_chat on public.direct_messages with check
        (sender_id=public.fixture_uid() and private.message_allowed(sender_id,recipient_id));
      create policy suspension_insert_guard on public.direct_messages as restrictive
        for insert to authenticated with check (not (select private.account_is_suspended()));
      create policy suspension_update_guard on public.direct_messages as restrictive
        for update to authenticated using (not (select private.account_is_suspended()))
        with check (not (select private.account_is_suspended()));
      create table public.chat_photos(message_id uuid primary key references public.direct_messages(id) on delete cascade,
        author uuid not null, viewer uuid not null, jpeg text not null);
      alter table public.chat_photos enable row level security;
      grant select,insert on public.chat_photos to authenticated;
      -- Mirror the production photo policies, including the message binding.
      create policy fixture_photo_read on public.chat_photos for select to authenticated
        using ((select auth.uid())=author or (select auth.uid())=viewer);
      create policy fixture_photo_insert on public.chat_photos for insert to authenticated
        with check(author=(select auth.uid()) and exists (
          select 1 from public.direct_messages m where m.id=chat_photos.message_id
          and m.sender_id=chat_photos.author and m.recipient_id=chat_photos.viewer
          and pg_catalog.left(m.body,1)='📷'));
      create function public.send_chat_photo(mid uuid,target uuid,caption text,picture text)
        returns void language plpgsql set search_path to '' as $$
        begin
          insert into public.direct_messages(id,sender_id,recipient_id,body) values(mid,auth.uid(),target,caption);
          insert into public.chat_photos(message_id,author,viewer,jpeg) values(mid,auth.uid(),target,picture);
        end; $$;
      revoke all on function public.send_chat_photo(uuid,uuid,text,text) from public;
      grant execute on function public.send_chat_photo(uuid,uuid,text,text) to authenticated;
      commit;""")
    command = ["docker", "run", "--rm", "-d", "--name", CONTAINER, "--network", "host",
               "-e", f"PGRST_DB_URI=postgres://chat_http_authenticator:{PASSWORD}@127.0.0.1:{port}/zazimo_chat_fixture",
               "-e", "PGRST_DB_SCHEMAS=public", "-e", "PGRST_DB_ANON_ROLE=anon",
               "-e", "PGRST_SERVER_HOST=127.0.0.1", "-e", "PGRST_SERVER_PORT=38082",
               "-e", f"PGRST_JWT_SECRET={SECRET}", IMAGE]
    subprocess.run(command, check=True, timeout=90)
    try:
        for _ in range(30):
            try:
                if request("/direct_messages?limit=1", jwt=token(A))[0] == 200:
                    break
            except (OSError, ValueError):
                pass
            time.sleep(1)
        else:
            raise RuntimeError("PostgREST did not become ready")
        run_cases()
        print(f"Direct-message PostgREST HTTP regression: {checks} checks passed")
    except Exception:
        subprocess.run(["docker", "logs", "--tail", "30", CONTAINER], check=False, timeout=10)
        raise
    finally:
        subprocess.run(["docker", "rm", "-f", CONTAINER], check=False, timeout=15)


if __name__ == "__main__":
    main()
