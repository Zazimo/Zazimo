\set ON_ERROR_STOP on
DO $$ BEGIN
 IF current_database()<>'zazimo_unified_contact_test' OR to_regnamespace('private') IS NOT NULL
 THEN RAISE EXCEPTION 'Disposable fixture only'; END IF;
END $$;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
   nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
$$;
CREATE FUNCTION private.fixture_id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE TABLE public.direct_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sender_id uuid NOT NULL,recipient_id uuid NOT NULL,body text NOT NULL,read_at timestamptz);
CREATE TABLE public.friendships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),requester_id uuid NOT NULL,recipient_id uuid NOT NULL,status text NOT NULL DEFAULT 'pending',CHECK(requester_id<>recipient_id),CHECK(status IN ('pending','accepted')));
-- Match the production undirected friendship-pair uniqueness constraint.
CREATE UNIQUE INDEX friendships_pair ON public.friendships(least(requester_id,recipient_id),greatest(requester_id,recipient_id));
CREATE TABLE public.premium_entitlements(user_id uuid PRIMARY KEY,valid_until timestamptz NOT NULL);
CREATE TABLE private.new_contact_log(user_id uuid NOT NULL,recipient_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,recipient_id));
CREATE TABLE private.friend_request_log(user_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
-- Match the private, RLS-enabled production ledgers before migration.
ALTER TABLE private.new_contact_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.friend_request_log ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.user_blocks(blocker_id uuid NOT NULL,blocked_id uuid NOT NULL,PRIMARY KEY(blocker_id,blocked_id));
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
CREATE POLICY block_own_insert ON public.user_blocks FOR INSERT TO authenticated WITH CHECK(blocker_id=(SELECT auth.uid()));
CREATE POLICY block_own_delete ON public.user_blocks FOR DELETE TO authenticated USING(blocker_id=(SELECT auth.uid()));
CREATE POLICY block_own_read ON public.user_blocks FOR SELECT TO authenticated USING(blocker_id=(SELECT auth.uid()));
GRANT SELECT,INSERT,DELETE ON public.user_blocks TO authenticated;
CREATE TABLE private.account_suspensions(user_id uuid,revoked_at timestamptz,expires_at timestamptz);
-- Mirror production's server-owned, RLS-enabled authority relations.
ALTER TABLE public.premium_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.account_suspensions ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION private.message_allowed(a uuid,b uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$select not exists(select 1 from public.user_blocks where (blocker_id=a and blocked_id=b) or (blocker_id=b and blocked_id=a))$function$;
CREATE FUNCTION private.account_is_suspended() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$ select exists(select 1 from private.account_suspensions s where s.user_id=auth.uid() and s.revoked_at is null and s.expires_at>now()) $function$;
CREATE FUNCTION private.guard_friend_request_rate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE uid uuid:=auth.uid(); BEGIN
 IF uid IS NULL OR new.requester_id<>uid THEN RAISE EXCEPTION 'Invalid requester'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('friend-rate:'||uid::text,0));
 IF (SELECT count(*) FROM private.friend_request_log WHERE user_id=uid AND created_at>now()-interval '24 hours')>=30 THEN RAISE EXCEPTION 'Friend request daily limit reached'; END IF;
 INSERT INTO private.friend_request_log(user_id) VALUES(uid); RETURN new;
END $$;
CREATE TRIGGER friend_request_rate BEFORE INSERT ON public.friendships FOR EACH ROW EXECUTE FUNCTION private.guard_friend_request_rate();
-- Match the existing production BEFORE guard (catalog inspected 2026-12-16).
-- Verify replacing it preserves its trigger binding and can roll back all DDL.
CREATE FUNCTION private.guard_new_contacts() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $old_quota$
 DECLARE uid uuid:=auth.uid();
 BEGIN
  IF uid IS NULL THEN RETURN new; END IF;
  IF new.sender_id<>uid THEN RAISE EXCEPTION 'Invalid sender'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('new-contact:'||uid::text,0));
  IF EXISTS(SELECT 1 FROM public.direct_messages m WHERE
   (m.sender_id=uid AND m.recipient_id=new.recipient_id) OR
   (m.sender_id=new.recipient_id AND m.recipient_id=uid))
   OR EXISTS(SELECT 1 FROM private.new_contact_log l WHERE l.user_id=uid AND l.recipient_id=new.recipient_id)
   THEN RETURN new; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.premium_entitlements e WHERE e.user_id=uid AND e.valid_until>now())
   AND (SELECT count(*) FROM private.new_contact_log l WHERE l.user_id=uid AND l.created_at>now()-interval '24 hours')>=5
   THEN RAISE EXCEPTION 'Free: daily new contact limit reached'; END IF;
  INSERT INTO private.new_contact_log(user_id,recipient_id) VALUES(uid,new.recipient_id) ON CONFLICT DO NOTHING;
  RETURN new;
 END $old_quota$;
