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

    # A conversation already initiated by the invitee is an existing contact.
    # Check both orderings around the pending request and an otherwise full cap.
    owner, peer, other = 8300, 8301, 8302
    require(send(peer,owner,18301)[0] == 201 and pending(owner,peer)[0] == 201,
            "inbound DM before pending request")
    status, rows = accept(owner,peer)
    require(status == 200 and len(rows) == 1 and rows[0]["status"] == "accepted"
            and count(owner) == 0 and count(peer) == 1, "prior inbound DM is not billed again")
    for i in range(5):
        require(send(owner,8310+i,18310+i)[0] == 201, "five unrelated contacts still available")
    require(pending(owner,other)[0] == 201 and send(other,owner,18302)[0] == 201,
            "recipient initiates conversation after pending request")
    status, rows = accept(owner,other)
    require(status == 200 and len(rows) == 1 and rows[0]["status"] == "accepted"
            and count(owner) == 5 and count(other) == 1, "existing pair accepts at the cap")
    require(pending(owner,8303)[0] == 201 and quota_error(accept(owner,8303)),
            "sixth new contact remains subject to quota")



def install_catalog_acl_fixture():
    # Read/delete/receipt policies and grants are installed before #55.
    # Match the production friendship INSERT column grants for HTTP.
    # This is isolated CI schema, not hosted DDL or a proposed permission change.
    sql("""
      revoke insert(status) on public.friendships from authenticated;
    """)


def run_catalog_acl_cases():
    a, b, outsider, mid = 5100, 5101, 5102, 5199
    path = "/direct_messages?id=eq." + uid(mid)
    receipt = {"read_at": "2026-12-16T12:00:00Z"}
    require(sql("select not has_table_privilege('authenticated','public.direct_messages','TRUNCATE') "
                "and not has_table_privilege('anon','public.direct_messages','TRUNCATE') "
                "and not has_table_privilege('authenticated','public.direct_messages','UPDATE') "
                "and has_column_privilege('authenticated','public.direct_messages','read_at','UPDATE')") == "t",
            "production-shaped fixture has column-only read receipt and no client truncate")
    require(send(a,b,mid)[0] == 201 and count(a) == 1, "new message creates one contact")
    require(request(path, receipt, token(a), "PATCH", "return=representation") == (200, []),
            "sender cannot mark own outgoing message read")
    require(request(path, receipt, token(outsider), "PATCH", "return=representation") == (200, []),
            "unrelated user cannot mark message read")
    require(request(path, receipt, None, "PATCH")[0] in (401,403), "anonymous receipt denied")
    sql(f"insert into private.account_suspensions values('{uid(b)}',null,now()+interval '1 hour')")
    require(request(path, receipt, token(b), "PATCH", "return=representation") == (200, []),
            "suspended recipient cannot change receipt")
    require(sql(f"select read_at is null from public.direct_messages where id='{uid(mid)}'") == "t",
            "denied updates preserve unread state")
    sql(f"delete from private.account_suspensions where user_id='{uid(b)}'")
    # Match the browser's conditional receipt. One requested ID is absent.
    # Confirm the response is limited to the changed row and safe projection.
    mark = (f"/direct_messages?select=id,read_at&read_at=is.null&recipient_id=eq.{uid(b)}"
            f"&sender_id=eq.{uid(a)}&id=in.({uid(mid)},{uid(15199)})")
    status, rows = request(mark, receipt, token(b), "PATCH", "return=representation")
    require(status == 200 and len(rows) == 1 and set(rows[0]) == {"id", "read_at"}
            and rows[0]["id"] == uid(mid) and rows[0]["read_at"] is not None,
            "receipt confirms only the matching incoming message")
    require(request(mark, receipt, token(b), "PATCH", "return=representation") == (200, []),
            "already-read message produces no new confirmation")
    for patch in ({"body": "rewritten"}, {"sender_id": uid(outsider)},
                  {"recipient_id": uid(outsider)}, {"id": uid(5188)},
                  {"created_at": "2000-01-01T00:00:00Z"},
                  {**receipt, "body": "mixed write"}):
        require(request(path, patch, token(b), "PATCH")[0] == 403,
                "recipient cannot modify non-receipt columns")
    require(sql(f"select body from public.direct_messages where id='{uid(mid)}'") == "contact " + str(b),
            "denied mutations preserve message body")
    require(request(path, jwt=token(b), method="DELETE", prefer="return=representation") == (200, []),
            "recipient cannot delete sender's message")
    require(request(path, jwt=token(outsider), method="DELETE", prefer="return=representation") == (200, []),
            "unrelated user cannot delete message")
    status, rows = request(path, jwt=token(a), method="DELETE", prefer="return=representation")
    require(status == 200 and len(rows) == 1, "sender may delete own message")
    require(count(a) == 1, "message deletion cannot refund established contact quota")
    require(send(a,b,5198)[0] == 201 and count(a) == 1,
            "same pair remains idempotent after deleting prior conversation")
    require(request("/friendships", {"requester_id":uid(a), "recipient_id":uid(outsider),
                    "status":"accepted"}, token(a))[0] == 403,
            "client cannot insert friendship status explicitly")
    require(pending(a,outsider)[0] == 201, "default pending friendship still works")
    require(count(a) == 1, "pending friendship still does not charge contact quota")
    sql(f"insert into public.user_blocks values('{uid(outsider)}','{uid(a)}')")
    spam_before = sql(f"select count(*) from private.friend_request_log where user_id='{uid(outsider)}'")
    require(pending(outsider,a)[0] == 403,
            "blocked reverse pending request cannot bypass permissive sender policy")
    require(sql(f"select count(*) from private.friend_request_log where user_id='{uid(outsider)}'") == spam_before,
            "blocked pending request rolls back spam accounting")
    require(accept(a,outsider)[0] >= 400, "blocked recipient cannot establish contact")
    require(send(a,outsider,5197)[0] == 403 and count(a) == 1,
            "blocked DM denied without contact charge")
    sql(f"delete from public.user_blocks where blocker_id='{uid(outsider)}' and blocked_id='{uid(a)}'")
    require(accept(a,outsider)[0] == 200 and count(a) == 2 and count(outsider) == 0,
            "unblocked acceptance charges only requester")


