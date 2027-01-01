-- DRAFT: reviewed against live ACL and the current text/photo insert paths.
-- Apply only after isolated PostgREST acceptance, never as part of GPS release.
-- Prevent client-supplied timestamps from undermining rate/spam checks and read receipts.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
-- Serialize schema preflight and ACL changes with table writers and table DDL.
-- Never queue this migration behind active message writes.
-- Ordinary SELECT remains compatible; later lock upgrades remain bounded.
LOCK TABLE public.direct_messages IN SHARE ROW EXCLUSIVE MODE NOWAIT;
-- Refuse schema drift: restricted clients must still get a server timestamp
-- and a genuinely unread message without providing either column. GPS invitations
-- omit the ID; ordinary chat/photo retries rely on the client-supplied ID being unique.
DO $defaults$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pg_attribute a JOIN pg_attrdef d
   ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  JOIN pg_constraint c ON c.conrelid=a.attrelid AND c.conkey=ARRAY[a.attnum]
  JOIN pg_index i ON i.indexrelid=c.conindid
  WHERE a.attrelid='public.direct_messages'::regclass
   AND a.attname='id' AND NOT a.attisdropped AND a.attnotnull
   AND a.atttypid='uuid'::regtype AND pg_get_expr(d.adbin,d.adrelid)='gen_random_uuid()'
   AND c.contype='p' AND c.convalidated AND NOT c.condeferrable
   AND i.indisvalid AND i.indisready AND i.indisunique
 ) THEN RAISE EXCEPTION 'Unexpected direct message ID contract'; END IF;
 IF NOT EXISTS (
  SELECT 1 FROM pg_attribute a JOIN pg_attrdef d
   ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  WHERE a.attrelid='public.direct_messages'::regclass
   AND a.attname='created_at' AND NOT a.attisdropped AND a.attnotnull
   AND a.atttypid='timestamptz'::regtype
   AND pg_get_expr(d.adbin,d.adrelid)='now()'
 ) OR NOT EXISTS (
  SELECT 1 FROM pg_attribute a LEFT JOIN pg_attrdef d
   ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  WHERE a.attrelid='public.direct_messages'::regclass
   AND a.attname='read_at' AND NOT a.attisdropped AND NOT a.attnotnull
   AND a.atttypid='timestamptz'::regtype AND d.oid IS NULL
 ) THEN RAISE EXCEPTION 'Unexpected direct message timestamp defaults'; END IF;
END $defaults$;
REVOKE INSERT ON TABLE public.direct_messages FROM authenticated;
REVOKE INSERT (created_at, read_at) ON TABLE public.direct_messages FROM authenticated;
GRANT INSERT (id,sender_id,recipient_id,body) ON TABLE public.direct_messages TO authenticated;
-- Default Supabase grants also expose SQL operations that bypass row policies
-- (TRUNCATE) or are unnecessary for the app (REFERENCES and TRIGGER).
-- Preserve authenticated SELECT and DELETE; require the deployed no-anonymous-read/delete contract.
-- This does not change chat rows.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.direct_messages FROM anon, authenticated;
-- Fail closed if inherited, PUBLIC or unexpected column grants survive.
-- This check covers every current column, including future schema additions.
DO $$
BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.direct_messages'::regclass)
 THEN RAISE EXCEPTION 'Direct message RLS is not enabled'; END IF;
 -- RLS and column ACLs do not establish a safe boundary if an app role
 -- belongs to the owner or a role with elevated administrative privileges.
 IF EXISTS (
  SELECT 1 FROM pg_roles a CROSS JOIN pg_roles p CROSS JOIN pg_class c
  WHERE a.rolname IN ('anon','authenticated')
   AND c.oid='public.direct_messages'::regclass
   AND (p.rolsuper OR p.rolbypassrls OR p.rolcreaterole OR p.oid=c.relowner)
   AND pg_has_role(a.oid,p.oid,'MEMBER')
 ) THEN RAISE EXCEPTION 'Unexpected privileged direct message app role'; END IF;
 -- Do not certify a migration that leaves ordinary message reads or
 -- sender deletion unavailable. Verify both privileges separately (the
 -- comma-separated has_table_privilege form accepts any listed privilege).
 IF NOT has_table_privilege('authenticated','public.direct_messages','SELECT')
 OR NOT has_table_privilege('authenticated','public.direct_messages','DELETE')
 THEN RAISE EXCEPTION 'Missing required direct message read/delete privileges'; END IF;
 IF has_table_privilege('authenticated','public.direct_messages','INSERT,UPDATE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_table_privilege('anon','public.direct_messages','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR EXISTS (
  SELECT 1 FROM pg_attribute a
  WHERE a.attrelid='public.direct_messages'::regclass AND a.attnum>0 AND NOT a.attisdropped
  AND (
   has_column_privilege('authenticated',a.attrelid,a.attnum,'INSERT') IS DISTINCT FROM
    (a.attname IN ('id','sender_id','recipient_id','body'))
   OR has_column_privilege('authenticated',a.attrelid,a.attnum,'UPDATE') IS DISTINCT FROM
    (a.attname='read_at')
   OR has_column_privilege('anon',a.attrelid,a.attnum,'SELECT')
   OR has_column_privilege('anon',a.attrelid,a.attnum,'INSERT')
   OR has_column_privilege('anon',a.attrelid,a.attnum,'UPDATE')
   OR has_column_privilege('anon',a.attrelid,a.attnum,'REFERENCES')
   OR has_column_privilege('authenticated',a.attrelid,a.attnum,'REFERENCES')
  )
 )
 THEN RAISE EXCEPTION 'Unexpected effective direct message write privileges'; END IF;
 -- A role that is not inherited can still be selected with SET ROLE. Reject
 -- alternate message-table privilege paths conservatively, since a different
 -- role may also select a different set of RLS policies.
 IF EXISTS (
  SELECT 1 FROM pg_roles a CROSS JOIN pg_roles p CROSS JOIN pg_class c
  WHERE a.rolname IN ('anon','authenticated')
   AND c.oid='public.direct_messages'::regclass
   AND p.oid<>a.oid AND pg_has_role(a.oid,p.oid,'MEMBER')
   AND (has_table_privilege(p.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(p.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
 ) THEN RAISE EXCEPTION 'Unexpected alternate direct message role privileges'; END IF;
END $$;
COMMIT;
