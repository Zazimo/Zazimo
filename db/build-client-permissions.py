"""Render only #39 and #15 for a transaction-managed migration. Never connects."""
from pathlib import Path
import hashlib
import re

ROOT = Path(__file__).resolve().parents[1]
INPUTS = [
    ("supabase/drafts/revoke_client_non_dml_grants.sql", "c977a9db0eec804a36d0f6aeef1be3f160d21b08"),
    ("db/direct-message-server-timestamps-draft.sql", "5e941fbbba8888e28e0dc5d762dadee9379a5356"),
]


def body(path, expected):
    data = (ROOT / path).read_bytes()
    blob = hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
    if blob != expected:
        raise ValueError(f"Review changed permission draft {path}")
    match = re.fullmatch(r"(?is)(?:--[^\n]*\n)*begin;\s*(.*?)\s*commit;\s*", data.decode())
    if not match:
        raise ValueError(f"Check transaction wrappers in {path}")
    return match[1]


# Under the original NOWAIT locks, verify that no existing message or
# comment function is being granted a new client privilege. Capture only
# catalog state. No application rows are read or modified by this release.
PREPARE = """
set local lock_timeout = '3s';
set local statement_timeout = '15s';
set local search_path = pg_catalog, public;
lock table public.user_blocks, public.direct_messages, public.event_comments
 in share row exclusive mode nowait;
do $before_permissions$
begin
 if exists (select 1 from pg_class where oid in ('public.user_blocks'::regclass,
     'public.direct_messages'::regclass,'public.event_comments'::regclass)
     and (relkind <> 'r' or not relrowsecurity or relowner <> current_user::regrole))
    or exists (select 1 from unnest(array['id','sender_id','recipient_id','body']) as f(col)
      where not has_column_privilege('authenticated','public.direct_messages',f.col,'INSERT'))
    or not has_column_privilege('authenticated','public.direct_messages','read_at','UPDATE')
    or not has_table_privilege('authenticated','public.direct_messages','SELECT')
    or not has_table_privilege('authenticated','public.direct_messages','DELETE')
 then raise exception 'Unexpected owner, row security or message client permissions'; end if;
 if not exists (
   select 1 from pg_proc where oid=to_regprocedure('public.send_chat_photo(uuid,uuid,text,text)')
     and not prosecdef and has_function_privilege('authenticated',oid,'EXECUTE')
     and not has_function_privilege('anon',oid,'EXECUTE')
     and regexp_replace(lower(prosrc),'[[:space:]]','','g')
       like '%insertintopublic.direct_messages(id,sender_id,recipient_id,body)values(%'
 ) then raise exception 'Review message fields in the chat photo function'; end if;
end $before_permissions$;
"""

# Compare the complete expanded ACL after excluding ONLY the intended
# changes. Preserve service roles, column grants, grantors and grant options.
STATE = """
with targets as (
 select oid,relname,relacl from pg_class where oid in
  ('public.user_blocks'::regclass,'public.direct_messages'::regclass,'public.event_comments'::regclass)
), grants as (
 select t.relname, ''::text as col, x.* from targets t
 cross join lateral aclexplode(t.relacl) x
 union all
 select t.relname, a.attname::text, x.* from targets t
 join pg_attribute a on a.attrelid=t.oid and a.attnum>0 and not a.attisdropped
 cross join lateral aclexplode(a.attacl) x
)
select coalesce(jsonb_agg(to_jsonb(g) order by relname,col,grantor,grantee,privilege_type),'[]'::jsonb)::text
from grants g
where not (grantee in ('anon'::regrole,'authenticated'::regrole) and
  ((col='' and privilege_type in ('REFERENCES','TRUNCATE','TRIGGER','MAINTAIN'))
   or (relname='direct_messages' and privilege_type='INSERT' and grantee='authenticated'::regrole)))
"""


def render():
    acl, timestamps = (body(*p) for p in INPUTS)
    capture = "do $save$ begin perform set_config('zazimo.saved_acl', (" + STATE + "), true); end $save$;"
    check = """do $verify_acl$
begin
 if current_setting('zazimo.saved_acl') is distinct from (""" + STATE + """)
 then raise exception 'Unrelated permissions changed'; end if;
end $verify_acl$;
notify pgrst, 'reload schema';"""
    # #39 must inspect REFERENCES before any table-level REVOKE in #15.
    return "\n".join((PREPARE.strip(), capture, acl, timestamps, check))


if __name__ == "__main__":
    print(render())