def run_conditional_withdrawal_cases():
    a,b,c,outsider = 5300,5301,5302,5303
    require(pending(a,b)[0] == 201 and count(a) == 0,
            "pending request consumes no contact slot")
    path = friendship(a,b) + "&status=eq.pending"
    require(request(path,jwt=token(outsider),method="DELETE",prefer="return=representation") == (200,[]),
            "unrelated user cannot withdraw pending request")
    status, rows = request(path, jwt=token(b))
    require(status == 200 and len(rows) == 1, "read pending invitation ID")
    row_id = rows[0]["id"]
    # Match the browser's exact row ID, directed pair and observed status.
    exact = (f"/friendships?id=eq.{row_id}&requester_id=eq.{uid(a)}"
             f"&recipient_id=eq.{uid(b)}&status=eq.pending")
    wrong = (f"/friendships?id=eq.{row_id}&requester_id=eq.{uid(b)}"
             f"&recipient_id=eq.{uid(a)}&status=eq.pending")
    require(request(wrong, {"status":"accepted"}, token(b), "PATCH",
                    "return=representation") == (200, []),
            "reversed pair conditional acceptance is a no-op")
    require(request(wrong, jwt=token(a), method="DELETE",
                    prefer="return=representation") == (200, []),
            "reversed pair conditional withdrawal is a no-op")
    require(count(a) == 0 and count(b) == 0, "wrong pair consumes no quota")
    status, rows = request(exact, {"status":"accepted"}, token(b),
                           "PATCH", "return=representation")
    require(status == 200 and len(rows) == 1 and rows[0]["status"] == "accepted"
            and count(a) == 1 and count(b) == 0,
            "exact observed pair acceptance charges only requester")
    require(request(path,jwt=token(a),method="DELETE",prefer="return=representation") == (200,[]),
            "stale pending withdrawal cannot delete accepted friendship")
    require(request(path,jwt=token(b),method="DELETE",prefer="return=representation") == (200,[]),
            "stale pending rejection cannot delete accepted friendship")
    status,rows=request(friendship(a,b),jwt=token(b))
    require(status == 200 and len(rows) == 1 and rows[0]["status"] == "accepted",
            "accepted relation survives both stale requests")
    require(pending(a,c)[0] == 201 and count(a) == 1,
            "second pending request remains outside contact ledger")
    status,rows=request(friendship(a,c)+"&status=eq.pending",jwt=token(a),method="DELETE",prefer="return=representation")
    require(status == 200 and len(rows) == 1 and count(a) == 1,
            "real pending withdrawal removes only pending row without contact charge")
    require(accept(a,c) == (200,[]) and count(a) == 1,
            "withdrawn request cannot later be accepted")
    require(sql(f"select count(*) from private.friend_request_log where user_id='{uid(a)}'") == "2",
            "withdrawal does not refund independent anti-spam count")
    status,rows=request(friendship(a,b)+"&status=eq.accepted",jwt=token(a),method="DELETE",prefer="return=representation")
    require(status == 200 and len(rows) == 1 and count(a) == 1,
            "explicit accepted friendship removal preserves historical charge")



