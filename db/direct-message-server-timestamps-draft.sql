-- DRAFT: reviewed against live ACL and the current text/photo insert paths.
-- Apply only after isolated PostgREST acceptance, never as part of GPS release.
-- Prevent client-supplied timestamps from undermining rate/spam checks and read receipts.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
REVOKE INSERT ON TABLE public.direct_messages FROM authenticated;
REVOKE INSERT (created_at, read_at) ON TABLE public.direct_messages FROM authenticated;
GRANT INSERT (id,sender_id,recipient_id,body) ON TABLE public.direct_messages TO authenticated;
DO $$
BEGIN
 IF has_table_privilege('authenticated','public.direct_messages','INSERT')
 OR has_column_privilege('authenticated','public.direct_messages','created_at','INSERT')
 OR has_column_privilege('authenticated','public.direct_messages','read_at','INSERT')
 OR NOT has_column_privilege('authenticated','public.direct_messages','id','INSERT')
 OR NOT has_column_privilege('authenticated','public.direct_messages','sender_id','INSERT')
 OR NOT has_column_privilege('authenticated','public.direct_messages','recipient_id','INSERT')
 OR NOT has_column_privilege('authenticated','public.direct_messages','body','INSERT')
 THEN RAISE EXCEPTION 'Unexpected effective direct message insert privileges'; END IF;
 IF NOT has_column_privilege('authenticated','public.direct_messages','read_at','UPDATE')
 OR has_table_privilege('authenticated','public.direct_messages','UPDATE')
 THEN RAISE EXCEPTION 'Unexpected effective direct message update privileges'; END IF;
END $$;
COMMIT;
