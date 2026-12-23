"""Photo-like quota HTTP contract using disposable PostgreSQL and PostgREST.
Only local synthetic IDs and JWTs; never hosted users or credentials.
"""
from concurrent.futures import ThreadPoolExecutor
import base64
import hashlib
import hmac
import json
import os
import subprocess
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:38084"
SECRET = "photo-like-ci-only-local-signing-key-not-production-20261217"
PASSWORD = "photo-like-http-fixture-only"
CONTAINER = "zazimo-like-http-fixture"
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
    return int(sql(f"select count(*) from private.photo_like_log where user_id='{uid(actor)}'"))


def rows(actor):
    return int(sql(f"select count(*) from public.profile_photo_likes where user_id='{uid(actor)}'"))


def like(a,b,**options):
    return request("/profile_photo_likes",{"user_id":uid(a),"profile_id":uid(b)},token(a),**options)


def pair(a,b):
    return "/profile_photo_likes?user_id=eq."+uid(a)+"&profile_id=eq."+uid(b)


def quota_error(response):
    status,payload=response
    return status==400 and isinstance(payload,dict) and payload.get("message")=="Free: daily photo like limit reached"


def run_cases():
    a=9
    require(request("/profile_photo_likes?limit=1")[0] in (401,403),"anonymous select denied")
    require(request("/profile_photo_likes",{"user_id":uid(a),"profile_id":uid(20)})[0] in (401,403),"anonymous insert denied")
    require(request("/profile_photo_likes",{"user_id":uid(a),"profile_id":uid(20)},token(a,secret="wrong-local-signing-key"))[0]==401,"invalid JWT rejected")
    require(request("/profile_photo_likes",{"user_id":uid(a),"profile_id":uid(20)},token())[0]==403,"missing subject denied")
    require(request("/profile_photo_likes",{"user_id":uid(16),"profile_id":uid(20)},token(a))[0]==403,"foreign liker denied")
    require(like(a,a)[0]==400,"self-like denied")
    require(like(a,40)[0]==403,"missing avatar denied")
    require(request("/profile_photo_likes",{"user_id":uid(a),"profile_id":uid(20),"created_at":"2000-01-01T00:00:00Z"},token(a))[0]==403,"client timestamp denied")
    for blocker,blocked in ((a,20),(20,a)):
        sql(f"insert into public.user_blocks values('{uid(blocker)}','{uid(blocked)}')")
        require(like(a,20)[0]==403,"both block directions denied")
        sql(f"delete from public.user_blocks where blocker_id='{uid(blocker)}' and blocked_id='{uid(blocked)}'")
    require(count(a)==0 and rows(a)==0,"denied writes leave no like or ledger")
    for b in range(20,25):
        require(like(a,b)[0]==201,"actual Free like allowed")
    require(count(a)==5 and rows(a)==5,"exactly five successful likes")
    path="/profile_photo_likes?on_conflict=user_id,profile_id"
    status,payload=request(path,{"user_id":uid(a),"profile_id":uid(20)},token(a),
                           prefer="resolution=ignore-duplicates,return=representation")
    require(status in (200,201) and payload==[],"idempotent REST conflict at cap remains a no-op")
    require(count(a)==5 and rows(a)==5,"no-op retry does not spend quota")
    require(quota_error(like(a,25)),"sixth actual Free like rejected")
    require(request(pair(a,20),jwt=token(a))[0]==200,"owner reads like")
    require(len(request(pair(a,20),jwt=token(20))[1])==1,"recipient reads like")
    require(request(pair(a,20),jwt=token(26))==(200,[]),"unrelated user cannot read like")
    require(request(pair(a,20),jwt=token(20),method="DELETE",prefer="return=representation")== (200,[]),"recipient cannot delete sender's like")
    require(request(pair(a,20),{"profile_id":uid(25)},token(a),method="PATCH")[0]==403,"client cannot update like")
    require(count(a)==5 and rows(a)==5,"denied actions do not alter quota or likes")
    status,payload=request(pair(a,20),jwt=token(a),method="DELETE",prefer="return=representation")
    require(status==200 and len(payload)==1,"sender can unlike")
    require(count(a)==5 and rows(a)==4,"unlike does not refund rolling usage")
    require(quota_error(like(a,20)),"unlike/re-like at cap rejected")
    sql(f"update private.photo_like_log set created_at=now()-interval '25 hours' where ctid=(select ctid from private.photo_like_log where user_id='{uid(a)}' limit 1)")
    require(like(a,20)[0]==201 and count(a)==6 and rows(a)==5,"expired slot can be reused")

    batch=[{"user_id":uid(16),"profile_id":uid(b)} for b in range(20,26)]
    require(quota_error(request("/profile_photo_likes",batch,token(16))),"over-quota REST batch rejected")
    require(count(16)==0 and rows(16)==0,"entire REST batch rolled back")
    sql(f"insert into public.premium_entitlements values('{uid(17)}',now()+interval '1 hour'),('{uid(18)}',now()-interval '1 hour')")
    for b in range(20,26):
        require(like(17,b)[0]==201,"Premium exempt from daily cap")
    require(count(17)==6 and rows(17)==6,"Premium still records actual usage")
    for b in range(20,25):
        require(like(18,b)[0]==201,"expired Premium gets Free slots")
    require(quota_error(like(18,25)) and count(18)==5,"expired Premium obeys Free cap")
    for b in range(20,24):
        require(like(19,b)[0]==201,"prepare one remaining slot")
    with ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(lambda target:like(19,target),(24,25)))
    require(sum(s==201 for s,_ in results)==1 and sum(quota_error(x) for x in results)==1,
            "concurrent HTTP requests cannot overspend last slot")
    require(count(19)==5 and rows(19)==5,"concurrent ledger and like rows agree")

    # Two retries for the same final slot must agree on one committed row.
    # A conflict at four likes must not prevent the fifth distinct like.
    owner=28
    for target in range(20,24):
        require(like(owner,target)[0]==201,"prepare four likes for a same-target retry")

    def retry_like(target):
        return request(path,{"user_id":uid(owner),"profile_id":uid(target)},token(owner),
                       prefer="resolution=ignore-duplicates,return=representation")

    status,payload=retry_like(20)
    require(status in (200,201) and payload==[] and count(owner)==4 and rows(owner)==4,
            "a duplicate used the fifth slot")
    with ThreadPoolExecutor(max_workers=2) as pool:
        results=list(pool.map(retry_like,(24,24)))
    require(all(status in (200,201) and isinstance(payload,list) for status,payload in results),
            "concurrent idempotent retries must both succeed")
    require(sorted(len(payload) for _,payload in results)==[0,1],
            "expected one new like and one no-op")
    inserted=next(payload[0] for _,payload in results if payload)
    require(inserted["user_id"]==uid(owner) and inserted["profile_id"]==uid(24),
            "retry returned a different like")
    require(quota_error(like(owner,25)) and count(owner)==5 and rows(owner)==5,
            "same-target retries must charge exactly once and deny a sixth distinct like")


