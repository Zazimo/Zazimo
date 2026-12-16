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
 SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
CREATE FUNCTION private.fixture_id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE TABLE public.direct_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sender_id uuid NOT NULL,recipient_id uuid NOT NULL,body text NOT NULL);
CREATE TABLE public.friendships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),requester_id uuid NOT NULL,recipient_id uuid NOT NULL,status text NOT NULL DEFAULT 'pending',CHECK(requester_id<>recipient_id),CHECK(status IN ('pending','accepted')));
CREATE TABLE public.premium_entitlements(user_id uuid PRIMARY KEY,valid_until timestamptz NOT NULL);
CREATE TABLE private.new_contact_log(user_id uuid NOT NULL,recipient_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,recipient_id));
CREATE TABLE private.friend_request_log(user_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.user_blocks(blocker_id uuid,blocked_id uuid);
CREATE TABLE private.account_suspensions(user_id uuid,revoked_at timestamptz,expires_at timestamptz);
CREATE FUNCTION private.message_allowed(a uuid,b uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT NOT EXISTS(SELECT 1 FROM public.user_blocks WHERE (blocker_id=a AND blocked_id=b) OR (blocker_id=b AND blocked_id=a))
$$;
CREATE FUNCTION private.account_is_suspended() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM private.account_suspensions WHERE user_id=auth.uid() AND revoked_at IS NULL AND expires_at>now())
$$;
CREATE FUNCTION private.guard_friend_request_rate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE uid uuid:=auth.uid(); BEGIN
 IF uid IS NULL OR new.requester_id<>uid THEN RAISE EXCEPTION 'Invalid requester'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('friend-rate:'||uid::text,0));
 IF (SELECT count(*) FROM private.friend_request_log WHERE user_id=uid AND created_at>now()-interval '24 hours')>=30 THEN RAISE EXCEPTION 'Friend request daily limit reached'; END IF;
 INSERT INTO private.friend_request_log(user_id) VALUES(uid); RETURN new;
END $$;
CREATE TRIGGER friend_request_rate BEFORE INSERT ON public.friendships FOR EACH ROW EXECUTE FUNCTION private.guard_friend_request_rate();
\ir ../../supabase/drafts/unified_contact_on_accept.sql
CREATE TRIGGER free_new_contact_guard BEFORE INSERT ON public.direct_messages FOR EACH ROW EXECUTE FUNCTION private.guard_new_contacts();
ALTER TABLE public.direct_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.friendships ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA public,private,auth TO authenticated;
GRANT INSERT ON public.direct_messages TO authenticated;
GRANT SELECT,DELETE ON public.friendships TO authenticated;
GRANT INSERT(requester_id,recipient_id,status),UPDATE(status) ON public.friendships TO authenticated;
CREATE POLICY dm_insert ON public.direct_messages FOR INSERT TO authenticated WITH CHECK(sender_id=auth.uid() AND private.message_allowed(sender_id,recipient_id) AND NOT private.account_is_suspended());
CREATE POLICY friend_send ON public.friendships FOR INSERT TO authenticated WITH CHECK(requester_id=auth.uid() AND status='pending' AND private.message_allowed(requester_id,recipient_id));
CREATE POLICY friend_read ON public.friendships FOR SELECT TO authenticated USING(auth.uid() IN (requester_id,recipient_id));
CREATE POLICY friend_accept ON public.friendships FOR UPDATE TO authenticated USING(recipient_id=auth.uid() AND status='pending') WITH CHECK(recipient_id=auth.uid() AND status='accepted');
CREATE POLICY friend_remove ON public.friendships FOR DELETE TO authenticated USING(auth.uid() IN (requester_id,recipient_id));
CREATE FUNCTION private.assert_ok(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',label; END IF; RAISE NOTICE 'PASS: %',label; END $$;