def run_atomic_batch_cases():
    # The SQL suite exercises these transactions directly. Exercise the
    # actual PostgREST statement/response contract as well: a failed batch
    # must leave all rows and quota history unchanged, not just return 400.
    uncapped, capped, recipient = 5400, 5410, 5420
    for i in range(1, 6):
        require(send(capped, capped+i, 15400+i)[0] == 201, "batch acceptance cap fixture")
    require(pending(uncapped,recipient)[0] == 201 and pending(capped,recipient)[0] == 201,
            "both incoming requests allowed independently of contact quota")
    path = (f"/friendships?recipient_id=eq.{uid(recipient)}"
            f"&requester_id=in.({uid(uncapped)},{uid(capped)})&status=eq.pending")
    require(quota_error(request(path, {"status":"accepted"}, token(recipient),
                                "PATCH", "return=representation")),
            "HTTP batch acceptance returns quota error when one requester is capped")
    status, rows = request(path, jwt=token(recipient))
    require(status == 200 and len(rows) == 2 and all(r["status"] == "pending" for r in rows),
            "HTTP batch failure preserves both pending invitations")
    require(count(uncapped) == 0 and count(capped) == 5 and count(recipient) == 0,
            "HTTP batch failure rolls back every quota charge")
    sql(f"update private.new_contact_log set created_at=clock_timestamp()-interval '25 hours' "
        f"where user_id='{uid(capped)}' and recipient_id='{uid(capped+1)}'")
    status, rows = request(path, {"status":"accepted"}, token(recipient),
                           "PATCH", "return=representation")
    require(status == 200 and len(rows) == 2 and all(r["status"] == "accepted" for r in rows),
            "explicit HTTP batch retry succeeds once a rolling slot expires")
    require(count(uncapped) == 1 and count(capped) == 6 and count(recipient) == 0,
            "batch retry charges each requester once and never the recipient")
    require(request(path, {"status":"accepted"}, token(recipient),
                    "PATCH", "return=representation") == (200, []),
            "stale conditional batch retry is a no-op")
    require(count(uncapped) == 1 and count(capped) == 6 and count(recipient) == 0,
            "stale retry leaves ledger unchanged")
    require(sql(f"select count(*) from private.friend_request_log "
                f"where user_id in ('{uid(uncapped)}','{uid(capped)}')") == "2",
            "acceptance never consumes or refunds pending-request spam accounting")

    sender = 5500
    for i in range(1, 5):
        require(send(sender,sender+i,15500+i)[0] == 201, "batch DM cap fixture")
    sql("insert into public.push_subscriptions(id,user_id) values "
        f"('{uid(15515)}','{uid(5505)}'),('{uid(15516)}','{uid(5506)}')")
    def message(mid, peer, body):
        return {"id":uid(mid), "sender_id":uid(sender), "recipient_id":uid(peer), "body":body}
    payload = [message(15505,5505,"batch first"), message(15506,5506,"batch second")]
    require(quota_error(request("/direct_messages",payload,token(sender),
                                prefer="return=representation")),
            "HTTP batch DM to two new contacts fails with one slot left")
    require(count(sender) == 4, "failed HTTP batch DM leaves quota unchanged")
    require(sql(f"select count(*) from public.direct_messages where id in "
                f"('{uid(15505)}','{uid(15506)}')") == "0",
            "failed HTTP batch DM leaves neither message")
    require(sql(f"select count(*) from private.push_delivery_queue where subscription_id in "
                f"('{uid(15515)}','{uid(15516)}') and category='message'") == "0",
            "failed HTTP batch DM leaves no queued push")
    # Two distinct messages to one previously unseen peer use just one slot.
    payload[1]["recipient_id"] = uid(5505)
    status, rows = request("/direct_messages",payload,token(sender),prefer="return=representation")
    require(status == 201 and len(rows) == 2 and {r["id"] for r in rows} == {uid(15505),uid(15506)},
            "HTTP batch DM to one new contact inserts both messages")
    require(count(sender) == 5, "same-peer HTTP batch consumes only one contact slot")
    require(quota_error(send(sender,5506,15507)), "sixth distinct contact still rejected")
    require(count(sender) == 5, "failed subsequent HTTP send preserves quota")


