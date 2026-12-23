"""Run only against the dedicated CI fixture; no real user accounts."""
from concurrent.futures import ThreadPoolExecutor
import subprocess
import threading

def psql(sql, *, check=True):
    result = subprocess.run(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", sql],
        text=True, capture_output=True, timeout=15
    )
    if check and result.returncode:
        raise AssertionError(result.stderr)
    return result

assert psql("select current_database()").stdout.strip() == "zazimo_unified_contact_test"

# The migration must refuse an absent/disabled original pair-lock trigger.
# Each attempted install runs in a single transaction on the disposable DB.
# ON_ERROR_STOP exits the session on the preflight failure, rolling back DDL.
from pathlib import Path
candidate = Path(__file__).resolve().parents[2] / "supabase/drafts/unified_contact_on_accept.sql"
guard_state_sql = """
select t.oid::text || ':' || t.tgenabled::text || ':' ||
 md5(pg_get_functiondef(t.tgfoid))
from pg_trigger t where t.tgrelid='public.direct_messages'::regclass
 and t.tgname='free_new_contact_guard'
"""
original_guard = psql(guard_state_sql).stdout.strip()
assert original_guard and ":O:" in original_guard
for ddl in (
    "alter table public.direct_messages disable trigger free_new_contact_guard",
    "drop trigger free_new_contact_guard on public.direct_messages",
):
    rejected = subprocess.run(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
         "-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit"],
        text=True, capture_output=True, timeout=15,
    )
    assert rejected.returncode != 0, rejected.stdout
    assert "Contact quota migration requires enabled original BEFORE INSERT row guard" in rejected.stderr, rejected.stderr
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql("select count(*) from pg_trigger where tgname in ('unified_contact_on_accept','unified_contact_after_insert','unified_contact_pending_insert','unified_contact_pending_recheck')").stdout.strip() == "4"
print("PASS: candidate migration fails closed on disabled/missing pair-lock trigger and rolls back")

# The separate 30/24h pending-request guard is also a release dependency.
# Check disabled, missing, replica-only, misbound and conditional variants.
friend_guard_state_sql = guard_state_sql.replace(
    "'public.direct_messages'", "'public.friendships'"
).replace("'free_new_contact_guard'", "'friend_request_rate'")
original_friend_guard = psql(friend_guard_state_sql).stdout.strip()
assert original_friend_guard and ":O:" in original_friend_guard
for ddl in (
    "alter table public.friendships disable trigger friend_request_rate",
    "drop trigger friend_request_rate on public.friendships",
    "alter table public.friendships enable replica trigger friend_request_rate",
    "drop trigger friend_request_rate on public.friendships; "
    "create trigger friend_request_rate before insert on public.friendships "
    "for each row execute function private.guard_pending_friend_insert()",
    "drop trigger friend_request_rate on public.friendships; "
    "create trigger friend_request_rate before insert on public.friendships "
    "for each row when (new.status = 'accepted') "
    "execute function private.guard_friend_request_rate()",
):
    rejected = subprocess.run(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
         "-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit"],
        text=True, capture_output=True, timeout=15,
    )
    assert rejected.returncode != 0, rejected.stdout
    assert "Contact quota migration requires enabled original friend request rate guard" in rejected.stderr, rejected.stderr
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql("select count(*) from pg_trigger where tgname in ('unified_contact_on_accept','unified_contact_after_insert','unified_contact_pending_insert','unified_contact_pending_recheck')").stdout.strip() == "4"
print("PASS: missing, disabled, replica-only, misbound and conditional request-rate guards refuse migration")

# Conversation rewrite rules can bypass the reviewed trigger event contract.
# Use rollback-only DDL; do not execute any rewritten application writes.
for table, operation in (
    ("public.direct_messages", "insert"),
    ("public.direct_messages", "update"),
    ("public.friendships", "insert"),
    ("public.friendships", "update"),
):
    ddl = f"create rule fixture_conversation_rewrite as on {operation} to {table} do instead nothing"
    refused = subprocess.run(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
         "-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit"],
        text=True, capture_output=True, timeout=15,
    )
    assert refused.returncode != 0 and "requires unmodified conversation rewrite paths" in refused.stderr, refused.stderr
    assert psql("select count(*) from pg_rewrite where rulename='fixture_conversation_rewrite'").stdout.strip() == "0"
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: conversation rewrite rules refuse quota installation atomically")

# Verify the preflight cannot race a concurrent writer/trigger DDL and
# cannot be run as individually autocommitted statements. Capture the guard
# state after every refusal; no partial candidate replacement is allowed.
def install_candidate(*args):
    return subprocess.run(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", *args],
        text=True, capture_output=True, timeout=15,
    )

