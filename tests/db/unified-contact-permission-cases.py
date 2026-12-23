"""Disposable Auth permissions probe for #39 and #15 with the legacy contact guard."""
from datetime import datetime, timezone
from uuid import UUID, uuid4


def run_cases(ids, request, sql):
    """Run through the local runner's three member sessions and anonymous role."""
    ids = [str(UUID(value)) for value in ids]
    if len(ids) != 3 or len(set(ids)) != 3:
        raise ValueError("Expected three independent local Auth sessions")
    checks = 0
    representation = "return=representation"

    def check(ok, label):
        nonlocal checks
        if not ok:
            raise AssertionError(label)
        checks += 1

    def one(result, status, expected, label):
        code, rows = result
        check(code == status and isinstance(rows, list) and len(rows) == 1
              and isinstance(rows[0], dict) and expected.items() <= rows[0].items(), label)
        return rows[0]

    def denied(result, label):
        # RLS can hide every matching row even when the table grant permits DML.
        check(result[0] in (401, 403) or result == (200, []), label)

    def remove(actor, path):
        return request(actor, path, method="DELETE", prefer=representation)

    def invitation():
        # The app sends this three-field notification. No location grant or position.
        return {"sender_id": ids[0], "recipient_id": ids[1],
                "body": "🛰 Live-Standort: " + str(uuid4())}

    def photo():
        # Shape-only data for the disposable JPEG column constraint.
        return {"mid": str(uuid4()), "target": ids[1], "caption": "📷 Local fixture",
                "picture": "/9j/AAAAAAAAAAAA"}

    stamp = datetime.now(timezone.utc).isoformat()
    dm = "/direct_messages"
    text = {"id": str(uuid4()), "sender_id": ids[0], "recipient_id": ids[1],
            "body": "Local delivery"}
    path = dm + "?id=eq." + text["id"]
    for fields in ({"created_at": "2000-01-01T00:00:00Z"}, {"created_at": "2099-01-01T00:00:00Z"},
                   {"read_at": stamp}, {"read_at": None}):
        check(request(0, dm, {**text, **fields})[0] == 403,
              "Client-provided message timestamps must fail")
    check(request(2, dm, text)[0] in (400, 403), "Sender impersonation was not rejected")
    check(request(None, dm, text)[0] in (401, 403), "Anonymous message insertion permitted")
    check(request(0, path) == (200, []), "Rejected insert left a message")
    check(request(0, dm, text, prefer="return=minimal")[0] == 201, "Text delivery failed")
    check(request(0, dm, text, prefer="return=minimal")[0] == 409, "Client ID retry duplicated a message")
    original = one(request(1, path), 200, {**text, "read_at": None}, "Recipient cannot read original")
    check(original.get("created_at"), "Missing server creation time")
    check(request(2, path) == (200, []), "Unrelated member read a private message")
    denied(request(None, path), "Anonymous message disclosure")
    for fields in ({"id": str(uuid4())}, {"body": "replacement"}, {"sender_id": ids[2]},
                   {"recipient_id": ids[2]}, {"created_at": stamp}, {"body": "mixed", "read_at": stamp}):
        check(request(1, path, fields, "PATCH")[0] == 403, "Receipt permission allowed a message edit")
    receipt = (dm + "?select=id,read_at&read_at=is.null"
               f"&recipient_id=eq.{ids[1]}&sender_id=eq.{ids[0]}&id=in.({text['id']},{uuid4()})")

    def mark(actor):
        return request(actor, receipt, {"read_at": stamp}, "PATCH", representation)

    denied(mark(None), "Anonymous receipt permitted")
    for actor in (0, 2):
        check(mark(actor) == (200, []), "Non-recipient marked a message read")
    one(request(0, path), 200, original, "Rejected updates changed the message")
    marked = one(mark(1), 200, {"id": text["id"]}, "Missing recipient confirmation")
    check(set(marked) == {"id", "read_at"} and marked["read_at"], "Incomplete receipt projection")
    check(mark(1) == (200, []), "Read receipt was applied twice")
    one(request(0, path), 200, {**original, **marked}, "Sender did not receive confirmation")
    for actor in (None, 1, 2):
        denied(remove(actor, path), "Non-sender removed a message")
    one(remove(0, path), 200, text, "Sender cannot delete own message")
    check(request(1, path) == (200, []), "Deleted message remained visible")
    print("PASS: text delivery, retry, receipt confirmation and ownership")

    invite = invitation()
    gps = one(request(0, dm, invite, prefer=representation), 201, {**invite, "read_at": None},
              "Three-field invitation insert failed")
    gps_path = dm + "?id=eq." + str(UUID(gps["id"]))
    check(gps["created_at"], "Missing invitation creation time")
    one(request(1, gps_path), 200, gps, "Recipient cannot see the invitation")
    check(request(2, gps_path) == (200, []), "Unrelated member saw the invitation")
    attachment = photo()
    rpc = "/rpc/send_chat_photo"
    check(request(0, rpc, attachment)[0] in (200, 204), "Photo RPC failed")
    photo_path = "/chat_photos?message_id=eq." + attachment["mid"]
    photo_dm = dm + "?id=eq." + attachment["mid"]
    expected = {"message_id": attachment["mid"], "author": ids[0], "viewer": ids[1],
                "jpeg": attachment["picture"]}
    one(request(1, photo_dm), 200, {"id": attachment["mid"], "sender_id": ids[0],
        "recipient_id": ids[1], "body": attachment["caption"], "read_at": None},
        "Photo message linked to the wrong pair")
    one(request(1, photo_path), 200, expected, "Wrong attachment returned")
    denied(request(None, photo_path), "Anonymous photo disclosure")
    check(request(2, photo_path) == (200, []), "Unrelated member read a photo")
    denied(remove(1, photo_dm), "Recipient deleted the sender's photo message")
    one(request(0, photo_path), 200, expected, "Denied deletion removed a photo")
    one(remove(0, photo_dm), 200, {"id": attachment["mid"]}, "Sender cannot remove photo message")
    check(sql(f"select count(*) from public.chat_photos where message_id='{attachment['mid']}'") == "0",
          "Attachment was not removed with its message")
    one(request(1, gps_path), 200, gps, "Photo deletion affected the invitation")
    print("PASS: three-field invitation and private photo lifecycle")

    block = {"blocker_id": ids[1], "blocked_id": ids[0]}
    block_path = f"/user_blocks?blocker_id=eq.{ids[1]}&blocked_id=eq.{ids[0]}"
    one(request(1, "/user_blocks", block, prefer=representation), 201, block, "Block failed")
    for actor in (0, 2):
        check(request(actor, block_path) == (200, []), "Another member saw a private block")
        denied(remove(actor, block_path), "Another member removed the block")
    one(request(1, block_path), 200, block, "Block did not survive unauthorized removal")
    blocked_photo = photo()
    before = sql("select count(*) from public.direct_messages")
    for actor in (0, 1):
        blocked = {**text, "id": str(uuid4()), "sender_id": ids[actor], "recipient_id": ids[1 - actor]}
        check(request(actor, dm, blocked)[0] == 403, "Blocked pair exchanged a message")
    check(request(0, dm, invitation())[0] == 403, "Blocked invitation succeeded")
    check(request(0, rpc, blocked_photo)[0] == 403, "Blocked photo delivery succeeded")
    check(sql("select count(*) from public.direct_messages") == before
          and sql(f"select count(*) from public.chat_photos where message_id='{blocked_photo['mid']}'") == "0",
          "Blocked writes left a message or attachment")
    one(remove(1, block_path), 200, block, "Block owner cannot unblock")
    check(request(0, dm, {**text, "id": str(uuid4())})[0] == 201, "Delivery failed after unblock")
    print("PASS: owner-only block management and bidirectional delivery controls")

    comments = "/event_comments"
    comment = {"event_id": ids[0], "user_id": ids[0], "body": "Local event comment"}
    check(request(None, comments, comment)[0] in (401, 403), "Anonymous comment insertion permitted")
    check(request(2, comments, comment)[0] == 403, "Comment impersonation permitted")
    row = one(request(0, comments, comment, prefer=representation), 201, comment, "Comment insert failed")
    comment_path = comments + "?id=eq." + str(UUID(row["id"]))
    check(row["created_at"], "Missing server comment timestamp")
    for actor in (None, 1, 2):
        one(request(actor, comment_path), 200, row, "Public comment read failed")
        denied(request(actor, comment_path, {"body": "changed"}, "PATCH", representation),
               "Another viewer edited a comment")
        denied(remove(actor, comment_path), "Another viewer deleted a comment")
    one(request(0, comment_path), 200, row, "Denied changes affected a comment")
    one(remove(0, comment_path), 200, row, "Comment owner could not delete")
    check(request(None, comment_path) == (200, []), "Deleted comment is still public")
    print("PASS: public event comment reads and owner-only writes")
    print(f"PASS: {checks} isolated permission checks")
    return checks
