"""Real community-photo upload acceptance, only on a fresh isolated CI stack.
Exercise the exact existing draft with local Auth, Storage and PostgREST.
No hosted credentials, configured project or real member data.
"""
import base64, hashlib, http.client, json, os, re, runpy, secrets, subprocess, tempfile, time, uuid
from pathlib import Path
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
H = runpy.run_path(str(HERE / "beta-group-journey-local.py"))
require, checked, local_config, call, sql = (H[x] for x in ("require", "checked", "local_config", "call", "sql"))
PHOTO = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC")
BUCKET = "community-photos"

def install():
    H["install"]()
    sql((HERE / "community-photo-storage-fixture.sql").read_text())
    require(sql("select not public and file_size_limit=5242880 from storage.buckets where id='community-photos'") == "t", "Private bucket fixture missing")
    sql("notify pgrst, 'reload schema';")

def object_path(group, actor, name):
    require(str(uuid.UUID(group)) == group and str(uuid.UUID(actor)) == actor, "Invalid local fixture identity")
    require(re.fullmatch(r"[a-z0-9-]+[.]png", name) is not None, "Invalid local filename")
    return "/".join(quote(x, safe="") for x in (group, actor, name))

def storage(key, token, route, body=None, mime=None):
    require(route.startswith("/storage/v1/"), "Local Storage route required")
    headers = {"apikey": key, "Authorization": "Bearer " + token}
    if mime:
        headers.update({"Content-Type": mime, "x-upsert": "false"})
    conn = http.client.HTTPConnection("127.0.0.1", 54321, timeout=20)
    try:
        conn.request("POST" if body is not None else "GET", route, body, headers)
        res = conn.getresponse()
        raw = res.read()
        require(not 300 <= res.status < 400, "Local Storage redirected")
        return res.status, raw
    finally:
        conn.close()

def ok(status):
    return status in (200, 201, 204)

def denied(response, label):
    status, raw = response
    require(status in (400, 401, 403, 404), label + ": unexpected HTTP " + str(status))
    try:
        data = json.loads(raw)
    except ValueError:
        raise RuntimeError(label + ": non-JSON denial") from None
    require(isinstance(data, dict) and not data.get("signedURL") and not data.get("signedUrl"), label + ": unexpected signed response")

def upload(key, token, path):
    return storage(key, token, "/storage/v1/object/" + BUCKET + "/" + path, PHOTO, "image/png")

def sign(key, token, path):
    return storage(key, token, "/storage/v1/object/sign/" + BUCKET + "/" + path, b'{"expiresIn":60}', "application/json")

def signed_bytes(key, token, path):
    status, raw = sign(key, token, path)
    require(ok(status), "Authorized fresh signing failed: HTTP " + str(status))
    data = json.loads(raw)
    signed = data.get("signedURL") or data.get("signedUrl")
    require(isinstance(signed, str) and signed.startswith("/object/sign/" + BUCKET + "/" + path + "?"), "Unexpected local signed path")
    status, raw = storage(key, token, "/storage/v1" + signed)
    require(status == 200 and raw == PHOTO, "Authorized original bytes mismatch")


# Release-rehearsal assertions use only the disposable loopback database.
# Pin the already-reviewed draft: this is not a new migration or deployment.
POLICY_SNAPSHOT = """select jsonb_build_object(
  'policies', (select jsonb_object_agg(p.polname, jsonb_build_object(
    'oid', p.oid, 'command', p.polcmd, 'permissive', p.polpermissive,
    'roles', p.polroles::text, 'using', pg_get_expr(p.polqual,p.polrelid),
    'check', pg_get_expr(p.polwithcheck,p.polrelid)))
    from pg_policy p where p.polrelid='storage.objects'::regclass),
  'relation', (select jsonb_build_object('acl', c.relacl::text,
    'owner', c.relowner, 'rls', c.relrowsecurity, 'force_rls', c.relforcerowsecurity)
    from pg_class c where c.oid='storage.objects'::regclass),
  'bucket', (select to_jsonb(b) from storage.buckets b where id='community-photos'),
  'objects', (select coalesce(jsonb_agg(to_jsonb(o) order by o.id),'[]'::jsonb)
    from storage.objects o where bucket_id='community-photos')
)::text;"""

