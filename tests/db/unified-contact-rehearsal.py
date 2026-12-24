"""Rehearse #39, #15, #54 and #55 before the ordinary disposable CI tests."""
from pathlib import Path
import os
import re
import subprocess

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DRAFTS = ROOT / "supabase" / "drafts"
BOUNDARY = re.compile(r"(?im)^[ \t]*(?:begin(?: isolation level read committed)?|commit|rollback|end transaction|start transaction|abort)[ \t]*;[ \t]*$")


def inner_sql(path, opening="begin;"):
    # These migrations are stand-alone transactions. Keep the statements between
    # their outer boundaries, so neither file can commit the rehearsal.
    source = path.read_text()
    boundaries = list(BOUNDARY.finditer(source))
    if [m.group().strip().lower() for m in boundaries] != [opening, "commit;"]:
        raise ValueError(f"Review transaction boundaries in {path.name}")
    start, end = boundaries
    if any(line.strip() and not line.lstrip().startswith("--") for line in
           (source[:start.start()] + source[end.end():]).splitlines()):
        raise ValueError(f"Unexpected statements outside transaction in {path.name}")
    return source[start.end():end.start()]


def between(source, first, last):
    return source[source.index(first):source.index(last, source.index(first) + len(first))]


def location_setup():
    # The quota fixture already supplies blocks, Premium, chat and RLS.
    # Only reuse the share table definition from the separate GPS schema.
    db = ROOT / "db"
    base = (db / "gps-staging-base.sql").read_text()
    return "\n".join((
        """CREATE TABLE auth.users(id uuid PRIMARY KEY);
           CREATE TABLE public.profiles(id uuid PRIMARY KEY);
           ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
           INSERT INTO auth.users SELECT private.fixture_id(n) FROM generate_series(1,8) n;
           INSERT INTO public.profiles SELECT id FROM auth.users;""",
        between(base, "create table public.live_location_shares (",
                "create index live_location_shares_expiry_idx"),
        "ALTER TABLE public.live_location_shares ENABLE ROW LEVEL SECURITY;",
        inner_sql(db / "live-location-block-revocation-draft.sql",
                  "begin isolation level read committed;"),
        (db / "gps-staging-rpc.sql").read_text(),
        (DRAFTS / "approximate_location_1km.sql").read_text(),
        inner_sql(DRAFTS / "enforce_live_location_precision.sql"),
    ))


def setup():
    source = (HERE / "unified-contact-fixture.sql").read_text()
    # Use the same original functions, table ACLs and RLS as the normal
    # fixture. Postpone all migrations until the full schema is present.
    return "\n".join((
        between(source, "DO $$ BEGIN", r"\ir ../../supabase/drafts/revoke_client_non_dml_grants.sql"),
        between(source, "-- Enable conversation RLS", "\nBEGIN;"),
        source[source.index("GRANT USAGE ON SCHEMA public,private,auth"):],
        (HERE / "unified-contact-chat-dependencies.sql").read_text(),
        """INSERT INTO private.new_contact_log(user_id,recipient_id,created_at)
           VALUES(private.fixture_id(8850),private.fixture_id(8851),now()-interval '48 hours');
           CREATE TEMP TABLE old_permissions AS
            SELECT oid,relacl FROM pg_class WHERE oid IN ('public.user_blocks'::regclass,
             'public.direct_messages'::regclass,'public.event_comments'::regclass);
           CREATE TEMP TABLE old_columns AS SELECT attnum,attacl FROM pg_attribute
            WHERE attrelid='public.direct_messages'::regclass AND attnum>0;"""
    ))


def permissions():
    return "\n".join((
        inner_sql(DRAFTS / "revoke_client_non_dml_grants.sql"),
        inner_sql(ROOT / "db" / "direct-message-server-timestamps-draft.sql"),
    ))


def changes():
    return "\n".join((
        permissions(),
        (DRAFTS / "unified_contact_on_accept.sql").read_text(),
        """
        SELECT private.assert_ok(
         NOT has_table_privilege('authenticated','public.user_blocks','TRIGGER,TRUNCATE')
         AND NOT has_column_privilege('authenticated','public.direct_messages','created_at','INSERT')
         AND NOT has_column_privilege('authenticated','public.direct_messages','read_at','INSERT')
         AND has_column_privilege('authenticated','public.direct_messages','read_at','UPDATE')
         AND (SELECT NOT confirmed_pair AND created_at=now()-interval '48 hours'
              FROM private.new_contact_log WHERE user_id=private.fixture_id(8850)),
         'combined permissions and unconfirmed historical row');
        """,
        (HERE / "unified-contact-recontact.sql").read_text(),
        location_setup(),
        (HERE / "unified-contact-gps.sql").read_text(),
    ))


def original_guards():
    fixture = (HERE / "unified-contact-fixture.sql").read_text()
    return between(fixture, "DO $quota_rollback$", "\nBEGIN;")