def run_friendship_snapshot_cases():
    # Seed only the disposable fixture, not Auth accounts. A member can have
    # more than 200 incoming requests accumulated over time. Add a foreign
    # pair and one outgoing request to exercise the exact browser query.
    actor, peer = 6000, 9000
    sql("insert into public.friendships(id,requester_id,recipient_id) "
        "select private.fixture_id(6100+i),private.fixture_id(7000+i),"
        "private.fixture_id(6000) from generate_series(0,199) i; "
        "insert into public.friendships(id,requester_id,recipient_id) values "
        f"('{uid(6300)}','{uid(actor)}','{uid(peer)}'),"
        f"('{uid(6150+1000)}','{uid(9001)}','{uid(9002)}')")
    query = ("/friendships?select=id,requester_id,recipient_id,status"
             f"&or=(requester_id.eq.{uid(actor)},recipient_id.eq.{uid(actor)})"
             "&order=id.asc&limit=200")
    status, first = request(query, jwt=token(actor))
    require(status == 200 and len(first) == 100, "server cap returns short first page despite limit=200")
    require([row["id"] for row in first] == [uid(6100+i) for i in range(100)],
            "first page sorted and limited to actor's actual rows")
    require(all(row["recipient_id"] == uid(actor) and row["status"] == "pending"
                for row in first), "incoming pending friendships included")
    status, second = request(query + "&id=gt." + first[-1]["id"], jwt=token(actor))
    require(status == 200 and len(second) == 100, "second short page under server cap")
    require([row["id"] for row in second] == [uid(6200+i) for i in range(100)],
            "keyset continues after the first short page without omissions")
    status, third = request(query + "&id=gt." + second[-1]["id"], jwt=token(actor))
    require(status == 200 and len(third) == 1 and third[0]["id"] == uid(6300),
            "keyset page finds outgoing friendship after two capped pages")
    require(third[0]["requester_id"] == uid(actor) and third[0]["recipient_id"] == uid(peer),
            "outgoing friendship included")
    require(request(query + "&id=gt." + third[-1]["id"], jwt=token(actor)) == (200, []),
            "keyset pagination ends without exposing unrelated pair")
    require(request(query, jwt=token(9001)) == (200, []),
            "foreign actor cannot use account filter to read another member's friendships")
    require(count(actor) == 0, "snapshot reads never consume contact quota")