def assert_only_upload_check_changed(before, after):
    require(set(before) == set(after), "Snapshot shape changed")
    for key in ("relation", "bucket", "objects"):
        require(before[key] == after[key], "Unexpected change to " + key)
    old_policies, new_policies = before["policies"], after["policies"]
    require(set(old_policies) == set(new_policies), "Policy inventory changed")
    for name in old_policies:
        old, new = old_policies[name], new_policies[name]
        if name != "community_photo_upload":
            require(old == new, "Unrelated policy changed")
        else:
            require(old["check"] != new["check"], "Upload check did not change")
            require({k:v for k,v in old.items() if k != "check"} ==
                    {k:v for k,v in new.items() if k != "check"},
                    "Upload policy metadata or authority changed")
    require("community_photo_upload" in old_policies, "Expected upload policy missing")

def rehearse_policy_release():
    raw = (ROOT / "supabase/drafts/community_photo_owner_path.sql").read_bytes()
    require(hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
            == "274dd7c813f6c7644aa54b1e37dfff2305084677", "Reviewed SQL blob drift")
    migration = raw.decode("utf-8")
    require(re.findall(r"(?im)^\s*(begin|commit|rollback)\s*;\s*$", migration)
            == ["begin", "commit"], "Unexpected migration transaction boundaries")
    require(migration.rstrip().endswith("commit;"), "Missing final commit")
    before = json.loads(sql(POLICY_SNAPSHOT))
    require(before["relation"]["rls"] and len(before["objects"]) == 1
            and before["bucket"]["public"] is False, "Unexpected local rehearsal baseline")
    # Inspect the exact change inside its transaction, then deliberately roll back.
    probe = migration.rstrip().removesuffix("commit;") + POLICY_SNAPSHOT + "\nrollback;\n"
    preview = json.loads(sql(probe))
    assert_only_upload_check_changed(before, preview)
    require(json.loads(sql(POLICY_SNAPSHOT)) == before, "Rollback changed the baseline")
    sql(migration)
    committed = json.loads(sql(POLICY_SNAPSHOT))
    assert_only_upload_check_changed(before, committed)
    require(committed == preview, "Committed state differs from rollback rehearsal")
    sql(migration)
    require(json.loads(sql(POLICY_SNAPSHOT)) == committed, "Exact repeat changed state")
    print("PASS: exact policy rollback and repeat preserve private bucket, original object, grants and unrelated policies", flush=True)

