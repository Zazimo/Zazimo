"""Real PostgREST HTTP contract for quota #55, using disposable CI PostgreSQL.
Local JWT subjects/keys are fixture values, never Supabase accounts or credentials.
Not hosted Supabase acceptance or a production migration.
"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import base64
import hashlib
import hmac
import json
import os
import subprocess
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:38083"
SECRET = "quota-ci-only-local-signing-key-not-production-20261216"
PASSWORD = "quota-http-fixture-only"
CONTAINER = "zazimo-quota-http-fixture"
IMAGE = "postgrest/postgrest:v14.18"
checks = 0


def require(condition, label):
    global checks
    if not condition:
        raise AssertionError(label)
    checks += 1


def uid(n):
    return f"00000000-0000-4000-8000-{n:012d}"


def sql(statement):
    return subprocess.run(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", statement],
        capture_output=True, text=True, timeout=15, check=True
    ).stdout.strip()


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def token(subject=None, *, secret=SECRET):
    claims = {"role": "authenticated", "exp": int(time.time()) + 600}
    if subject is not None:
        claims["sub"] = uid(subject)
    parts = b".".join(b64(json.dumps(obj).encode()) for obj in
                      ({"alg": "HS256", "typ": "JWT"}, claims))
    return (parts + b"." + b64(hmac.new(secret.encode(), parts, hashlib.sha256).digest())).decode()


def request(path, body=None, jwt=None, method=None, prefer=None):
    headers = {"Accept": "application/json"}
    if jwt:
        headers["Authorization"] = "Bearer " + jwt
    if prefer:
        headers["Prefer"] = prefer
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            status, raw = response.status, response.read()
    except urllib.error.HTTPError as error:
        status, raw = error.code, error.read()
    return status, json.loads(raw) if raw else None


def count(actor):
    return int(sql(f"select count(*) from private.new_contact_log where user_id='{uid(actor)}'"))


def send(a, b, mid, **options):
    return request("/direct_messages", {"id": uid(mid), "sender_id": uid(a),
                    "recipient_id": uid(b), "body": "contact " + str(b)}, token(a), **options)


def friendship(a, b):
    return "/friendships?requester_id=eq." + uid(a) + "&recipient_id=eq." + uid(b)


def pending(a, b):
    return request("/friendships", {"requester_id": uid(a), "recipient_id": uid(b)}, token(a))


def accept(a, b, actor=None):
    return request(friendship(a, b), {"status": "accepted"}, token(b if actor is None else actor),
                   "PATCH", "return=representation")


def quota_error(response):
    status, payload = response
    return status == 400 and isinstance(payload, dict) and payload.get("message") == "Free: daily new contact limit reached"


def run_cases():
    a = 4000
    peers = list(range(4001, 4007))
    sql("insert into public.push_subscriptions(id,user_id) values " +
        ",".join(f"('{uid(14000+i)}','{uid(b)}')" for i,b in enumerate(peers,1)))
    for b in peers:
        require(pending(a,b)[0] == 201, "pending friend request allowed")
    require(count(a) == 0, "six pending requests consume no established contact slots")
    require(accept(a, peers[0], actor=a) == (200, []), "requester cannot self-accept")
    require(accept(a, peers[0], actor=4099) == (200, []), "third party cannot accept")
    for b in peers[:4]:
        status, rows = accept(a,b)
        require(status == 200 and len(rows) == 1 and rows[0]["status"] == "accepted",
                "recipient accepts and requester is charged")
    require(count(a) == 4 and all(count(b) == 0 for b in peers), "only requester spends quota")
    photo = {"mid": uid(4505), "target": uid(peers[4]), "caption": "📷 quota fixture",
             "picture": "/9j/AAAAAAAAAAAA"}
    require(request("/rpc/send_chat_photo", {**photo, "picture": "bad"}, token(a))[0] == 400,
            "invalid attachment rolls back the fifth contact")
    require(request("/rpc/send_chat_photo", {**photo, "caption": "missing marker"}, token(a))[0] == 403,
            "photo RLS failure rolls back the first insert")
    require(count(a) == 4, "failed photo calls leave quota unchanged")
    require(sql(f"select count(*) from public.direct_messages where id='{photo['mid']}'") == "0",
            "failed photo calls leave no message")
    require(sql(f"select count(*) from private.push_delivery_queue where subscription_id='{uid(14005)}' and category='message'") == "0",
            "failed photo calls leave no message push")
    require(request("/rpc/send_chat_photo", photo, token(a))[0] in (200,204), "same ID can retry successfully")
    require(count(a) == 5, "photo RPC spends the fifth slot")
    require(request("/rpc/send_chat_photo", photo, token(a))[0] == 409, "committed photo retry cannot duplicate")
    require(count(a) == 5, "duplicate photo does not spend quota")
    path = "/chat_photos?message_id=eq." + photo["mid"]
    require(len(request(path, jwt=token(peers[4]))[1]) == 1, "recipient can read attachment")
    require(request(path, jwt=token(peers[5])) == (200,[]), "unrelated user cannot read attachment")
    require(request(path)[0] in (401,403), "anonymous cannot read attachment")
    status, rows = accept(a,peers[4])
    require(status == 200 and len(rows) == 1 and count(a) == 5, "same-pair acceptance is idempotent")
    require(quota_error(accept(a,peers[5])), "sixth acceptance rejected at acceptance time")
    status, rows = request(friendship(a,peers[5]), jwt=token(peers[5]))
    require(status == 200 and len(rows) == 1 and rows[0]["status"] == "pending",
            "sixth acceptance remains pending")
    require(quota_error(send(a,peers[5],4506)), "sixth direct message rejected")
    retry = {"id": photo["mid"], "sender_id": uid(a), "recipient_id": uid(peers[5]), "body": "retry"}
    require(request("/direct_messages?on_conflict=id", retry, token(a),
                    prefer="resolution=ignore-duplicates")[0] in (200,201,204),
            "ignore-duplicates conflict is a harmless no-op at the cap")
    require(count(a) == 5, "conflict skip cannot charge the sixth slot")
    require(sql(f"select count(*) from public.direct_messages where sender_id='{uid(a)}' and recipient_id='{uid(peers[5])}'") == "0",
            "rejected sixth contact leaves no message")
    require(send(peers[0],a,4510)[0] == 201 and count(peers[0]) == 0,
            "accepted inbound contact reply remains exempt")
    sql(f"update private.new_contact_log set created_at=now()-interval '25 hours' where user_id='{uid(a)}' and recipient_id='{uid(peers[0])}'")
    status, rows = accept(a,peers[5])
    require(status == 200 and len(rows) == 1 and rows[0]["status"] == "accepted",
            "explicit retry succeeds after rolling slot expires")
    require(count(a) == 6 and all(count(b) == 0 for b in peers), "history retained; recipient never charged")

    premium = 4100
    sql(f"insert into public.premium_entitlements values('{uid(premium)}',now()+interval '1 hour')")
    for i in range(1,7):
        require(send(premium,4100+i,4600+i)[0] == 201, "Premium exempt from five-contact cap")
    require(count(premium) == 6, "Premium contact history still recorded")
    forged = {"id": uid(4700), "sender_id": uid(4200), "recipient_id": uid(4201), "body": "forged"}
    require(request("/direct_messages", forged, token(4202))[0] >= 400, "sender spoof rejected")
    require(request("/direct_messages", forged, token())[0] >= 400, "missing subject rejected")
    require(request("/direct_messages", forged)[0] in (401,403), "anonymous insert denied")
    require(request("/direct_messages", forged, token(4200, secret=SECRET+"wrong"))[0] == 401, "invalid JWT rejected")
    require(count(4200) == 0, "invalid identities cannot spend another user's quota")

    actor = 4300
    for i in range(1,5):
        require(send(actor,4300+i,4800+i)[0] == 201, "race fixture creates four contacts")
    require(pending(actor,4305)[0] == 201, "race fixture pending fifth acceptance")
    with ThreadPoolExecutor(max_workers=2) as pool:
        x = pool.submit(accept,actor,4305)
        y = pool.submit(send,actor,4306,4806)
        results = [x.result(), y.result()]
    require(sum(200 <= result[0] < 300 for result in results) == 1 and
            sum(quota_error(result) for result in results) == 1,
            "real HTTP concurrent DM and acceptance compete for the last slot: " + repr(results))
    require(count(actor) == 5 and count(4305) == 0, "HTTP race preserves the cap and recipient exemption")


def main():
    require(os.getenv("GITHUB_ACTIONS") == "true" and os.getenv("PGHOST") == "127.0.0.1"
            and os.getenv("PGDATABASE") == "zazimo_unified_contact_test"
            and os.getenv("PGUSER") == "postgres" and os.getenv("PGPASSWORD") == "local-fixture-only",
            "Refusing non-CI database")
    require(sql("select current_database()='zazimo_unified_contact_test' and current_user='postgres'") == "t",
            "Fixture identity")
    port = int(os.environ["PGPORT"])
    require(0 < port < 65536, "Expected local fixture port")
    dependency = Path(__file__).with_name("unified-contact-chat-dependencies.sql")
    subprocess.run(["psql","-X","-v","ON_ERROR_STOP=1","-f",str(dependency)],check=True,timeout=30)
    sql("create role quota_http_authenticator login noinherit password 'quota-http-fixture-only'; "
        "grant anon, authenticated to quota_http_authenticator;")
    cmd = ["docker","run","--rm","-d","--name",CONTAINER,"--network","host",
           "-e",f"PGRST_DB_URI=postgres://quota_http_authenticator:{PASSWORD}@127.0.0.1:{port}/zazimo_unified_contact_test",
           "-e","PGRST_DB_SCHEMAS=public","-e","PGRST_DB_ANON_ROLE=anon",
           "-e","PGRST_SERVER_HOST=127.0.0.1","-e","PGRST_SERVER_PORT=38083",
           "-e",f"PGRST_JWT_SECRET={SECRET}",IMAGE]
    subprocess.run(cmd,check=True,timeout=90)
    try:
        for _ in range(30):
            try:
                if request("/direct_messages?limit=1", jwt=token(4000))[0] == 200:
                    break
            except (OSError,ValueError):
                pass
            time.sleep(1)
        else:
            raise RuntimeError("PostgREST did not become ready")
        run_cases()
        print(f"Unified contact PostgREST regression: {checks} checks passed")
    except Exception:
        subprocess.run(["docker","logs","--tail","30",CONTAINER],check=False,timeout=10)
        raise
    finally:
        subprocess.run(["docker","rm","-f",CONTAINER],check=False,timeout=15)


if __name__ == "__main__":
    main()
