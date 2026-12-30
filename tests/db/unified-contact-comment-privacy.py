"""Separate, opt-in comment privacy candidate test using existing disposable sessions."""
from pathlib import Path
from uuid import UUID


def run_cases(ids, request, sql):
    ids = [str(UUID(value)) for value in ids]
    assert len(ids) == len(set(ids)) == 3
    table = "/event_comments"
    body = {"event_id": ids[0], "user_id": ids[0], "body": "Synthetic location comment (no actual coordinates)"}
    status, rows = request(0, table, body, prefer="return=representation")
    assert status == 201 and len(rows) == 1 and body.items() <= rows[0].items()
    row = rows[0]
    path = table + "?id=eq." + str(UUID(row["id"]))
    # The original permissions suite intentionally preserves public comment
    # reads. Reproduce the baseline here before testing a separate candidate.
    assert request(None, path) == (200, [row]), "Legacy anonymous disclosure was not reproduced"
    draft = Path(__file__).resolve().parents[2] / "supabase" / "drafts" / "event_comment_member_read.sql"
    preserved = """select string_agg(role||':'||priv||':'||
        has_table_privilege(role,'public.event_comments',priv)::text,',' order by role,priv)
        from (values ('authenticated'),('service_role')) r(role)
        cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) p(priv)"""
    before = sql(preserved)
    for _ in range(2):
        sql(draft.read_text())
        assert sql(preserved) == before, "Candidate changed member or service privileges"
        assert sql("select has_any_column_privilege('anon','public.event_comments','SELECT')") == "f"
        assert request(None, path)[0] in (401, 403), "Anonymous row still accessible"
        assert request(None, path + "&select=body")[0] in (401, 403), "Anonymous column still accessible"
        for actor in (0, 1, 2):
            assert request(actor, path) == (200, [row]), "Member comment read regressed"
    assert request(1, path, method="DELETE", prefer="return=representation") == (200, [])
    block = {"blocker_id": ids[1], "blocked_id": ids[0]}
    block_path = f"/user_blocks?blocker_id=eq.{ids[1]}&blocked_id=eq.{ids[0]}"
    assert request(1, "/user_blocks", block)[0] == 201
    assert request(1, path) == (200, []), "Blocked viewer retained comment visibility"
    assert request(2, path) == (200, [row]), "Unrelated member read regressed"
    assert request(1, block_path, method="DELETE", prefer="return=representation")[0] == 200
    assert request(1, path) == (200, [row]), "Unblock did not restore authorized read"
    assert request(0, path, method="DELETE", prefer="return=representation") == (200, [row])
    assert request(2, path) == (200, [])
    assert request(None, path)[0] in (401, 403)
    print("PASS: separate member-only comment API candidate, idempotency, block and owner delete", flush=True)