def exercise(cfg):
    key, admin = cfg["ANON_KEY"], cfg["SERVICE_ROLE_KEY"]
    ids, tokens = [], []
    for _ in range(3):
        creds = {"email": "group-photo-" + uuid.uuid4().hex + "@example.test", "password": secrets.token_urlsafe(27) + "Aa1!"}
        status, user = call("/auth/v1/admin/users", admin, admin, {**creds, "email_confirm": True})
        require(ok(status) and user.get("id"), "Disposable Auth creation failed")
        uid = str(uuid.UUID(user["id"]))
        status, login = call("/auth/v1/token?grant_type=password", key, key, creds)
        require(status == 200 and login["user"]["id"] == uid, "Disposable login failed")
        ids.append(uid); tokens.append(login["access_token"])
    require(len(set(ids)) == 3 and len(set(tokens)) == 3, "Distinct local identities required")
    group = str(uuid.uuid4())
    sql("insert into public.profiles(id,display_name,interests) values " +
        ",".join("('%s','Fixture alias %s',array['Hiking'])" % (uid, i) for i, uid in enumerate(ids)) + ";" +
        f"insert into public.community_groups(id,owner_id,name) values ('{group}','{ids[0]}','Isolated photo group');")
    for _ in range(30):
        if call("/rest/v1/community_groups?select=id&limit=1", key, tokens[0])[0] == 200:
            break
        time.sleep(0.5)
    else:
        raise RuntimeError("Local PostgREST schema unavailable")
    require(ok(call("/rest/v1/community_members", key, tokens[1], {"group_id": group, "user_id": ids[1]}, prefer="return=minimal")[0]), "Member join failed")
    require(sql(f"select count(*) from public.community_members where group_id='{group}' and user_id='{ids[0]}'") == "0", "Owner-only fixture must not have a member row")
    owner_path = object_path(group, ids[0], "owner-photo.png")
    member_path = object_path(group, ids[1], "member-photo.png")
    denied(upload(key, tokens[0], owner_path), "Original owner-only behavior")
    require(ok(upload(key, tokens[1], member_path)[0]), "Existing member upload failed before migration")
    require(sql("select count(*) from storage.objects where bucket_id='community-photos'") == "1", "Unexpected original object count")
    print("PASS: original owner-only failure reproduced; member upload preserved", flush=True)

    rehearse_policy_release()
    require(ok(upload(key, tokens[0], owner_path)[0]), "Corrected owner-only upload failed")
    denied(upload(key, tokens[2], object_path(group, ids[2], "outsider-photo.png")), "Nonmember upload")
    denied(upload(key, tokens[1], object_path(group, ids[0], "mismatch.png")), "Wrong owner folder")
    denied(upload(key, key, object_path(group, ids[0], "anonymous.png")), "Anonymous upload")
    denied(sign(key, tokens[0], owner_path), "Unpublished object signing")
    for i, path in enumerate((owner_path, member_path)):
        status, _ = call("/rest/v1/community_posts", key, tokens[i],
                         {"group_id": group, "author_id": ids[i], "body": "Isolated photo", "photo_path": path}, prefer="return=minimal")
        require(ok(status), "Actual photo post insert failed")
    signed_bytes(key, tokens[0], member_path)
    signed_bytes(key, tokens[1], owner_path)
    denied(sign(key, tokens[2], owner_path), "Nonmember fresh signing")
    denied(sign(key, key, owner_path), "Anonymous fresh signing")
    print("PASS: exact correction accepts owner-only and member posts; private read boundary preserved", flush=True)
    require(ok(call(f"/rest/v1/community_members?group_id=eq.{group}&user_id=eq.{ids[1]}", key, tokens[1], method="DELETE", prefer="return=minimal")[0]), "Member departure failed")
    require(sql(f"select count(*) from public.community_members where group_id='{group}'") == "0", "Departure did not persist")
    denied(sign(key, tokens[1], owner_path), "Departed member fresh signing")
    denied(upload(key, tokens[1], object_path(group, ids[1], "after-leave.png")), "Departed member upload")
    signed_bytes(key, tokens[0], member_path)
    require(sql("select count(*) from storage.objects where bucket_id='community-photos'") == "2", "Unexpected Storage mutation")
    require(sql(f"select count(*) from public.community_posts where group_id='{group}'") == "2", "Unexpected post mutation")
    print("PASS: fresh access revoked on departure; owner and both original objects preserved", flush=True)

def main():
    require(os.getenv("GITHUB_ACTIONS") == "true" and os.getenv("RUNNER_ENVIRONMENT") == "github-hosted", "Disposable GitHub-hosted runner required")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="community-photo-real-") as work:
        def cli(*args):
            return subprocess.run(["supabase", *args], cwd=work, capture_output=True, text=True, timeout=600,
                                  env={k: os.environ[k] for k in ("PATH", "HOME", "CI") if k in os.environ})
        checked(cli("init"), "Local initialization failed")
        try:
            checked(cli("start", "-x", "studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor"), "Local startup failed")
            cfg = local_config(checked(cli("status", "-o", "json"), "Local status failed").stdout)
            install()
            exercise(cfg)
        finally:
            checked(cli("stop", "--no-backup"), "Could not discard local stack")
            print("PASS: disposable Auth, Storage and group fixtures discarded", flush=True)

if __name__ == "__main__":
    main()