def run_server_timestamp_cases():
    # Keep the original API checks on today's INSERT permissions, then run
    # the exact #15 draft with #39, #55 and the chat triggers already present.
    # No migration runs outside the guarded, disposable CI fixture in main().
    migration = Path(__file__).resolve().parents[2] / "db/direct-message-server-timestamps-draft.sql"
    subprocess.run(["psql", "-X", "-v", "ON_ERROR_STOP=1", "-f", str(migration)],
                   check=True, timeout=30)
    audit = Path(__file__).with_name("unified-contact-privileges.sql").read_text()
    checks = sql(audit).splitlines()
    require(len(checks) == 14 and all(r.endswith("|t") for r in checks),
            "combined permission checks failed: " + str([r for r in checks if not r.endswith("|t")]))
    print("PASS: 14 checks on the contact, message and quota permissions")
    owner, peer, invitee = 8400, 8401, 8402
    jwt = token(owner)
    mid = uid(18401)
    message = {"id": mid, "sender_id": uid(owner), "recipient_id": uid(peer), "body": "Hello"}
    for fields in ({"created_at": "2000-01-01T00:00:00Z"}, {"created_at": "2099-01-01T00:00:00Z"},
                   {"read_at": None}, {"read_at": "2026-01-01T00:00:00Z"}):
        require(request("/direct_messages", {**message, **fields}, jwt)[0] == 403,
                "message timestamps cannot be supplied on insert")
    require(count(owner) == 0 and sql(f"select count(*) from public.direct_messages where id='{mid}'") == "0",
            "denied timestamp writes spend no quota and leave no message")
    status, rows = request("/direct_messages", message, jwt, prefer="return=representation")
    require(status == 201 and len(rows) == 1 and rows[0]["id"] == mid and rows[0]["created_at"]
            and rows[0]["read_at"] is None and count(owner) == 1,
            "valid retry starts unread with a server timestamp and one charge")
    mark = (f"/direct_messages?select=id,read_at&read_at=is.null&recipient_id=eq.{uid(peer)}"
            f"&sender_id=eq.{uid(owner)}&id=in.({mid})")
    receipt = {"read_at": "2026-12-23T07:00:00Z"}
    require(request(mark, receipt, jwt, "PATCH", "return=representation") == (200, []),
            "sender cannot mark an outgoing message read")
    status, rows = request(mark, receipt, token(peer), "PATCH", "return=representation")
    require(status == 200 and len(rows) == 1 and rows[0]["id"] == mid and rows[0]["read_at"],
            "restricted insert permissions preserve recipient confirmation")

    # GPS notification is a plain three-field message. No GPS share or
    # coordinates are created. The photo call uses the isolated RPC fixture.
    invite = {"sender_id": uid(owner), "recipient_id": uid(invitee),
              "body": "🛰 Live-Standort: " + uid(18402)}
    status, rows = request("/direct_messages", invite, jwt, prefer="return=representation")
    require(status == 201 and len(rows) == 1 and rows[0]["id"] and rows[0]["created_at"]
            and rows[0]["read_at"] is None and count(owner) == 2,
            "three-field invitation receives its ID and counts once")
    photo = {"mid": uid(18403), "target": uid(8403), "caption": "📷 fixture", "picture": "/9j/AAAAAAAAAAAA"}
    require(request("/rpc/send_chat_photo", photo, jwt)[0] in (200, 204) and count(owner) == 3,
            "photo RPC still establishes one contact")
    require(pending(8403,owner)[0] == 201, "photo recipient can request friendship")
    status, rows = accept(8403,owner)
    require(status == 200 and len(rows) == 1 and rows[0]["status"] == "accepted"
            and count(8403) == 0 and count(owner) == 3,
            "accepting a reverse request after the photo does not duplicate the charge")
    require(send(owner,8404,18404)[0] == 201 and send(owner,8405,18405)[0] == 201
            and count(owner) == 5, "mixed transport contacts share five slots")
    require(quota_error(send(owner,8406,18406)) and count(owner) == 5,
            "combined message permissions and contact guards enforce the sixth-contact limit")


