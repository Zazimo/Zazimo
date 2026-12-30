-- Candidate only. Do not apply to production until the member-only comment
-- API contract has been explicitly reviewed and the hosted release approved.
-- Guests cannot read online events in the current client, yet the legacy
-- event_comments SELECT grant and anon policy expose their contents.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $guard$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid='public.event_comments'::regclass
                AND relkind='r' AND relrowsecurity)
    OR NOT pg_catalog.has_table_privilege('authenticated','public.event_comments','SELECT') THEN
   RAISE EXCEPTION 'Unexpected event comment access baseline';
 END IF;
END
$guard$;
-- Remove only the direct anonymous SELECT grant. Do not broaden changes
-- to PUBLIC, inherited roles, member writes or service-role permissions.
REVOKE SELECT ON TABLE public.event_comments FROM anon;
DO $policy$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid='public.event_comments'::regclass
                AND polname='event_comments_anon_denied') THEN
   CREATE POLICY event_comments_anon_denied ON public.event_comments
     AS RESTRICTIVE FOR SELECT TO anon USING (false);
 END IF;
 IF NOT EXISTS (
   SELECT 1 FROM pg_catalog.pg_policy p
   WHERE p.polrelid='public.event_comments'::regclass AND p.polname='event_comments_anon_denied'
     AND NOT p.polpermissive AND p.polcmd='r'
     AND p.polroles=ARRAY[(SELECT oid FROM pg_catalog.pg_roles WHERE rolname='anon')]
     AND pg_catalog.pg_get_expr(p.polqual,p.polrelid)='false' AND p.polwithcheck IS NULL
 ) THEN
   RAISE EXCEPTION 'Unexpected event comment anonymous policy';
 END IF;
 IF pg_catalog.has_any_column_privilege('anon','public.event_comments','SELECT')
    OR NOT pg_catalog.has_table_privilege('authenticated','public.event_comments','SELECT') THEN
   RAISE EXCEPTION 'Event comment anonymous SELECT remains reachable or member read was lost';
 END IF;
END
$policy$;
COMMIT;