CREATE TRIGGER free_new_contact_guard BEFORE INSERT ON public.direct_messages FOR EACH ROW EXECUTE FUNCTION private.guard_new_contacts();
-- Exercise the exact independently tested #39 release dependency first.
-- Simulate legacy non-DML grants, then run its real migration (not a copy).
CREATE TABLE public.event_comments(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
GRANT TRIGGER, TRUNCATE, REFERENCES ON public.direct_messages, public.user_blocks, public.event_comments TO anon, authenticated;
DO $legacy_maintain$
BEGIN
 IF current_setting('server_version_num')::integer >= 170000 THEN
  EXECUTE 'GRANT MAINTAIN ON public.direct_messages, public.user_blocks, public.event_comments TO anon, authenticated';
 END IF;
END $legacy_maintain$;
GRANT SELECT ON public.event_comments TO authenticated;
\ir ../../supabase/drafts/revoke_client_non_dml_grants.sql
DO $acl_order$
BEGIN
 IF has_table_privilege('authenticated','public.direct_messages','TRIGGER')
 OR has_table_privilege('anon','public.direct_messages','TRUNCATE')
 OR has_any_column_privilege('authenticated','public.user_blocks','REFERENCES')
 OR NOT has_table_privilege('authenticated','public.event_comments','SELECT')
 THEN RAISE EXCEPTION 'ACL release dependency failed or changed allowed read'; END IF;
 RAISE NOTICE 'PASS: actual #39 ACL migration precedes #55 quota installation';
END $acl_order$;
-- Enable conversation RLS before candidate installation, as in production.
ALTER TABLE public.direct_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.friendships ENABLE ROW LEVEL SECURITY;
-- Install the production read/delete/receipt boundary BEFORE #55 so its
-- preflight and repeated-install checks run against the same permissions
-- as the later real HTTP tests.
GRANT SELECT,DELETE ON public.direct_messages TO authenticated;
GRANT UPDATE(read_at) ON public.direct_messages TO authenticated;
CREATE POLICY dm_read ON public.direct_messages FOR SELECT TO authenticated
 USING((sender_id=(SELECT auth.uid())) OR (recipient_id=(SELECT auth.uid())));
CREATE POLICY dm_delete ON public.direct_messages FOR DELETE TO authenticated
 USING(sender_id=(SELECT auth.uid()));
CREATE POLICY dm_receipt ON public.direct_messages FOR UPDATE TO authenticated
 USING(recipient_id=(SELECT auth.uid())) WITH CHECK(recipient_id=(SELECT auth.uid()));
CREATE POLICY dm_receipt_suspension ON public.direct_messages AS RESTRICTIVE
 FOR UPDATE TO authenticated USING(NOT (SELECT private.account_is_suspended()))
 WITH CHECK(NOT (SELECT private.account_is_suspended()));
CREATE POLICY friend_read ON public.friendships FOR SELECT TO authenticated
 USING(((SELECT auth.uid())=requester_id) OR ((SELECT auth.uid())=recipient_id));
CREATE POLICY friend_remove ON public.friendships FOR DELETE TO authenticated
 USING(((SELECT auth.uid())=requester_id) OR ((SELECT auth.uid())=recipient_id));
CREATE TEMP TABLE quota_original_friend_guard AS
 SELECT pg_get_functiondef('private.guard_friend_request_rate()'::regprocedure) AS definition,
        oid AS trigger_oid FROM pg_trigger WHERE tgrelid='public.friendships'::regclass
        AND tgname='friend_request_rate';
CREATE TEMP TABLE quota_original_guard AS
 SELECT pg_get_functiondef('private.guard_new_contacts()'::regprocedure) AS definition,
        oid AS trigger_oid FROM pg_trigger WHERE tgrelid='public.direct_messages'::regclass
        AND tgname='free_new_contact_guard';
BEGIN;
\ir ../../supabase/drafts/unified_contact_on_accept.sql
ROLLBACK;
DO $quota_rollback$
BEGIN
 IF (SELECT definition FROM quota_original_guard) IS DISTINCT FROM
    pg_get_functiondef('private.guard_new_contacts()'::regprocedure)
 OR (SELECT definition FROM quota_original_friend_guard) IS DISTINCT FROM
    pg_get_functiondef('private.guard_friend_request_rate()'::regprocedure)
 OR EXISTS(SELECT 1 FROM pg_trigger WHERE tgname IN ('unified_contact_on_accept','unified_contact_after_insert','unified_contact_pending_insert','unified_contact_pending_recheck'))
 OR to_regprocedure('private.record_established_contact(uuid,uuid)') IS NOT NULL THEN
  RAISE EXCEPTION 'Candidate DDL rollback did not restore original guard';
 END IF;
END $quota_rollback$;
BEGIN;
\ir ../../supabase/drafts/unified_contact_on_accept.sql
-- Applying the same candidate again must not duplicate triggers.
\ir ../../supabase/drafts/unified_contact_on_accept.sql
COMMIT;
DO $quota_install$
BEGIN
 IF (SELECT trigger_oid FROM quota_original_guard) IS DISTINCT FROM
    (SELECT oid FROM pg_trigger WHERE tgrelid='public.direct_messages'::regclass
     AND tgname='free_new_contact_guard')
 OR (SELECT trigger_oid FROM quota_original_friend_guard) IS DISTINCT FROM
    (SELECT oid FROM pg_trigger WHERE tgrelid='public.friendships'::regclass
     AND tgname='friend_request_rate')
 OR (SELECT definition FROM quota_original_friend_guard)=pg_get_functiondef('private.guard_friend_request_rate()'::regprocedure)
 OR (SELECT count(*) FROM pg_trigger WHERE tgname IN ('unified_contact_on_accept','unified_contact_after_insert','unified_contact_pending_insert','unified_contact_pending_recheck'))<>4
 OR (SELECT definition FROM quota_original_guard)=pg_get_functiondef('private.guard_new_contacts()'::regprocedure)
 THEN RAISE EXCEPTION 'Candidate did not retain existing guard binding or duplicated triggers';
 END IF;
 RAISE NOTICE 'PASS: original trigger retained, candidate DDL rollback and repeat install';
END $quota_install$;
DROP TABLE quota_original_guard;
DROP TABLE quota_original_friend_guard;
GRANT USAGE ON SCHEMA public,private,auth TO authenticated;
GRANT INSERT ON public.direct_messages TO authenticated;
GRANT SELECT,DELETE ON public.friendships TO authenticated;
GRANT INSERT(requester_id,recipient_id,status),UPDATE(status) ON public.friendships TO authenticated;
CREATE POLICY dm_insert ON public.direct_messages FOR INSERT TO authenticated WITH CHECK(sender_id=auth.uid() AND private.message_allowed(sender_id,recipient_id) AND NOT private.account_is_suspended());
-- Intentionally simulate policy drift: production currently has a restrictive
-- pair policy (AND), whereas this fixture makes it permissive (OR) to prove
-- the new invariant trigger independently denies forbidden writes.
CREATE POLICY friend_send ON public.friendships FOR INSERT TO authenticated WITH CHECK(requester_id=auth.uid() AND status='pending');
CREATE POLICY friend_pair_allowed ON public.friendships FOR INSERT TO authenticated WITH CHECK(auth.uid() IN (requester_id,recipient_id) AND private.message_allowed(requester_id,recipient_id));
CREATE POLICY friend_accept ON public.friendships FOR UPDATE TO authenticated USING(recipient_id=auth.uid() AND status='pending') WITH CHECK(recipient_id=auth.uid() AND status='accepted');
CREATE FUNCTION private.assert_ok(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',label; END IF; RAISE NOTICE 'PASS: %',label; END $$;