def run_recontact_cases():
    # The other member initiated this pair. Only their original charge
    # should identify it once the conversation or friendship has gone.
    for kind, actor in (("message", 8700), ("friendship", 8720)):
        peer, sixth, mid = actor + 1, actor + 7, actor + 10000
        for i in range(2, 7):
            require(send(actor, actor + i, mid + i)[0] == 201, f"{kind}: fill unrelated slots")
        if kind == "message":
            status, rows = send(peer, actor, mid, prefer="return=representation")
            require(status == 201 and len(rows) == 1 and rows[0]["id"] == uid(mid),
                    "inbound message committed at recipient cap")
            original = "/direct_messages?id=eq." + uid(mid)
        else:
            require(pending(peer, actor)[0] == 201, "inbound request at recipient cap")
            status, rows = accept(peer, actor)
            require(status == 200 and len(rows) == 1 and rows[0]["status"] == "accepted",
                    "inbound friendship accepted at recipient cap")
            original = friendship(peer, actor) + "&status=eq.accepted"
        original_id = rows[0]["id"]
        require(count(actor) == 5 and count(peer) == 1, f"{kind}: only initiator charged")

        for phase, reply in (("before", mid + 8), ("after", mid + 9)):
            status, rows = send(actor, peer, reply, prefer="return=representation")
            require(status == 201 and len(rows) == 1 and rows[0]["id"] == uid(reply)
                    and rows[0]["sender_id"] == uid(actor) and rows[0]["recipient_id"] == uid(peer)
                    and count(actor) == 5 and count(peer) == 1,
                    f"{kind}: reverse reply at cap {phase} removal spends no slot")
            if phase == "before":
                # Remove the probe too so it cannot make the next reply look free.
                for sender, path, row_id in ((actor, "/direct_messages?id=eq." + uid(reply), uid(reply)),
                                             (peer, original, original_id)):
                    status, deleted = request(path, jwt=token(sender), method="DELETE",
                                              prefer="return=representation")
                    require(status == 200 and len(deleted) == 1 and deleted[0]["id"] == row_id,
                            f"{kind}: removed the intended committed row")
                require(count(actor) == 5 and count(peer) == 1,
                        f"{kind}: removing both rows preserves both quotas")

        require(quota_error(send(actor, sixth, mid + 7)) and count(actor) == 5 and count(peer) == 1
                and sql(f"select count(*) from public.direct_messages where id='{uid(mid + 7)}'") == "0",
                f"{kind}: a genuinely new sixth contact is still rejected without a write")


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
    install_catalog_acl_fixture()
    sql("create role quota_http_authenticator login noinherit password 'quota-http-fixture-only'; "
        "grant anon, authenticated to quota_http_authenticator;")
    cmd = ["docker","run","--rm","-d","--name",CONTAINER,"--network","host",
           "-e",f"PGRST_DB_URI=postgres://quota_http_authenticator:{PASSWORD}@127.0.0.1:{port}/zazimo_unified_contact_test",
           "-e","PGRST_DB_SCHEMAS=public","-e","PGRST_DB_ANON_ROLE=anon",
           "-e","PGRST_DB_MAX_ROWS=100",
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
        run_catalog_acl_cases()
        run_conditional_withdrawal_cases()
        run_atomic_batch_cases()
        run_friendship_snapshot_cases()
        run_server_timestamp_cases()
        run_recontact_cases()
        print(f"Unified contact PostgREST regression: {checks} checks passed")
    except Exception:
        subprocess.run(["docker","logs","--tail","30",CONTAINER],check=False,timeout=10)
        raise
    finally:
        subprocess.run(["docker","rm","-f",CONTAINER],check=False,timeout=15)


if __name__ == "__main__":
    main()
