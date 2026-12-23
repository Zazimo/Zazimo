"""Contract checks for the disposable local Auth runner. No credentials or HTTP client here."""
from datetime import datetime, timezone
from uuid import UUID, uuid4


def run_cases(ids, request, sql):
    """Use only the runner's eight fresh sessions and its SQL assertions and isolated fixture clock adjustment."""
    ids = [str(UUID(value)) for value in ids]
    if len(ids) != 8 or len(set(ids)) != 8:
        raise ValueError("Expected eight distinct fixture members")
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
              and all(rows[0].get(k) == v for k, v in expected.items()), label)
        return rows[0]

    def contacts(actor, *peers):
        rows = sql("select recipient_id::text || ':' || confirmed_pair::text "
                   f"from private.new_contact_log where user_id='{ids[actor]}'")
        check(sorted(rows.splitlines()) == sorted(ids[p] + ":true" for p in peers),
              "Unexpected contact owner, peer, count or confirmation")

    def message(sender, recipient):
        mid = str(uuid4())
        return {"id": mid, "sender_id": ids[sender], "recipient_id": ids[recipient],
                "body": "Local delivery " + mid}

    def photo(recipient):
        # Only the disposable JPEG column constraint is exercised here.
        return {"mid": str(uuid4()), "target": ids[recipient], "caption": "📷 Local fixture",
                "picture": "/9j/AAAAAAAAAAAA"}

    def invitation(sender, recipient):
        # A synthetic chat reference. No active GPS grant or coordinates.
        return {"sender_id": ids[sender], "recipient_id": ids[recipient],
                "body": "🛰 Live-Standort: " + str(uuid4())}

    def deliver(sender, recipient):
        data = message(sender, recipient)
        row = one(request(sender, "/direct_messages", data, prefer=representation),
                  201, data, "Message was not committed to the expected pair")
        check(row.get("created_at") and "read_at" in row and row["read_at"] is None,
              "A new message must start unread with a server timestamp")
        return data

    def invite(sender, recipient):
        pair = {"requester_id": ids[sender], "recipient_id": ids[recipient]}
        row = one(request(sender, "/friendships", pair, prefer=representation),
                  201, {**pair, "status": "pending"}, "Missing pending invitation")
        return "/friendships?id=eq." + str(UUID(row["id"])), row

    def accept(actor, path):
        return request(actor, path + "&status=eq.pending", {"status": "accepted"},
                       "PATCH", representation)

    def capped(result):
        code, error = result
        check(code == 400 and isinstance(error, dict)
              and error.get("message") == "Free: daily new contact limit reached",
              "Expected the rolling new-contact limit")

    # Alternate the signed-in member on each call. Check the real row after
    # rejected writes, including a retry that reuses an ID for a different pair.
    stamp = datetime.now(timezone.utc).isoformat()
    draft = message(0, 1)
    for field in ("created_at", "read_at"):
        check(request(0, "/direct_messages", {**draft, field: stamp})[0] == 403,
              "Client-supplied message timestamp was not denied")
    check(request(2, "/direct_messages", draft)[0] in (400, 403), "Sender impersonation")
    check(request(None, "/direct_messages", draft)[0] in (401, 403), "Anonymous message insert")
    contacts(0)
    contacts(2)
    first = deliver(0, 1)
    path = "/direct_messages?id=eq." + first["id"]
    for retry in (first, {**first, "recipient_id": ids[6]}):
        check(request(0, "/direct_messages", retry)[0] == 409, "Duplicate ID was not rejected")
    contacts(0, 1)
    one(request(1, path), 200, {**first, "read_at": None}, "Recipient's original message changed")
    check(request(6, path) == (200, []), "Failed retry exposed original to another member")
    code, rows = request(None, path)
    check(code in (401, 403) or (code == 200 and rows == []), "Anonymous message disclosure")
    receipt = (path + "&select=id,read_at&read_at=is.null"
               f"&sender_id=eq.{ids[0]}&recipient_id=eq.{ids[1]}")
    for actor in (0, 2):
        check(request(actor, receipt, {"read_at": stamp}, "PATCH", representation) == (200, []),
              "Only the recipient may mark an incoming message read")
    check(request(1, path, {"body": "replacement"}, "PATCH")[0] == 403,
          "Receipt permission must not allow message editing")
    marked = one(request(1, receipt, {"read_at": stamp}, "PATCH", representation),
                 200, {"id": first["id"]}, "Missing recipient confirmation")
    check(set(marked) == {"id", "read_at"} and marked["read_at"], "Incomplete receipt projection")
    check(request(1, receipt, {"read_at": stamp}, "PATCH", representation) == (200, []),
          "Retry returned an already confirmed receipt")
    one(request(0, path), 200, {**first, "read_at": marked["read_at"]}, "Sender cannot see receipt")
    print("PASS: session isolation, immutable messages, retry and read confirmation")

    for peer in (2, 3, 4):
        deliver(0, peer)
    fifth, pending = invite(0, 5)
    contacts(0, 1, 2, 3, 4)
    check(accept(0, fifth) == (200, []) and accept(1, fifth) == (200, []),
          "Sender or unrelated session accepted another member's invitation")
    one(accept(5, fifth), 200, {**pending, "status": "accepted"}, "Fifth contact not accepted")
    contacts(0, 1, 2, 3, 4, 5)
    contacts(5)
    deliver(5, 2)
    contacts(5, 2)
    sixth, pending = invite(0, 6)
    capped(accept(6, sixth))
    one(request(6, sixth), 200, pending, "Rejected acceptance did not remain pending")
    denied = message(0, 6)
    capped(request(0, "/direct_messages", denied))
    rpc = "/rpc/send_chat_photo"
    attachment = photo(6)
    capped(request(0, rpc, attachment))
    capped(request(0, "/direct_messages", invitation(0, 6)))
    check(sql(f"select count(*) from public.direct_messages where sender_id='{ids[0]}' "
              f"and recipient_id='{ids[6]}'") == "0", "Rejected sixth message persisted")
    check(sql(f"select count(*) from public.chat_photos where message_id='{attachment['mid']}'") == "0",
          "Rejected sixth attachment persisted")
    contacts(0, 1, 2, 3, 4, 5)
    contacts(6)
    print("PASS: five shared contacts, sixth denied, separate recipient allowance")

    # After removing the sole message, the recipient can invite the sender
    # without a new charge. A confirmed relationship must still respect blocks.
    check(request(1, path, method="DELETE", prefer=representation) == (200, []),
          "Recipient deleted the sender's message")
    one(request(0, path, method="DELETE", prefer=representation), 200, first,
        "Sender could not remove the original message")
    check(request(1, path) == (200, []), "Removed message is still visible")
    incoming, pending = invite(1, 0)
    one(accept(0, incoming), 200, {**pending, "status": "accepted"}, "Incoming recontact failed")
    contacts(1)
    contacts(0, 1, 2, 3, 4, 5)
    block = {"blocker_id": ids[1], "blocked_id": ids[0]}
    one(request(1, "/user_blocks", block, prefer=representation), 201, block, "Block not committed")
    for sender, recipient in ((0, 1), (1, 0)):
        check(request(sender, "/direct_messages", message(sender, recipient))[0] == 403,
              "Blocked pair exchanged a message")
    block_path = f"/user_blocks?blocker_id=eq.{ids[1]}&blocked_id=eq.{ids[0]}"
    check(request(0, block_path, method="DELETE", prefer=representation) == (200, []),
          "Blocked session removed someone else's block")
    one(request(1, block_path, method="DELETE", prefer=representation), 200, block,
        "Block owner could not unblock")
    deliver(0, 1)
    contacts(1)

    # Delete the incoming invitation's accepted row before the capped member
    # replies, so no surviving conversation or friendship can mask a double charge.
    incoming, pending = invite(7, 0)
    accepted = {**pending, "status": "accepted"}
    one(accept(0, incoming), 200, accepted, "Capped recipient cannot accept a new inbound request")
    one(request(7, incoming, method="DELETE", prefer=representation), 200, accepted,
        "Accepted friendship removal failed")
    deliver(0, 7)
    contacts(7, 0)
    contacts(0, 1, 2, 3, 4, 5)
    capped(accept(6, sixth))
    print("PASS: recontact after removal, block and unblock, no extra charge")
    # Advance only one fixture ledger timestamp, never wall-clock time or
    # a hosted database. A pending acceptance must become retryable after
    # the rolling window frees capacity, without refunding the old pair.
    sixth_pending = one(request(6, sixth), 200, {"status": "pending"},
                        "Repeated quota denial must leave the request pending")
    check(sql("update private.new_contact_log "
              "set created_at=clock_timestamp()-interval '25 hours' "
              f"where user_id='{ids[0]}' and recipient_id='{ids[1]}' "
              "and confirmed_pair returning recipient_id::text") == ids[1],
          "Exactly one disposable charge must age out")
    check(sql(f"select count(*) from private.new_contact_log where user_id='{ids[0]}' "
              "and created_at>clock_timestamp()-interval '24 hours'") == "4",
          "Expected four recent charges before retry")
    one(accept(6, sixth), 200, {**sixth_pending, "status": "accepted"},
        "Pending sixth acceptance must succeed when capacity returns")
    contacts(0, 1, 2, 3, 4, 5, 6)
    contacts(6)
    check(accept(6, sixth) == (200, []), "Accepted request must not be replayed")
    check(request(0, rpc, attachment)[0] in (200, 204), "Photo retry after acceptance failed")
    photo_path = "/chat_photos?message_id=eq." + attachment["mid"]
    one(request(6, photo_path), 200, {"author": ids[0], "viewer": ids[6],
        "jpeg": attachment["picture"]}, "Retried photo was not attached to the accepted pair")
    check(request(2, photo_path) == (200, []), "Unrelated member saw the retried photo")
    check(request(0, rpc, attachment)[0] == 409, "Duplicate photo retry was not rejected")
    gps = invitation(0, 6)
    one(request(0, "/direct_messages", gps, prefer=representation), 201, gps,
        "Established pair cannot send a location invitation at the cap")
    deliver(0, 6)
    deliver(6, 0)
    deliver(0, 1)
    contacts(0, 1, 2, 3, 4, 5, 6)
    contacts(6)
    check(sql(f"select count(*) from private.new_contact_log where user_id='{ids[0]}' "
              "and created_at>clock_timestamp()-interval '24 hours'") == "5",
          "Retry and established conversations must not recharge old pairs")
    print("PASS: pending acceptance retries after rolling expiry, no recipient or repeat charge")

    # Exercise the invoker RPC on a fresh pair. An attachment failure after
    # the message insert must roll back both the DM and its contact charge.
    initial = photo(3)
    check(request(4, rpc, {**initial, "picture": "bad"})[0] == 400,
          "Invalid first attachment was not rejected")
    contacts(4)
    check(sql(f"select count(*) from public.direct_messages where id='{initial['mid']}'") == "0",
          "Failed first attachment left a message")
    check(request(4, rpc, initial)[0] in (200, 204), "First photo retry failed")
    contacts(4, 3)
    reverse, incoming = invite(3, 4)
    one(accept(4, reverse), 200, {**incoming, "status": "accepted"},
        "Reverse friendship after first photo failed")
    contacts(4, 3)
    contacts(3)
    print("PASS: photo and invitation cap, photo rollback, retry and reverse acceptance")
    print(f"PASS: {checks} disposable local Auth checks")
    return checks