def main():
    require(os.getenv("GITHUB_ACTIONS")=="true" and os.getenv("PGHOST")=="127.0.0.1"
            and os.getenv("PGDATABASE")=="zazimo_fixture" and os.getenv("PGUSER")=="postgres"
            and os.getenv("PGPASSWORD")=="local_fixture_only","refusing non-CI database")
    require(sql("select current_database()='zazimo_fixture' and current_user='postgres'")=="t","fixture identity")
    port=int(os.environ["PGPORT"])
    require(0<port<65536,"local fixture port")
    sql("create role photo_like_http_authenticator login noinherit password 'photo-like-http-fixture-only'; "
        "grant anon, authenticated to photo_like_http_authenticator;")
    cmd=["docker","run","--rm","-d","--name",CONTAINER,"--network","host",
         "-e",f"PGRST_DB_URI=postgres://photo_like_http_authenticator:{PASSWORD}@127.0.0.1:{port}/zazimo_fixture",
         "-e","PGRST_DB_SCHEMAS=public","-e","PGRST_DB_ANON_ROLE=anon",
         "-e","PGRST_SERVER_HOST=127.0.0.1","-e","PGRST_SERVER_PORT=38084",
         "-e",f"PGRST_JWT_SECRET={SECRET}",IMAGE]
    subprocess.run(cmd,check=True,timeout=90)
    try:
        for _ in range(30):
            try:
                if request("/profile_photo_likes?limit=1",jwt=token(9))[0]==200:
                    break
            except (OSError,ValueError):
                pass
            time.sleep(1)
        else:
            raise RuntimeError("PostgREST did not become ready")
        run_cases()
        print(f"Photo-like PostgREST regression: {checks} checks passed")
    except Exception:
        subprocess.run(["docker","logs","--tail","30",CONTAINER],check=False,timeout=10)
        raise
    finally:
        subprocess.run(["docker","rm","-f",CONTAINER],check=False,timeout=15)


if __name__=="__main__":
    main()