# The previous experiment charged pending requests at initiation instead of
# acceptance. Refuse both a stray reservation table and each standalone
# helper; the failed preflight must not drop objects or change the guards.
reservation_helpers = (
    "reserve_outbound_friend_contact",
    "record_pending_friend_reservation",
    "release_accepted_friend_reservation",
    "release_rejected_friend_reservation",
)
reservation_absent = """
select to_regclass('private.pending_contact_reservations') is null
 and not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='private' and p.proname in ('reserve_outbound_friend_contact',
 'record_pending_friend_reservation','release_accepted_friend_reservation',
 'release_rejected_friend_reservation'))
"""
assert psql(reservation_absent).stdout.strip() == "t"
for ddl in (
    "create table private.pending_contact_reservations (fixture_id integer)",
    *(f"create function private.{name}() returns integer language sql as 'select 1'"
      for name in reservation_helpers),
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0, refused.stdout
    assert "requires absence of superseded initiation reservations" in refused.stderr, refused.stderr
    assert psql(reservation_absent).stdout.strip() == "t"
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: incomplete superseded reservations refuse acceptance migration atomically")

# The retired draft itself must fail even when invoked directly, not just
# when the approved acceptance migration later discovers its objects.
retired_draft = candidate.with_name("contact_quota_reservations.sql")
retired_check = candidate.with_name("test_contact_quota_reservation_schema.sql")
retired = install_candidate("-f", str(retired_draft))
assert retired.returncode != 0, retired.stdout
assert "Superseded contact reservation draft: installation prohibited" in retired.stderr, retired.stderr
assert psql(reservation_absent).stdout.strip() == "t"
assert psql(guard_state_sql).stdout.strip() == original_guard
assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
clean_check = install_candidate("-f", str(retired_check))
assert clean_check.returncode == 0, clean_check.stderr
# A stray helper, even with an unexpected signature, must fail the check.
dirty_check = install_candidate(
    "-c", "begin; create function private.reserve_outbound_friend_contact(integer) returns integer language sql as 'select 1'",
    "-f", str(retired_check), "-c", "rollback",
)
assert dirty_check.returncode != 0, dirty_check.stdout
assert "Superseded contact reservation objects detected" in dirty_check.stderr, dirty_check.stderr
assert psql(reservation_absent).stdout.strip() == "t"
print("PASS: retired reservation draft refuses installation; read-only absence check fails closed")


outside = install_candidate("-f", str(candidate))
assert outside.returncode != 0 and "transaction" in outside.stderr.lower(), outside.stderr
assert psql(guard_state_sql).stdout.strip() == original_guard

for table in ("public.direct_messages", "public.friendships", "private.new_contact_log", "private.friend_request_log", "public.premium_entitlements", "private.account_suspensions", "public.user_blocks"):
    # Interactive psql holds a writer-compatible table lock until explicitly
    # rolled back. The readiness marker avoids timing-dependent sleeps.
    holder = subprocess.Popen(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True,
    )
    try:
        holder.stdin.write(f"begin; lock table {table} in row exclusive mode; select 'ready';\n")
        holder.stdin.flush()
        assert holder.stdout.readline().strip() == "ready"
        refused = install_candidate("-c", "begin", "-f", str(candidate), "-c", "commit")
        assert refused.returncode != 0 and "could not obtain lock" in refused.stderr, refused.stderr
        assert psql(guard_state_sql).stdout.strip() == original_guard
        assert psql("select count(*) from pg_trigger where tgname in ('unified_contact_on_accept','unified_contact_after_insert','unified_contact_pending_insert','unified_contact_pending_recheck')").stdout.strip() == "4"
    finally:
        if holder.poll() is None:
            holder.stdin.write("rollback;\n\\q\n")
            holder.stdin.flush()
            holder.wait(timeout=5)
    assert holder.returncode == 0
    retry = install_candidate("-c", "begin", "-f", str(candidate), "-c", "rollback")
    assert retry.returncode == 0, retry.stderr
    assert psql(guard_state_sql).stdout.strip() == original_guard
print("PASS: atomic migration rejects autocommit and busy writer tables; retry succeeds after release")

# Every contact path relies on the existing block authorization helper.
# Reject a permissive body or incorrect execution/planner configuration.
message_allowed_state = "select pg_get_functiondef('private.message_allowed(uuid,uuid)'::regprocedure)"
original_message_allowed = psql(message_allowed_state).stdout.strip()
for ddl in (
    "create or replace function private.message_allowed(a uuid,b uuid) returns boolean "
    "language sql stable security definer set search_path='' as 'select true'",
    "alter function private.message_allowed(uuid,uuid) security invoker",
    "alter function private.message_allowed(uuid,uuid) immutable",
    "alter function private.message_allowed(uuid,uuid) set search_path to public",
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0 and "requires reviewed message_allowed dependency" in refused.stderr, refused.stderr
    assert psql(message_allowed_state).stdout.strip() == original_message_allowed
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: permissive or drifted block authorization helper refuses candidate atomically")

# A reviewed policy predicate still delegates to a mutable function.
# Exercise the exact production suspension helper and reject drift atomically.
suspension_state_sql = "select pg_get_functiondef('private.account_is_suspended()'::regprocedure)"
original_suspension = psql(suspension_state_sql).stdout.strip()
for ddl in (
    "create or replace function private.account_is_suspended() returns boolean "
    "language sql stable security definer set search_path='' as 'select false'",
    "alter function private.account_is_suspended() security invoker",
    "alter function private.account_is_suspended() immutable",
    "alter function private.account_is_suspended() set search_path to public",
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0 and "requires reviewed account_is_suspended dependency" in refused.stderr, refused.stderr
    assert psql(suspension_state_sql).stdout.strip() == original_suspension
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: permissive or drifted receipt suspension helper refused atomically")

# CREATE OR REPLACE keeps third-party grants and function owners.
# Reproduce inherited and SET ROLE paths in a transaction; the candidate
# must refuse both, plus an unexpected owner, with no persistent changes.
acl_probe = "select has_function_privilege('authenticated','private.record_established_contact(uuid,uuid)','EXECUTE')"
assert psql(acl_probe).stdout.strip() == "f"
for ddl in (
    "create role quota_acl_fixture noinherit; grant quota_acl_fixture to authenticated; "
    "grant execute on function private.record_established_contact(uuid,uuid) to quota_acl_fixture",
    "create role quota_acl_fixture; grant quota_acl_fixture to anon with inherit false, set true; "
    "grant execute on function private.record_established_contact(uuid,uuid) to quota_acl_fixture",
    "create role quota_acl_fixture; alter function private.record_established_contact(uuid,uuid) owner to quota_acl_fixture",
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0, refused.stdout
    assert "Contact quota helper owner or effective ACL mismatch" in refused.stderr, refused.stderr
    assert psql("select count(*) from pg_roles where rolname='quota_acl_fixture'").stdout.strip() == "0"
    assert psql(acl_probe).stdout.strip() == "f"
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: inherited/SET ROLE helper execution and mismatched owner refuse candidate atomically")

# The quota authority itself must be private and idempotent. Verify a
# failed migration restores the actual table catalog, ACL and primary key.
ledger_state = """
select string_agg(c.oid::text||':'||c.relowner::text||':'||c.relrowsecurity::text
  ||':'||coalesce(c.relacl::text,''),',' order by c.oid)
from pg_class c where c.oid in ('private.new_contact_log'::regclass,
  'private.friend_request_log'::regclass)
"""
pair_key = "select pg_get_constraintdef(oid) from pg_constraint where conrelid='private.new_contact_log'::regclass and contype='p'"
original_ledger = psql(ledger_state).stdout.strip()
original_key = psql(pair_key).stdout.strip()
for ddl, reason in (
    ("grant delete on private.new_contact_log to authenticated", "ledger owner, RLS or effective ACL mismatch"),
    ("grant update(confirmed_pair) on private.new_contact_log to authenticated", "ledger owner, RLS or effective ACL mismatch"),
    ("alter table private.new_contact_log alter column confirmed_pair set default true", "reviewed pair confirmation column"),
    ("alter table private.new_contact_log alter column confirmed_pair drop not null", "reviewed pair confirmation column"),
    ("comment on column private.new_contact_log.confirmed_pair is null", "reviewed pair confirmation column"),
    ("grant truncate on private.friend_request_log to anon", "ledger owner, RLS or effective ACL mismatch"),
    ("grant update(created_at) on private.new_contact_log to authenticated", "ledger owner, RLS or effective ACL mismatch"),
    ("create role quota_ledger_fixture; grant quota_ledger_fixture to anon with inherit false, set true; "
     "grant select on private.new_contact_log to quota_ledger_fixture", "ledger owner, RLS or effective ACL mismatch"),
    ("alter table private.friend_request_log disable row level security", "ledger owner, RLS or effective ACL mismatch"),
    ("create role quota_ledger_fixture; alter table private.new_contact_log owner to quota_ledger_fixture",
     "ledger owner, RLS or effective ACL mismatch"),
    ("alter table private.new_contact_log drop constraint new_contact_log_pkey",
     "ledger requires nondeferrable pair primary key"),
    ("alter table private.new_contact_log drop constraint new_contact_log_pkey; "
     "alter table private.new_contact_log add primary key(user_id,recipient_id) deferrable",
     "ledger requires nondeferrable pair primary key"),
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0 and reason in refused.stderr, refused.stderr
    assert psql(ledger_state).stdout.strip() == original_ledger
    assert psql(pair_key).stdout.strip() == original_key
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
    assert psql("select count(*) from pg_roles where rolname='quota_ledger_fixture'").stdout.strip() == "0"
print("PASS: ledger direct/indirect ACL, RLS, owner and pair-key drift refused atomically")

# A ledger can silently lose a charge even with intact ACLs and pair keys.
# Reject a trigger that skips the row or backdates it, and an INSTEAD rule.
# All DDL is transaction-local in the disposable fixture, never hosted.
ledger_hooks = """
select (select count(*) from pg_trigger where not tgisinternal
  and tgrelid in ('private.new_contact_log'::regclass,'private.friend_request_log'::regclass)),
 (select count(*) from pg_rewrite where ev_class in
  ('private.new_contact_log'::regclass,'private.friend_request_log'::regclass))
"""
assert psql(ledger_hooks).stdout.strip() == "0|0"
for ledger in ("private.new_contact_log", "private.friend_request_log"):
    for ddl in (
        "create function private.quota_hook_fixture() returns trigger language plpgsql "
        "as $hook$ begin return null; end; $hook$; "
        f"create trigger quota_hook_fixture before insert on {ledger} "
        "for each row execute function private.quota_hook_fixture()",
        "create function private.quota_hook_fixture() returns trigger language plpgsql "
        "as $hook$ begin new.created_at := now()-interval '25 hours'; return new; end; $hook$; "
        f"create trigger quota_hook_fixture before insert on {ledger} "
        "for each row execute function private.quota_hook_fixture()",
        f"create rule quota_hook_fixture as on insert to {ledger} do instead nothing",
    ):
        refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
        assert refused.returncode != 0 and "ledger requires unmodified write paths" in refused.stderr, refused.stderr
        assert psql(ledger_hooks).stdout.strip() == "0|0"
        assert psql("select to_regprocedure('private.quota_hook_fixture()') is null").stdout.strip() == "t"
        assert psql(ledger_state).stdout.strip() == original_ledger
        assert psql(pair_key).stdout.strip() == original_key
        assert psql(guard_state_sql).stdout.strip() == original_guard
        assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: six charge-suppressing or backdating ledger hook variants refused atomically")

# A direct or role-reachable write to the Premium/moderation authority or
# DM identity can bypass the shared quota even with private ledgers intact.
# Check the actual grants in the disposable DB and roll back all ACL probes.
authority_acl = """
select string_agg(c.oid::text||':'||c.relowner::text||':'||c.relrowsecurity::text||':'||coalesce(c.relacl::text,''),',' order by c.oid)
from pg_class c where c.oid in ('public.premium_entitlements'::regclass,
 'private.account_suspensions'::regclass,'public.direct_messages'::regclass,
 'public.friendships'::regclass)
"""
authority_columns = """
select string_agg(a.attrelid::text||':'||a.attnum::text||':'||coalesce(a.attacl::text,''),','
 order by a.attrelid,a.attnum)
from pg_attribute a where a.attrelid in ('public.premium_entitlements'::regclass,
 'private.account_suspensions'::regclass,'public.direct_messages'::regclass,
 'public.friendships'::regclass) and a.attnum>0 and not a.attisdropped
"""
original_authority_acl = psql(authority_acl).stdout.strip()
original_authority_columns = psql(authority_columns).stdout.strip()
for ddl, reason in (
    ("grant insert on public.premium_entitlements to authenticated", "entitlement or suspension authority writable"),
    ("grant update(valid_until) on public.premium_entitlements to anon", "entitlement or suspension authority writable"),
    ("grant delete on private.account_suspensions to authenticated", "entitlement or suspension authority writable"),
    ("grant update(revoked_at) on private.account_suspensions to public", "entitlement or suspension authority writable"),
    ("create role quota_authority_fixture; grant quota_authority_fixture to anon with inherit false, set true; "
     "grant insert(user_id) on public.premium_entitlements to quota_authority_fixture", "entitlement or suspension authority writable"),
    ("grant update(recipient_id) on public.direct_messages to authenticated", "message identity or trigger boundary writable"),
    ("grant update(sender_id) on public.direct_messages to anon", "message identity or trigger boundary writable"),
    ("grant update(id) on public.direct_messages to public", "message identity or trigger boundary writable"),
    ("grant update(body) on public.direct_messages to authenticated", "message identity or trigger boundary writable"),
    ("grant update(read_at) on public.direct_messages to anon", "message identity or trigger boundary writable"),
    ("create role quota_authority_fixture; grant quota_authority_fixture to anon with inherit false, set true; "
     "grant update(read_at) on public.direct_messages to quota_authority_fixture", "message identity or trigger boundary writable"),
    ("alter table public.premium_entitlements disable row level security", "entitlement or suspension authority writable"),
    ("alter table private.account_suspensions disable row level security", "entitlement or suspension authority writable"),
    ("create role quota_authority_fixture; alter table public.premium_entitlements owner to quota_authority_fixture",
     "entitlement or suspension authority writable"),
    ("create role quota_authority_fixture; alter table private.account_suspensions owner to quota_authority_fixture",
     "entitlement or suspension authority writable"),
    ("grant trigger on public.friendships to authenticated", "message identity or trigger boundary writable"),
    ("grant truncate on public.direct_messages to anon", "message identity or trigger boundary writable"),
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0 and reason in refused.stderr, refused.stderr
    assert psql(authority_acl).stdout.strip() == original_authority_acl
    assert psql(authority_columns).stdout.strip() == original_authority_columns
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
    assert psql("select count(*) from pg_roles where rolname='quota_authority_fixture'").stdout.strip() == "0"
# The two server-owned authority tables must not silently discard or rewrite
# trusted changes. Probe both kinds of hook and verify transaction rollback.
authority_hooks = """
select (select count(*) from pg_trigger where not tgisinternal
 and tgrelid in ('public.premium_entitlements'::regclass,'private.account_suspensions'::regclass)),
 (select count(*) from pg_rewrite where ev_class in
 ('public.premium_entitlements'::regclass,'private.account_suspensions'::regclass))
"""
assert psql(authority_hooks).stdout.strip() == "0|0"
for relation in ("public.premium_entitlements", "private.account_suspensions"):
    for ddl in (
        "create function private.quota_authority_hook() returns trigger language plpgsql "
        "as $hook$ begin return null; end; $hook$; "
        f"create trigger quota_authority_hook before insert or update on {relation} "
        "for each row execute function private.quota_authority_hook()",
        f"create rule quota_authority_hook as on insert to {relation} do instead nothing",
    ):
        refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
        assert refused.returncode != 0 and "authority requires unmodified write paths" in refused.stderr, refused.stderr
        assert psql(authority_hooks).stdout.strip() == "0|0"
        assert psql("select to_regprocedure('private.quota_authority_hook()') is null").stdout.strip() == "t"
        assert psql(authority_acl).stdout.strip() == original_authority_acl
        assert psql(guard_state_sql).stdout.strip() == original_guard
        assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: entitlement and suspension write hooks refused atomically")
# Reading one's entitlement is compatible with server-authoritative writes.
allowed = install_candidate("-c", "begin; grant select on public.premium_entitlements to authenticated",
                            "-f", str(candidate), "-c", "rollback")
assert allowed.returncode == 0, allowed.stderr
assert psql(authority_acl).stdout.strip() == original_authority_acl
print("PASS: quota authority and DM identity ACL drift refused atomically; entitlement reads remain compatible")

# The reviewed block helper is only as authoritative as its source table.
# All probes are transactional; verify no catalog or role changes survive.
block_acl_sql = """
select c.oid::text||':'||c.relowner::text||':'||c.relrowsecurity::text||':'||
 coalesce(c.relacl::text,'')||':'||coalesce((
 select string_agg(a.attnum::text||':'||coalesce(a.attacl::text,''),',' order by a.attnum)
 from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped),'')
from pg_class c where c.oid='public.user_blocks'::regclass
"""
original_block_acl = psql(block_acl_sql).stdout.strip()
for ddl in (
    "alter table public.user_blocks disable row level security",
    "grant truncate on public.user_blocks to anon",
    "grant trigger on public.user_blocks to authenticated",
    "grant update on public.user_blocks to authenticated",
    "grant update(blocker_id) on public.user_blocks to public",
    "create role quota_block_fixture; grant quota_block_fixture to anon with inherit false, set true; "
    "grant truncate on public.user_blocks to quota_block_fixture",
    "create role quota_block_fixture; alter table public.user_blocks owner to quota_block_fixture",
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0 and "block authority owner, RLS or effective ACL mismatch" in refused.stderr, refused.stderr
    assert psql(block_acl_sql).stdout.strip() == original_block_acl
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
    assert psql("select count(*) from pg_roles where rolname='quota_block_fixture'").stdout.strip() == "0"
print("PASS: block source RLS, ownership and direct/indirect destructive or UPDATE grant drift refused atomically")

# A block may be discarded by a BEFORE hook or rewrite despite owner RLS.
# Allow only the reviewed optional GPS revocation hook, not a same-name
# imitation. The exact GPS draft function below is a catalog-only fixture:
# it is never called and no location table or real account is created.
block_hooks = """
select (select count(*) from pg_trigger where not tgisinternal
  and tgrelid='public.user_blocks'::regclass),
 (select count(*) from pg_rewrite where ev_class='public.user_blocks'::regclass)
"""
assert psql(block_hooks).stdout.strip() == "0|0"
gps_hook = """
create or replace function private.revoke_gps_on_block()
returns trigger language plpgsql security definer set search_path = '' as $function$
begin
 if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
  raise exception 'GPS pair changes require READ COMMITTED semantics' using errcode='0A000';
 end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
   'zazimo:gps:' || least(new.blocker_id,new.blocked_id)::text || ':' || greatest(new.blocker_id,new.blocked_id)::text,0));
 update public.live_location_shares s
 set stopped_at=now(),latitude=null,longitude=null,accuracy_m=null
 where s.stopped_at is null and
 ((s.sender_id=new.blocker_id and s.recipient_id=new.blocked_id) or
  (s.sender_id=new.blocked_id and s.recipient_id=new.blocker_id));
 return new;
end $function$;

revoke all on function private.revoke_gps_on_block() from public, anon, authenticated;
drop trigger if exists revoke_gps_on_block on public.user_blocks;
create trigger revoke_gps_on_block after insert or update of blocker_id,blocked_id
on public.user_blocks for each row execute function private.revoke_gps_on_block();
"""
allowed = install_candidate("-c", "begin; " + gps_hook, "-f", str(candidate), "-c", "rollback")
assert allowed.returncode == 0, allowed.stderr
assert psql(block_hooks).stdout.strip() == "0|0"
for ddl in (
    "create function private.quota_block_hook() returns trigger language plpgsql "
    "as $hook$ begin return null; end; $hook$; "
    "create trigger quota_block_hook before insert on public.user_blocks "
    "for each row execute function private.quota_block_hook()",
    "create function private.quota_block_hook() returns trigger language plpgsql "
    "as $hook$ begin return null; end; $hook$; "
    "create trigger quota_block_hook before insert on public.user_blocks "
    "for each row execute function private.quota_block_hook(); "
    "alter table public.user_blocks disable trigger quota_block_hook",
    "create rule quota_block_hook as on insert to public.user_blocks do instead nothing",
    gps_hook + "alter table public.user_blocks disable trigger revoke_gps_on_block",
    gps_hook + "grant execute on function private.revoke_gps_on_block() to authenticated",
    gps_hook + "create or replace function private.revoke_gps_on_block() returns trigger "
    "language plpgsql security definer set search_path='' as $hook$ begin return new; end; $hook$;",
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0 and "requires reviewed block authority write paths" in refused.stderr, refused.stderr
    assert psql(block_hooks).stdout.strip() == "0|0"
    assert psql(block_acl_sql).stdout.strip() == original_block_acl
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
    assert psql("select to_regprocedure('private.quota_block_hook()') is null and "
                "to_regprocedure('private.revoke_gps_on_block()') is null").stdout.strip() == "t"
print("PASS: optional reviewed GPS hook compatible; unreviewed block writes refused atomically")

# RLS can remain enabled while a permissive policy allows a blocked peer
# to delete a block or forge another user's block. Reject policy drift.
block_policies_sql = """
select coalesce(string_agg(row(p.policyname,p.permissive,p.roles,p.cmd,
 p.qual,p.with_check)::text,',' order by p.policyname),'')
from pg_policies p where p.schemaname='public' and p.tablename='user_blocks'
"""
original_block_policies = psql(block_policies_sql).stdout.strip()
for ddl in (
    "create policy quota_extra_delete on public.user_blocks for delete to authenticated using (true)",
    "create policy quota_extra_all on public.user_blocks for all to public using (true) with check (true)",
    "alter policy block_own_delete on public.user_blocks using (blocked_id=(select auth.uid()))",
    "alter policy block_own_insert on public.user_blocks with check (true)",
    "alter policy block_own_read on public.user_blocks to public",
    "drop policy block_own_delete on public.user_blocks",
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0 and "reviewed owner-scoped block policies" in refused.stderr, refused.stderr
    assert psql(block_policies_sql).stdout.strip() == original_block_policies
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: widened, replaced and missing block policies refused atomically")

# The quota migration must preserve participant confidentiality and sender
# deletion/recipient receipt boundaries instead of certifying only RLS on.
conversation_policies_sql = block_policies_sql.replace(
    "p.tablename='user_blocks'", "p.tablename in ('direct_messages','friendships')"
).replace("row(p.policyname", "row(p.tablename,p.policyname").replace(
    "order by p.policyname", "order by p.tablename,p.policyname")
original_conversation_policies = psql(conversation_policies_sql).stdout.strip()
for ddl in (
    "create policy quota_extra_read on public.direct_messages for select to authenticated using (true)",
    "alter policy dm_delete on public.direct_messages using (true)",
    "alter policy dm_receipt on public.direct_messages using (sender_id=(select auth.uid()))",
    "drop policy dm_receipt_suspension on public.direct_messages",
    "alter policy friend_read on public.friendships to public",
    "create policy quota_extra_all on public.friendships for all to authenticated using (true) with check (true)",
    "drop policy friend_remove on public.friendships",
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0 and "reviewed conversation read/delete/receipt policies" in refused.stderr, refused.stderr
    assert psql(conversation_policies_sql).stdout.strip() == original_conversation_policies
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: conversation privacy, delete and receipt policy drift refused atomically")

# The quota triggers do not protect unrelated SELECT or DELETE operations.
# Refuse installation if conversation RLS is off or application roles can
# bypass it, and verify rollback restores the catalog and both guards.
conversation_rls = """
select count(*) from pg_class where oid in ('public.direct_messages'::regclass,
 'public.friendships'::regclass) and relrowsecurity
"""
reachable_bypass = """
select count(*) from pg_roles a cross join pg_roles r
where a.rolname in ('anon','authenticated') and pg_has_role(a.oid,r.oid,'MEMBER')
 and (r.rolbypassrls or r.rolsuper)
"""
assert psql(conversation_rls).stdout.strip() == "2"
assert psql(reachable_bypass).stdout.strip() == "0"
for ddl in (
    "alter table public.direct_messages disable row level security",
    "alter table public.friendships disable row level security",
    "alter role authenticated bypassrls",
    "create role quota_bypass_fixture bypassrls; "
    "grant quota_bypass_fixture to anon with inherit false, set true",
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0, refused.stdout
    assert "requires enabled conversation RLS and no client-reachable RLS bypass" in refused.stderr, refused.stderr
    assert psql(conversation_rls).stdout.strip() == "2"
    assert psql(reachable_bypass).stdout.strip() == "0"
    assert psql("select count(*) from pg_roles where rolname='quota_bypass_fixture'").stdout.strip() == "0"
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
print("PASS: disabled conversation RLS and direct/SET ROLE bypass drift refused atomically")

# A delegated parameter SET privilege can suppress normal quota triggers
# even with RLS enabled. Check direct grants, inherited/SET ROLE grants,
# and the install session itself; every attempted migration rolls back.
replication_set = """
select count(*) from pg_roles a cross join pg_roles r
where a.rolname in ('anon','authenticated') and pg_has_role(a.oid,r.oid,'MEMBER')
 and has_parameter_privilege(r.oid,'session_replication_role','SET')
"""
assert psql(replication_set).stdout.strip() == "0"
for ddl in (
    "grant set on parameter session_replication_role to authenticated",
    "create role quota_replication_fixture; "
    "grant set on parameter session_replication_role to quota_replication_fixture; "
    "grant quota_replication_fixture to anon with inherit false, set true",
    "set local session_replication_role = replica",
):
    refused = install_candidate("-c", "begin; " + ddl, "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0, refused.stdout
    assert "requires origin triggers and no client-reachable replication SET" in refused.stderr, refused.stderr
    assert psql(replication_set).stdout.strip() == "0"
    assert psql("show session_replication_role").stdout.strip() == "origin"
    assert psql("select count(*) from pg_roles where rolname='quota_replication_fixture'").stdout.strip() == "0"
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
    assert psql("select count(*) from pg_trigger where tgname in ('unified_contact_on_accept','unified_contact_after_insert','unified_contact_pending_insert','unified_contact_pending_recheck')").stdout.strip() == "4"
print("PASS: replica-mode installer and direct/SET ROLE parameter grants refused atomically")

# The candidate relies on a single undirected friendship pair, even while
# pending. A similarly named index or uniqueness on only one orientation
# is not sufficient. Failed installs must restore the original index/guards.
friend_pair_state = """
select pg_get_indexdef(i.indexrelid)||':'||i.indisvalid::text||':'||i.indisready::text
from pg_index i where i.indexrelid='public.friendships_pair'::regclass
"""
original_friend_pair = psql(friend_pair_state).stdout.strip()
assert original_friend_pair
for replacement in (
    "",
    "create index friendships_pair on public.friendships(least(requester_id,recipient_id),greatest(requester_id,recipient_id))",
    "create unique index friendships_pair on public.friendships(requester_id,recipient_id)",
    "create unique index friendships_pair on public.friendships(least(requester_id,recipient_id),greatest(requester_id,recipient_id)) where status='accepted'",
    "create unique index friendships_pair on public.friendships(least(requester_id,recipient_id),greatest(requester_id,recipient_id),status)",
):
    refused = install_candidate("-c", "begin; drop index public.friendships_pair; " + replacement,
                                "-f", str(candidate), "-c", "commit")
    assert refused.returncode != 0 and "requires immediate unique undirected friendship pair index" in refused.stderr, refused.stderr
    assert psql(friend_pair_state).stdout.strip() == original_friend_pair
    assert psql(guard_state_sql).stdout.strip() == original_guard
    assert psql(friend_guard_state_sql).stdout.strip() == original_friend_guard
# Index identity is structural, not tied to its name.
renamed = install_candidate("-c", "begin; alter index public.friendships_pair rename to quota_pair_fixture",
                            "-f", str(candidate), "-c", "rollback")
assert renamed.returncode == 0, renamed.stderr
assert psql(friend_pair_state).stdout.strip() == original_friend_pair
print("PASS: missing, nonunique, directional, partial and status-scoped friendship pair indexes refuse candidate; renamed equivalent accepted")

def uid(n):
    return f"00000000-0000-4000-8000-{n:012d}"

def actor(n):
    return f"set local request.jwt.claim.sub='{uid(n)}';"

def dm(a,b):
    return f"insert into public.direct_messages(sender_id,recipient_id,body) values('{uid(a)}','{uid(b)}','fixture');"

def accept(a,b):
    return f"update public.friendships set status='accepted' where requester_id='{uid(a)}' and recipient_id='{uid(b)}';"

def pending(a,b):
    return f"insert into public.friendships(requester_id,recipient_id) values('{uid(a)}','{uid(b)}');"

def transaction(n, sql):
    return "begin isolation level read committed;" + actor(n) + sql + "select pg_sleep(0.25); commit;"

def concurrent(a,b):
    barrier = threading.Barrier(2)
    def run(sql):
        barrier.wait(timeout=5)
        return psql(sql, check=False)
    with ThreadPoolExecutor(max_workers=2) as pool:
        return list(pool.map(run, (a,b)))

def success(results):
    for result in results:
        assert result.returncode == 0, result.stderr

def count(a):
    return int(psql(f"select count(*) from private.new_contact_log where user_id='{uid(a)}'").stdout.strip())

# Four existing contacts and two competing actions for the last slot.
psql("begin;" + actor(100) + "".join(dm(100,n) for n in range(110,114)) +
     pending(100,114) + "commit;")
results = concurrent(transaction(100,dm(100,115)),transaction(114,accept(100,114)))
assert sum(x.returncode == 0 for x in results) == 1, [(x.returncode,x.stderr) for x in results]
assert "Free: daily new contact limit reached" in next(x.stderr for x in results if x.returncode)
assert count(100)==5 and count(114)==0
print("PASS: DM and accepted friendship compete for one shared slot")

# The same pair can accept and send a DM without double charging.
psql("begin;" + actor(200) + pending(200,201) + "commit;")
success(concurrent(transaction(200,dm(200,201)),transaction(201,accept(200,201))))
assert count(200)==1 and count(201)==0
print("PASS: same-pair DM and acceptance charge requester exactly once")

# The recipient can also send the first DM while accepting the invitation.
# Whichever path wins the same pair lock establishes the contact.
psql("begin;" + actor(210) + pending(210,211) + "commit;")
success(concurrent(transaction(211,dm(211,210)),transaction(211,accept(210,211))))
assert count(210)+count(211)==1
assert psql(f"select status from public.friendships where requester_id='{uid(210)}' and recipient_id='{uid(211)}'").stdout.strip()=="accepted"
assert psql(f"select count(*) from public.direct_messages where sender_id='{uid(211)}' and recipient_id='{uid(210)}'").stdout.strip()=="1"
print("PASS: recipient's concurrent first DM and acceptance establish one contact")

# After both messages and the relationship are gone, either member can
# start again. The original charge and timestamp survive concurrent retries.
psql("begin;" + actor(220) + dm(220,221) + "commit;")
original_pair = f"select user_id,recipient_id,created_at,confirmed_pair from private.new_contact_log where user_id in ('{uid(220)}','{uid(221)}')"
first_charge = psql(original_pair).stdout.strip()
assert first_charge.startswith(uid(220)+"|"+uid(221)+"|") and first_charge.endswith("|t")
psql(transaction(220,"set local role authenticated;"+f"delete from public.direct_messages where sender_id='{uid(220)}';"))
assert psql(f"select count(*) from public.direct_messages where sender_id='{uid(220)}'").stdout.strip()=="0"
success(concurrent(transaction(221,"set local role authenticated;"+dm(221,220)),
                   transaction(220,"set local role authenticated;"+dm(220,221))))
assert psql(original_pair).stdout.strip() == first_charge
print("PASS: concurrent reverse recontact after last-message deletion keeps the original charge")

# Reciprocal first DMs share a pair lock; only the initiating sender is charged.
success(concurrent(transaction(300,dm(300,301)),transaction(301,dm(301,300))))
assert count(300)+count(301)==1
print("PASS: reciprocal first DMs do not double-charge the pair")

# Two simultaneous recipients accept pending requests from a Free requester.
psql("begin;" + actor(400) + "".join(dm(400,n) for n in range(410,414)) +
     pending(400,414)+pending(400,415)+"commit;")
results=concurrent(transaction(414,accept(400,414)),transaction(415,accept(400,415)))
assert sum(x.returncode == 0 for x in results)==1
assert "Free: daily new contact limit reached" in next(x.stderr for x in results if x.returncode)
assert count(400)==5 and count(414)==0 and count(415)==0
assert psql(f"select count(*) from public.friendships where requester_id='{uid(400)}' and status='pending'").stdout.strip()=="1"
print("PASS: simultaneous acceptances preserve one pending invitation and hard cap")

# Two first DMs from one Free sender race for the fifth rolling slot.
psql("begin;" + actor(500) + "".join(dm(500,n) for n in range(510,514)) + "commit;")
results=concurrent(transaction(500,dm(500,514)),transaction(500,dm(500,515)))
assert sum(x.returncode == 0 for x in results)==1, [(x.returncode,x.stderr) for x in results]
assert "Free: daily new contact limit reached" in next(x.stderr for x in results if x.returncode)
assert count(500)==5
assert psql(f"select count(*) from public.direct_messages where sender_id='{uid(500)}' and recipient_id in ('{uid(514)}','{uid(515)}')").stdout.strip()=="1"
print("PASS: competing first DMs cannot exceed one remaining Free slot")

# Multiple concurrent outbound DMs from one Free user must not oversubscribe.
psql("begin;" + actor(600) + "".join(dm(600,n) for n in range(610,614)) + "commit;")
barrier = threading.Barrier(4)
def race_dm(target):
    barrier.wait(timeout=5)
    return psql(transaction(600,dm(600,target)), check=False)
with ThreadPoolExecutor(max_workers=4) as pool:
    outcomes=list(pool.map(race_dm,range(614,618)))
assert sum(x.returncode==0 for x in outcomes)==1, [(x.returncode,x.stderr) for x in outcomes]
assert all('Free: daily new contact limit reached' in x.stderr for x in outcomes if x.returncode)
assert count(600)==5
print('PASS: four simultaneous DMs cannot oversubscribe the final Free slot')

# Retry the losing recipient after the rolling quota window expires.
# Keep this fixture isolated from production and do not change clock globally.
psql(f"update private.new_contact_log set created_at=now()-interval '25 hours' where user_id='{uid(600)}' and recipient_id='{uid(610)}'")
psql("begin;" + actor(600) + dm(600,618) + "commit;")
assert count(600)==6
assert psql(f"select count(*) from private.new_contact_log where user_id='{uid(600)}' and created_at>now()-interval '24 hours'").stdout.strip()=="5"
print('PASS: expired contact slot is reusable without erasing historical ledger')

# A rejected sixth first DM must remain absent from the ledger and messages.
psql("begin;" + actor(700) + "".join(dm(700,n) for n in range(710,715)) + "commit;")
rejected=psql(transaction(700,dm(700,715)),check=False)
assert rejected.returncode != 0 and 'Free: daily new contact limit reached' in rejected.stderr
assert count(700)==5
assert psql(f"select count(*) from public.direct_messages where sender_id='{uid(700)}' and recipient_id='{uid(715)}'").stdout.strip()=="0"
assert psql(f"select count(*) from private.new_contact_log where user_id='{uid(700)}' and recipient_id='{uid(715)}'").stdout.strip()=="0"
print('PASS: rejected sixth DM leaves no message or ledger side effects')

# A rejected sixth acceptance must leave the friendship pending and ledger untouched.
psql("begin;" + actor(800) + "".join(dm(800,n) for n in range(810,815)) + pending(800,815) + "commit;")
rejected=psql(transaction(815,accept(800,815)),check=False)
assert rejected.returncode != 0 and 'Free: daily new contact limit reached' in rejected.stderr
assert count(800)==5 and count(815)==0
assert psql(f"select status from public.friendships where requester_id='{uid(800)}' and recipient_id='{uid(815)}'").stdout.strip()=="pending"
print('PASS: rejected sixth acceptance preserves pending invitation and ledger')

# A blocked pair cannot establish a contact even when quota remains.
psql("begin;" + actor(900) + pending(900,901) + "commit;")
psql(f"insert into public.user_blocks(blocker_id,blocked_id) values('{uid(901)}','{uid(900)}')")
blocked=psql(transaction(901,accept(900,901)),check=False)
assert blocked.returncode != 0 and 'Contact not permitted' in blocked.stderr
assert count(900)==0 and count(901)==0
assert psql(f"select status from public.friendships where requester_id='{uid(900)}' and recipient_id='{uid(901)}'").stdout.strip()=="pending"
print('PASS: blocked contact acceptance cannot bypass pair permissions')

# Suspended requesters cannot gain a new contact through acceptance.
psql("begin;" + actor(920) + pending(920,921) + "commit;")
psql(f"insert into private.account_suspensions(user_id,revoked_at,expires_at) values('{uid(920)}',null,now()+interval '1 hour')")
suspended=psql(transaction(921,accept(920,921)),check=False)
assert suspended.returncode != 0 and 'Contact not permitted' in suspended.stderr
assert count(920)==0 and count(921)==0
assert psql(f"select status from public.friendships where requester_id='{uid(920)}' and recipient_id='{uid(921)}'").stdout.strip()=="pending"
print('PASS: suspended requester cannot establish contact through acceptance')

# Concurrent identical message IDs but different peers: only the actually
# inserted row may charge quota. This exercises the AFTER statement relation.
same_id=uid(990)
def conflicting_dm(a,b):
    return f"insert into public.direct_messages(id,sender_id,recipient_id,body) values('{same_id}','{uid(a)}','{uid(b)}','fixture') on conflict(id) do nothing;"
success(concurrent(transaction(940,conflicting_dm(940,941)),transaction(950,conflicting_dm(950,951))))
assert count(940)+count(950)==1
assert psql(f"select count(*) from public.direct_messages where id='{same_id}'").stdout.strip()=="1"
print("PASS: conflict-skipped concurrent DM cannot spend contact quota")

# A held advisory lock does not refresh a repeatable-read snapshot. Until a
# lock-row design is deployed, explicitly reject unsupported isolation modes.
psql("begin;"+actor(960)+pending(960,961)+"commit;")
for level in ("repeatable read","serializable"):
    for n,statement in ((960,dm(960,962)),(961,accept(960,961))):
        result=psql(f"begin isolation level {level};"+actor(n)+statement+"commit;",check=False)
        assert result.returncode!=0 and "Contact quota requires read committed isolation" in result.stderr, result.stderr
    assert count(960)==0 and count(961)==0
    assert psql(f"select status from public.friendships where requester_id='{uid(960)}' and recipient_id='{uid(961)}'").stdout.strip()=="pending"
print("PASS: unsupported transaction snapshots fail closed without side effects")
psql("begin isolation level read committed;"+actor(961)+accept(960,961)+"commit;")
assert count(960)==1 and count(961)==0
print("PASS: supported isolation can retry acceptance")

# The quota window and Premium entitlement must be evaluated at the actual
# serialized decision instant, not at the start of a slow transaction.
# These fixtures use relative DB timestamps, never a global clock override.
psql("begin;" + actor(1000) + "".join(dm(1000,n) for n in range(1010,1015)) + "commit;")
crossed = psql(
    "begin;" + actor(1000) +
    f"update private.new_contact_log set created_at=transaction_timestamp()-interval '24 hours'+interval '0.2 seconds' where user_id='{uid(1000)}' and recipient_id='{uid(1010)}';" +
    "select pg_sleep(0.5);" + dm(1000,1015) +
    f"select created_at>transaction_timestamp()+interval '0.2 seconds' from private.new_contact_log where user_id='{uid(1000)}' and recipient_id='{uid(1015)}';" +
    "commit;"
)
assert crossed.stdout.strip() == "t", crossed.stdout
assert count(1000)==6
assert psql(f"select count(*) from private.new_contact_log where user_id='{uid(1000)}' and created_at>clock_timestamp()-interval '24 hours'").stdout.strip()=="5"
print("PASS: elapsed rolling slot is reusable and new charge is not backdated")

psql("begin;" + actor(1100) + "".join(dm(1100,n) for n in range(1110,1115)) + pending(1100,1116) + "commit;")
for actor_id, action in ((1100, dm(1100,1115)), (1116, accept(1100,1116))):
    expired = psql(
        "begin;" + actor(actor_id) +
        f"insert into public.premium_entitlements(user_id,valid_until) values('{uid(1100)}',transaction_timestamp()+interval '0.2 seconds');" +
        "select pg_sleep(0.5);" + action + "commit;", check=False
    )
    assert expired.returncode != 0 and "Free: daily new contact limit reached" in expired.stderr, expired.stderr
    assert count(1100)==5
    assert psql(f"select count(*) from public.premium_entitlements where user_id='{uid(1100)}'").stdout.strip()=="0"
assert psql(f"select count(*) from public.direct_messages where sender_id='{uid(1100)}' and recipient_id='{uid(1115)}'").stdout.strip()=="0"
assert psql(f"select status from public.friendships where requester_id='{uid(1100)}' and recipient_id='{uid(1116)}'").stdout.strip()=="pending"
print("PASS: Premium expiring inside a transaction cannot bypass DM or acceptance quota")

# INSERT is not acceptance. Exercise the trigger independently of RLS
# with a privileged fixture session and a deliberately drifted pair policy.
psql("begin;" + actor(1200) + pending(1200,1201) + "commit;")
assert count(1200)==0 and count(1201)==0
direct = psql(transaction(1200,
    f"insert into public.friendships(requester_id,recipient_id,status) values('{uid(1200)}','{uid(1202)}','accepted');"),
    check=False)
assert direct.returncode != 0 and "Friendship must start pending" in direct.stderr, direct.stderr
psql(f"insert into public.user_blocks(blocker_id,blocked_id) values('{uid(1203)}','{uid(1200)}')")
blocked = psql(transaction(1200,pending(1200,1203)),check=False)
assert blocked.returncode != 0 and "Contact not permitted" in blocked.stderr, blocked.stderr
spoofed = psql(transaction(1204,pending(1200,1204)),check=False)
assert spoofed.returncode != 0 and "Invalid requester" in spoofed.stderr, spoofed.stderr
assert psql(f"select count(*) from public.friendships where requester_id='{uid(1200)}'").stdout.strip()=="1"
assert count(1200)==0 and count(1203)==0 and count(1204)==0
psql(transaction(1201,accept(1200,1201)))
assert count(1200)==1 and count(1201)==0
print("PASS: pending-only insertion, blocked/spoofed request denial and normal recipient acceptance")

# The independent pending-request cap uses the same serialized decision time.
# An elapsed slot must be usable in a long transaction without backdating.
def spam_count(n, rolling=False):
    window = " and created_at>clock_timestamp()-interval '24 hours'" if rolling else ""
    return int(psql(f"select count(*) from private.friend_request_log where user_id='{uid(n)}'" + window).stdout.strip())

psql("begin;" + actor(1300) + "".join(pending(1300,n) for n in range(1310,1340)) + "commit;")
crossed = psql(
    "begin;" + actor(1300) +
    f"update private.friend_request_log set created_at=transaction_timestamp()-interval '24 hours'+interval '0.2 seconds' where ctid=(select ctid from private.friend_request_log where user_id='{uid(1300)}' limit 1);" +
    "select pg_sleep(0.5);" + pending(1300,1340) +
    f"select max(created_at)>transaction_timestamp()+interval '0.2 seconds' from private.friend_request_log where user_id='{uid(1300)}';" +
    "commit;"
)
assert crossed.stdout.strip() == "t", crossed.stdout
assert spam_count(1300)==31 and spam_count(1300,True)==30 and count(1300)==0
rejected=psql(transaction(1300,pending(1300,1341)),check=False)
assert rejected.returncode!=0 and "Friend request daily limit reached" in rejected.stderr, rejected.stderr
assert spam_count(1300)==31
print("PASS: pending-request rolling window uses actual decision time; no established quota charge")

# Concurrent pending requests contend for the last independent spam slot.
psql("begin;" + actor(1400) + "".join(pending(1400,n) for n in range(1410,1439)) + "commit;")
results=concurrent(transaction(1400,pending(1400,1439)),transaction(1400,pending(1400,1440)))
assert sum(x.returncode==0 for x in results)==1
assert "Friend request daily limit reached" in next(x.stderr for x in results if x.returncode)
assert spam_count(1400)==30 and count(1400)==0
print("PASS: competing pending requests cannot exceed the independent 30-request cap")
for level in ("repeatable read","serializable"):
    result=psql(f"begin isolation level {level};"+actor(1500)+pending(1500,1501)+"commit;",check=False)
    assert result.returncode!=0 and "Friend request rate requires read committed isolation" in result.stderr, result.stderr
assert spam_count(1500)==0 and count(1500)==0
psql(transaction(1500,pending(1500,1501)))
assert spam_count(1500)==1 and count(1500)==0
print("PASS: pending-request unsupported snapshots fail closed; supported retry succeeds")

# Production has an undirected pair index: crossed requests must not create
# two rows or a phantom spam charge from the transaction that lost uniqueness.
results=concurrent(transaction(1600,pending(1600,1601)),transaction(1601,pending(1601,1600)))
assert sum(x.returncode==0 for x in results)==1, [(x.returncode,x.stderr) for x in results]
assert "duplicate key value violates unique constraint" in next(x.stderr for x in results if x.returncode)
winner,recipient=(1600,1601) if results[0].returncode==0 else (1601,1600)
assert spam_count(winner)==1 and spam_count(recipient)==0
assert count(winner)==count(recipient)==0
assert psql(f"select count(*) from public.friendships where requester_id in ('{uid(1600)}','{uid(1601)}')").stdout.strip()=="1"
psql(transaction(recipient,accept(winner,recipient)))
assert count(winner)==1 and count(recipient)==0
print("PASS: crossed pending requests respect production pair uniqueness; loser rolls back spam and acceptance charges only winner")

# Authorization must be evaluated after BOTH locks that can delay acceptance.
# Hold one lock, wait for a real blocked backend, commit revocation in that
# interval, then release the lock. No timing guess or hosted accounts.
import time

def revoke_while_accept_waits(requester, recipient, lock_key, revoke_sql, label):
    psql("begin;"+actor(requester)+pending(requester,recipient)+"commit;")
    holder = subprocess.Popen(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True,
    )
    app = "quota_accept_wait_" + str(requester)
    with ThreadPoolExecutor(max_workers=1) as pool:
        try:
            holder.stdin.write(
                "begin; select 'ready' from pg_advisory_xact_lock(hashtextextended('"+
                lock_key+"',0));\n"
            )
            holder.stdin.flush()
            assert holder.stdout.readline().strip() == "ready"
            future = pool.submit(psql, "set application_name='"+app+"'; "+
                                 transaction(recipient,accept(requester,recipient)), check=False)
            deadline = time.monotonic()+5
            waiting = False
            while time.monotonic()<deadline and not future.done():
                waiting = psql(
                    "select exists(select 1 from pg_stat_activity where application_name='"+
                    app+"' and wait_event_type='Lock' and wait_event='advisory')"
                ).stdout.strip()=="t"
                if waiting:
                    break
                time.sleep(0.05)
            assert waiting, "acceptance did not reach the expected advisory wait"
            psql(revoke_sql)
        finally:
            if holder.poll() is None:
                holder.stdin.write("rollback;\n\\q\n")
                holder.stdin.flush()
                holder.wait(timeout=5)
        assert holder.returncode==0
        outcome=future.result(timeout=15)
    assert outcome.returncode!=0 and "Contact not permitted" in outcome.stderr, outcome.stderr
    assert count(requester)==count(recipient)==0
    assert psql(f"select status from public.friendships where requester_id='{uid(requester)}' and recipient_id='{uid(recipient)}'").stdout.strip()=="pending"
    print("PASS: acceptance rechecks pair permissions after "+label)

revoke_while_accept_waits(1700,1701,"contact-pair:"+uid(1700)+":"+uid(1701),
    f"insert into public.user_blocks(blocker_id,blocked_id) values('{uid(1701)}','{uid(1700)}')",
    "pair lock wait (new block)")
revoke_while_accept_waits(1710,1711,"new-contact:"+uid(1710),
    f"insert into private.account_suspensions(user_id,revoked_at,expires_at) values('{uid(1710)}',null,clock_timestamp()+interval '1 hour')",
    "owner lock wait (new suspension)")

# The DM INSERT RLS policy is evaluated within the original statement's
# snapshot. Revocation committed during a lock wait must also be checked by
# the volatile statement trigger after both locks. Exercise authenticated
# inserts (not just privileged fixtures), including an established contact.
def revoke_while_dm_waits(sender, recipient, lock_key, revoke_sql, label, established=False, attempted_recipient=None):
    if established:
        psql(transaction(sender,dm(sender,recipient)))
    before=count(sender)
    holder = subprocess.Popen(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True,
    )
    app="quota_dm_wait_"+str(sender)
    with ThreadPoolExecutor(max_workers=1) as pool:
        try:
            holder.stdin.write(
                "begin; select 'ready' from pg_advisory_xact_lock(hashtextextended('"+
                lock_key+"',0));\n"
            )
            holder.stdin.flush()
            assert holder.stdout.readline().strip()=="ready"
            future=pool.submit(psql,
                "set application_name='"+app+"'; "+
                transaction(sender,"set local role authenticated;"+dm(sender,recipient if attempted_recipient is None else attempted_recipient)),
                check=False)
            deadline=time.monotonic()+5
            waiting=False
            while time.monotonic()<deadline and not future.done():
                waiting=psql(
                    "select exists(select 1 from pg_stat_activity where application_name='"+
                    app+"' and wait_event_type='Lock' and wait_event='advisory')"
                ).stdout.strip()=="t"
                if waiting:
                    break
                time.sleep(0.05)
            assert waiting, "DM did not reach expected advisory wait"
            psql(revoke_sql)
        finally:
            if holder.poll() is None:
                holder.stdin.write("rollback;\n\\q\n")
                holder.stdin.flush()
                holder.wait(timeout=5)
        assert holder.returncode==0
        outcome=future.result(timeout=15)
    assert outcome.returncode!=0 and "Contact not permitted" in outcome.stderr, outcome.stderr
    assert count(sender)==before and count(recipient)==0
    assert psql(f"select count(*) from public.direct_messages where sender_id='{uid(sender)}' and recipient_id='{uid(recipient)}'").stdout.strip()==("1" if established else "0")
    print("PASS: DM rechecks permissions after "+label)

revoke_while_dm_waits(1720,1721,"contact-pair:"+uid(1720)+":"+uid(1721),
    f"insert into public.user_blocks(blocker_id,blocked_id) values('{uid(1721)}','{uid(1720)}')",
    "pair lock wait (new block)")
revoke_while_dm_waits(1730,1731,"new-contact:"+uid(1730),
    f"insert into private.account_suspensions(user_id,revoked_at,expires_at) values('{uid(1730)}',null,clock_timestamp()+interval '1 hour')",
    "owner lock wait (new suspension)")
revoke_while_dm_waits(1740,1741,"new-contact:"+uid(1740),
    f"insert into public.user_blocks(blocker_id,blocked_id) values('{uid(1741)}','{uid(1740)}')",
    "owner lock wait (established contact blocked)", established=True)

# A future BEFORE trigger may rewrite the attempted recipient after
# free_new_contact_guard. The transition-table trigger must serialize and
# reauthorize the actual pair, not rely on the original lock. Use isolated
# fixture IDs and remove the synthetic trigger even on failure.
psql(f"""
create function private.fixture_rewrite_dm_recipient() returns trigger
language plpgsql set search_path='' as $rewrite$
begin
 if new.sender_id='{uid(8900)}'::uuid and new.recipient_id='{uid(8901)}'::uuid then
   new.recipient_id:='{uid(8902)}'::uuid;
 end if;
 return new;
end $rewrite$;
create trigger zz_fixture_rewrite_dm_recipient before insert on public.direct_messages
for each row execute function private.fixture_rewrite_dm_recipient();
""")
try:
    revoke_while_dm_waits(8900,8902,"contact-pair:"+uid(8900)+":"+uid(8902),
        f"insert into public.user_blocks(blocker_id,blocked_id) values('{uid(8902)}','{uid(8900)}')",
        "final recipient pair lock wait (rewritten recipient blocked)", attempted_recipient=8901)
    assert psql(f"select count(*) from public.direct_messages where sender_id='{uid(8900)}'").stdout.strip()=="0"
    # A legitimate retry after unblock must charge exactly the actual peer.
    psql(f"delete from public.user_blocks where blocker_id='{uid(8902)}' and blocked_id='{uid(8900)}'")
    psql(transaction(8900,"set local role authenticated;"+dm(8900,8901)))
    assert count(8900)==1
    assert psql(f"select recipient_id from private.new_contact_log where user_id='{uid(8900)}'").stdout.strip()==uid(8902)
    assert psql(f"select recipient_id from public.direct_messages where sender_id='{uid(8900)}'").stdout.strip()==uid(8902)
    print("PASS: rewritten recipient retry charges only the final pair")
finally:
    psql("drop trigger zz_fixture_rewrite_dm_recipient on public.direct_messages; drop function private.fixture_rewrite_dm_recipient()")

# A reverse pending request can wait on the undirected pair's unique index
# after the BEFORE guard and INSERT policy have already checked the block.
# Simulate a concurrent removal and optional block in the same transaction.
# The AFTER guard must reject a newly forbidden INSERT, but not a valid retry.
def pending_after_unique_wait(original, requester, blocked, suspended=False):
    psql(transaction(original,pending(original,requester)))
    holder = subprocess.Popen(
        ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True,
    )
    app = "quota_pending_unique_wait_" + str(requester)
    with ThreadPoolExecutor(max_workers=1) as pool:
        try:
            setup = (
                f"begin; delete from public.friendships where requester_id='{uid(original)}' "
                f"and recipient_id='{uid(requester)}'; "
            )
            if blocked:
                setup += (
                    "insert into public.user_blocks(blocker_id,blocked_id) "
                    f"values('{uid(original)}','{uid(requester)}'); "
                )
            if suspended:
                setup += (
                    "insert into private.account_suspensions(user_id,revoked_at,expires_at) "
                    f"values('{uid(requester)}',null,clock_timestamp()+interval '1 hour'); "
                )
            holder.stdin.write(setup + "select 'ready';\n")
            holder.stdin.flush()
            assert holder.stdout.readline().strip() == "ready"
            future = pool.submit(
                psql, "set application_name='"+app+"'; "+
                transaction(requester,"set local role authenticated;"+pending(requester,original)),
                check=False,
            )
            deadline = time.monotonic()+5
            waiting = False
            while time.monotonic()<deadline and not future.done():
                waiting = psql(
                    "select exists(select 1 from pg_stat_activity where application_name='"+
                    app+"' and wait_event_type='Lock' and wait_event='transactionid')"
                ).stdout.strip()=="t"
                if waiting:
                    break
                time.sleep(0.05)
            assert waiting, "pending request did not reach unique-index transaction wait"
            holder.stdin.write("commit;\n\\q\n")
            holder.stdin.flush()
            holder.wait(timeout=5)
        finally:
            if holder.poll() is None:
                holder.stdin.write("rollback;\n\\q\n")
                holder.stdin.flush()
                holder.wait(timeout=5)
        assert holder.returncode==0
        outcome = future.result(timeout=15)
    rows = psql(
        f"select status from public.friendships where requester_id='{uid(requester)}' "
        f"and recipient_id='{uid(original)}'"
    ).stdout.strip()
    if blocked or suspended:
        assert outcome.returncode!=0 and "Contact not permitted" in outcome.stderr, outcome.stderr
        assert rows=="" and spam_count(requester)==0
        reason = "suspension" if suspended else "block"
        print("PASS: pending request rechecks "+reason+" after unique-index wait; no phantom spam charge")
    else:
        assert outcome.returncode==0, outcome.stderr
        assert rows=="pending" and spam_count(requester)==1
        print("PASS: unblocked pending request can finish after unique-index wait")
    assert count(requester)==count(original)==0
    assert spam_count(original)==1

pending_after_unique_wait(1750,1751,True)
pending_after_unique_wait(1760,1761,False)
pending_after_unique_wait(1860,1861,False,suspended=True)

# Conflict-skipped pending invitations must not spend the independent spam
# budget. These requests use the actual authenticated fixture role.
def pending_ignore(a,b):
    return pending(a,b).rstrip(";") + " on conflict do nothing;"

psql(transaction(1770,"set local role authenticated;"+pending(1770,1771)))
psql(transaction(1770,"set local role authenticated;"+pending_ignore(1770,1771)*3))
assert spam_count(1770)==1 and count(1770)==0
psql(transaction(1770,"set local role authenticated;"+ "".join(pending(1770,n) for n in range(1780,1809))))
assert spam_count(1770)==30
# Retry of an existing row is still a no-op at the cap; a new request is not.
psql(transaction(1770,"set local role authenticated;"+pending_ignore(1770,1771)))
refused=psql(transaction(1770,"set local role authenticated;"+pending_ignore(1770,1809)),check=False)
assert refused.returncode!=0 and "Friend request daily limit reached" in refused.stderr, refused.stderr
assert spam_count(1770)==30 and count(1770)==0
assert psql(f"select count(*) from public.friendships where requester_id='{uid(1770)}'").stdout.strip()=="30"
print("PASS: duplicate pending no-op does not spend quota; actual request still denied at cap")

# A mixed multi-row INSERT charges only the inserted rows. If the batch
# exceeds the remaining budget all rows and spam charges roll back.
psql(transaction(1810,"set local role authenticated;"+ "".join(pending(1810,n) for n in range(1811,1840))))
mixed=f"insert into public.friendships(requester_id,recipient_id,status) values ('{uid(1810)}','{uid(1811)}','pending'),('{uid(1810)}','{uid(1840)}','pending'),('{uid(1810)}','{uid(1841)}','pending') on conflict do nothing;"
refused=psql(transaction(1810,"set local role authenticated;"+mixed),check=False)
assert refused.returncode!=0 and "Friend request daily limit reached" in refused.stderr, refused.stderr
assert spam_count(1810)==29 and count(1810)==0
assert psql(f"select count(*) from public.friendships where requester_id='{uid(1810)}'").stdout.strip()=="29"
psql(transaction(1810,"set local role authenticated;"+pending_ignore(1810,1811)+pending_ignore(1810,1840)))
assert spam_count(1810)==30
print("PASS: mixed pending batch rolls back atomically at cap and a valid retry charges once")

# Concurrent conflict-skipping attempts for the same pair are serialized.
success(concurrent(transaction(1850,"set local role authenticated;"+pending_ignore(1850,1851)),
                   transaction(1850,"set local role authenticated;"+pending_ignore(1850,1851))))
assert spam_count(1850)==1 and count(1850)==0
assert psql(f"select count(*) from public.friendships where requester_id='{uid(1850)}'").stdout.strip()=="1"
print("PASS: concurrent duplicate pending requests charge exactly once")

# The independent request-rate budget is not a reservation: cancelling or
# declining a pending request must not refund spam capacity or spend an
# established-contact slot. Exercise the actual authenticated DELETE policy.
def remove_friend(a,b,status):
    return (f"delete from public.friendships where requester_id='{uid(a)}' "
            f"and recipient_id='{uid(b)}' and status='{status}';")

psql(transaction(1770,"set local role authenticated;"+remove_friend(1770,1771,"pending")))
assert spam_count(1770)==30 and count(1770)==0
refused=psql(transaction(1770,"set local role authenticated;"+pending(1770,1771)),check=False)
assert refused.returncode!=0 and "Friend request daily limit reached" in refused.stderr, refused.stderr
assert psql(f"select count(*) from public.friendships where requester_id='{uid(1770)}'").stdout.strip()=="29"
assert spam_count(1770)==30 and count(1770)==0
print("PASS: pending cancellation cannot refund request-rate capacity")

psql(transaction(1900,"set local role authenticated;"+pending(1900,1901)))
# A third party cannot remove someone else's pending invitation.
psql(transaction(1902,"set local role authenticated;"+remove_friend(1900,1901,"pending")))
assert psql(f"select status from public.friendships where requester_id='{uid(1900)}' and recipient_id='{uid(1901)}'").stdout.strip()=="pending"
psql(transaction(1901,"set local role authenticated;"+remove_friend(1900,1901,"pending")))
assert count(1900)==count(1901)==0 and spam_count(1900)==1
psql(transaction(1900,"set local role authenticated;"+pending(1900,1901)))
psql(transaction(1901,"set local role authenticated;"+accept(1900,1901)))
assert count(1900)==1 and count(1901)==0 and spam_count(1900)==2
psql(transaction(1900,"set local role authenticated;"+ "".join(dm(1900,n) for n in range(1910,1914))))
assert count(1900)==5
# Removing an established relationship must not erase the requester's
# ledger or refund the daily contact cap. Re-establishing the same directed
# pair stays idempotent even while five distinct contacts occupy the window.
psql(transaction(1901,"set local role authenticated;"+remove_friend(1900,1901,"accepted")))
assert count(1900)==5 and count(1901)==0
psql(transaction(1900,"set local role authenticated;"+pending(1900,1901)+pending(1900,1914)))
psql(transaction(1901,"set local role authenticated;"+accept(1900,1901)))
refused=psql(transaction(1914,"set local role authenticated;"+accept(1900,1914)),check=False)
assert refused.returncode!=0 and "Free: daily new contact limit reached" in refused.stderr, refused.stderr
assert count(1900)==5 and count(1901)==0 and count(1914)==0 and spam_count(1900)==4
assert psql(f"select status from public.friendships where requester_id='{uid(1900)}' and recipient_id='{uid(1914)}'").stdout.strip()=="pending"
print("PASS: decline, remove and reaccept preserve independent spam and established-contact accounting")

# In the disposable fixture only, remove the normal table pair constraints
# within the same transaction. The new server guard must reject invalid
# pairs before relying on the permissive block helper or spending quota.
for target in (f"'{uid(1920)}'", "null"):
    invalid=psql(
        "begin; alter table public.friendships drop constraint friendships_check;"
        "alter table public.friendships alter column recipient_id drop not null;"
        + actor(1920) + "set local role authenticated;"
        + f"insert into public.friendships(requester_id,recipient_id) values('{uid(1920)}',{target});"
        + "commit;",check=False)
    assert invalid.returncode!=0 and "Invalid contact pair" in invalid.stderr, invalid.stderr
    assert count(1920)==0 and spam_count(1920)==0
    assert psql("select count(*) from pg_constraint where conrelid='public.friendships'::regclass and conname='friendships_check'").stdout.strip()=="1"
    assert psql("select attnotnull from pg_attribute where attrelid='public.friendships'::regclass and attname='recipient_id'").stdout.strip()=="t"
print("PASS: invalid pending pair denied independently of table pair constraints; rollback restores schema")

# A direct-message attempt must reject self/null recipients at the first
# guard, even if an existing message ID would skip the actual INSERT.
# Only this isolated fixture temporarily relaxes its NOT NULL constraint.
psql(transaction(1930,"set local role authenticated;"+dm(1930,1931)))
existing_mid=psql(f"select id from public.direct_messages where sender_id='{uid(1930)}'").stdout.strip()
assert existing_mid
for target in (f"'{uid(1930)}'", "null"):
    denied=psql(
        "begin; alter table public.direct_messages alter column recipient_id drop not null;"
        + actor(1930) + "set local role authenticated;"
        + f"insert into public.direct_messages(id,sender_id,recipient_id,body) values('{existing_mid}','{uid(1930)}',{target},'fixture') on conflict do nothing;"
        + "commit;",check=False)
    assert denied.returncode!=0 and "Invalid contact pair" in denied.stderr, denied.stderr
    assert count(1930)==1
    assert psql(f"select count(*) from public.direct_messages where sender_id='{uid(1930)}'").stdout.strip()=="1"
    assert psql("select attnotnull from pg_attribute where attrelid='public.direct_messages'::regclass and attname='recipient_id'").stdout.strip()=="t"
print("PASS: invalid attempted DM pairs rejected even on conflict-skipped inserts")

# One recipient may accept several invitations in a single PATCH/UPDATE.
# If any requester is capped, the entire statement must roll back, leaving
# both pending invitations and neither recipient nor uncapped requester charged.
psql(transaction(1940,"set local role authenticated;"+pending(1940,1960)))
psql(transaction(1950,"set local role authenticated;"+
                 "".join(dm(1950,n) for n in range(1951,1956))+pending(1950,1960)))
assert count(1940)==0 and count(1950)==5 and count(1960)==0
batch_accept=(f"update public.friendships set status='accepted' where recipient_id='{uid(1960)}' "
              f"and requester_id in ('{uid(1940)}','{uid(1950)}') and status='pending';")
denied=psql(transaction(1960,"set local role authenticated;"+batch_accept),check=False)
assert denied.returncode!=0 and "Free: daily new contact limit reached" in denied.stderr, denied.stderr
assert count(1940)==0 and count(1950)==5 and count(1960)==0
assert psql(f"select count(*) from public.friendships where recipient_id='{uid(1960)}' and status='pending'").stdout.strip()=="2"
# Age one existing fixture ledger entry; do not change the global clock.
psql(f"update private.new_contact_log set created_at=clock_timestamp()-interval '25 hours' where user_id='{uid(1950)}' and recipient_id='{uid(1951)}'")
psql(transaction(1960,"set local role authenticated;"+batch_accept))
assert count(1940)==1 and count(1950)==6 and count(1960)==0
assert spam_count(1940)==spam_count(1950)==1
assert psql(f"select count(*) from public.friendships where recipient_id='{uid(1960)}' and status='accepted'").stdout.strip()=="2"
assert psql(f"select count(*) from private.new_contact_log where user_id='{uid(1950)}' and created_at>clock_timestamp()-interval '24 hours'").stdout.strip()=="5"
print("PASS: batched acceptance is atomic; explicit retry after window expiry charges only requesters")
