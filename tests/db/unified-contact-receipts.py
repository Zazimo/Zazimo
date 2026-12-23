"""Issue #5. Exercise the app's batch PATCH with real local member sessions."""
from datetime import datetime, timezone
from uuid import UUID, uuid4


def check_batch(ids, request, sql):
    # Both disposable Auth workflows supply three or more independent members.
    users = [str(UUID(value)) for value in ids[:3]]
    if len(set(users)) != 3:
        raise ValueError("Three distinct local members required")
    table = "/direct_messages"
    representation = "return=representation"

    def check(condition, message):
        if not condition:
            raise AssertionError(message)

    def send(sender, recipient):
        mid = str(uuid4())
        body = {"id": mid, "sender_id": users[sender], "recipient_id": users[recipient],
                "body": "Receipt fixture " + mid}
        status, rows = request(sender, table, body, prefer=representation)
        check(status == 201 and len(rows) == 1 and body.items() <= rows[0].items()
              and rows[0]["read_at"] is None, "Batch fixture did not start unread")
        return rows[0]

    # The pending list can outlive a refresh, a deletion or a conversation switch.
    first, second, deleted = (send(0, 1) for _ in range(3))
    incoming_elsewhere, outgoing, other_recipient = send(2, 1), send(1, 0), send(0, 2)
    excluded = [incoming_elsewhere, outgoing, other_recipient]
    removed = table + "?id=eq." + deleted["id"]
    check(request(0, removed, method="DELETE", prefer=representation) == (200, [deleted]),
          "Sender could not remove pending message")
    ids_in = [row["id"] for row in [first, second, deleted, *excluded]] + [first["id"], str(uuid4())]
    receipt = (table + "?select=id,read_at&read_at=is.null"
               f"&recipient_id=eq.{users[1]}&sender_id=eq.{users[0]}&id=in.({','.join(ids_in)})")
    stamp = datetime.now(timezone.utc).isoformat()

    def mark(actor, **changes):
        return request(actor, receipt, {"read_at": stamp, **changes}, "PATCH", representation)

    for patch in ({"body": "changed"}, {"sender_id": users[2]}, {"recipient_id": users[2]},
                  {"created_at": stamp}, {"id": str(uuid4())}):
        check(mark(1, **patch)[0] == 403, "Mixed receipt and message edit permitted")
    for actor in (0, 2):
        check(mark(actor) == (200, []), "A different session confirmed this batch")
    check(mark(None)[0] in (401, 403), "Anonymous batch receipt permitted")

    # Local disposable schema only. The temporary suspension must suppress the
    # whole batch, even though its recipient and both message IDs are valid.
    user = users[1]
    check(sql(f"select count(*) from private.account_suspensions where user_id='{user}'") == "0",
          "Expected an unsuspended local recipient")
    sql(f"insert into private.account_suspensions(user_id,expires_at) values('{user}',now()+interval '5 minutes')")
    try:
        check(mark(1) == (200, []), "Suspended recipient confirmed the batch")
    finally:
        sql(f"delete from private.account_suspensions where user_id='{user}'")
    for row in (first, second):
        check(request(0, table + "?id=eq." + row["id"]) == (200, [row]),
              "Rejected update mutated part of the batch")

    code, rows = mark(1)
    check(code == 200 and len(rows) == 2 and
          all(set(row) == {"id", "read_at"} and row["read_at"] for row in rows),
          "Wrong receipt projection or row count")
    confirmed = {row["id"]: row["read_at"] for row in rows}
    check(set(confirmed) == {first["id"], second["id"]}, "Receipt crossed conversations")
    check(mark(1) == (200, []), "Retry confirmed an already read message")
    check(request(1, removed) == (200, []), "Deleted message reappeared")
    for row in (first, second, *excluded):
        actor = users.index(row["sender_id"])
        path = table + "?id=eq." + row["id"]
        expected = {**row, "read_at": confirmed.get(row["id"])}
        check(request(actor, path) == (200, [expected]), "Wrong receipt or altered message contents")
        check(request(actor, path, method="DELETE", prefer=representation) == (200, [expected]),
              "Sender lost deletion permission")
    print("PASS: receipt batch isolation, immutable messages, suspension, partial matches and retry")