def restored():
    return original_guards() + """
    SELECT private.assert_ok(
       (SELECT count(*)=3 AND bool_and(c.relacl IS NOT DISTINCT FROM prev.relacl)
        FROM old_permissions prev JOIN pg_class c ON c.oid=prev.oid)
       AND NOT EXISTS (SELECT 1 FROM old_columns prev LEFT JOIN pg_attribute a
        ON a.attrelid='public.direct_messages'::regclass AND a.attnum=prev.attnum
        WHERE a.attnum IS NULL OR a.attacl IS DISTINCT FROM prev.attacl)
       AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='private.new_contact_log'::regclass
        AND attname='confirmed_pair' AND NOT attisdropped)
       AND (SELECT count(*)=1 AND bool_and(user_id=private.fixture_id(8850)
        AND recipient_id=private.fixture_id(8851) AND created_at=now()-interval '48 hours')
        FROM private.new_contact_log)
       AND NOT EXISTS (SELECT 1 FROM public.direct_messages)
       AND NOT EXISTS (SELECT 1 FROM public.friendships)
       AND NOT EXISTS (SELECT 1 FROM private.friend_request_log)
       AND to_regclass('public.live_location_shares') IS NULL
       AND to_regprocedure('public.start_live_location(uuid,integer)') IS NULL
       AND to_regprocedure('public.read_live_location_v2(uuid)') IS NULL
       AND to_regprocedure('private.revoke_gps_on_block()') IS NULL,
       'combined rollback restores original functions, ACLs, schema and quota history');
    """


def check_privileges(installed):
    # Reuse the release audit. Before #55 only the missing contact helpers
    # should fail. Include the synthetic Auth and profile tables in all checks.
    audit = (HERE / "unified-contact-privileges.sql").read_text().strip().removesuffix(";")
    expected = "true" if installed else "check_name <> 'quota_helpers_private'"
    return f"""SELECT private.assert_ok(count(*)=16 AND count(DISTINCT check_name)=16
        AND count(*) FILTER (WHERE check_name='quota_helpers_private')=1
        AND bool_and(passed=({expected})), 'contact upgrade privilege baseline, installed={installed}')
        FROM ({audit}) AS evidence;"""


def contact_upgrade():
    # Exercise the other install order. Start with current message permissions
    # and GPS in place. Only #55 and activity after its savepoint may roll back.
    scenario = (HERE / "unified-contact-upgrade.sql").read_text()
    before, during = scenario.split("-- Install the contact candidate here.")
    verify = check_privileges(False)
    return "\n".join((
        permissions(), location_setup(), verify, before,
        "SAVEPOINT contacts_only;",
        (DRAFTS / "unified_contact_on_accept.sql").read_text(),
        check_privileges(True), during,
        "ROLLBACK TO SAVEPOINT contacts_only;",
        original_guards(), verify,
        """SELECT private.assert_ok(
          NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='private.new_contact_log'::regclass
                      AND attname='confirmed_pair' AND NOT attisdropped)
          AND (SELECT count(*)=2 AND bool_and(status='pending') FROM public.friendships)
          AND (SELECT count(*)=2 FROM private.friend_request_log)
          AND (SELECT count(*)=5 FROM public.direct_messages)
          AND (SELECT count(*)=5 AND bool_and(created_at=now()) FROM private.new_contact_log
               WHERE user_id=private.fixture_id(1))
          AND NOT EXISTS (SELECT FROM public.user_blocks)
          AND (SELECT count(*)=1 AND bool_and(to_jsonb(s) IS NOT DISTINCT FROM to_jsonb(b))
               FROM public.live_location_shares s FULL JOIN prior_grant b USING (id)),
          'rolling back contacts alone retains the original quota, requests and GPS grant');"""
    ))


def rehearsal():
    parts = [setup(), changes(), restored(), contact_upgrade()]
    if any(BOUNDARY.search(s) or re.search(r"(?m)^\s*\\", s) for s in parts):
        raise ValueError("Unexpected transaction control or psql command in fixture")
    return "\n".join(("BEGIN ISOLATION LEVEL READ COMMITTED;", parts[0], "SAVEPOINT original_state;", parts[1],
                       "ROLLBACK TO SAVEPOINT original_state;", parts[2], parts[3], "ROLLBACK;",
                       """DO $$ BEGIN
                        IF to_regnamespace('private') IS NOT NULL OR to_regnamespace('auth') IS NOT NULL
                         OR to_regclass('public.direct_messages') IS NOT NULL
                         OR EXISTS (SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated'))
                        THEN RAISE EXCEPTION 'Disposable fixture did not roll back'; END IF;
                       END $$;"""))


if __name__ == "__main__":
    if (os.getenv("GITHUB_ACTIONS"), os.getenv("PGHOST"), os.getenv("PGDATABASE"),
            os.getenv("PGUSER")) != ("true", "127.0.0.1", "zazimo_unified_contact_test", "postgres"):
        raise SystemExit("Only run against the disposable CI database")
    subprocess.run(["psql", "-X", "-v", "ON_ERROR_STOP=1"], input=rehearsal(),
                   check=True, text=True, timeout=60)
    print("PASS: both GPS/contact install orders, existing contacts, isolated quota rollback and full cleanup")
