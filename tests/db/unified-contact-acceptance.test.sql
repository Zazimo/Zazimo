\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE u uuid:=private.fixture_id(1); p uuid; i integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 FOR i IN 10..16 LOOP
   INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,private.fixture_id(i));
 END LOOP;
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.new_contact_log),'pending requests do not spend contact quota');
 PERFORM private.assert_ok((SELECT count(*)=7 FROM private.friend_request_log WHERE user_id=u),'pending requests still spend spam quota');
 FOR i IN 10..13 LOOP
   PERFORM set_config('request.jwt.claim.sub',private.fixture_id(i)::text,true);
   UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=private.fixture_id(i);
 END LOOP;
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(14),'first');
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(14)::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=private.fixture_id(14);
 PERFORM private.assert_ok((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=u),'four acceptances and one DM; accepting same pair is free');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.new_contact_log WHERE user_id<>u),'recipients not charged');
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(15)::text,true);
 BEGIN
  UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=private.fixture_id(15);
  RAISE EXCEPTION 'Unexpected acceptance';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
 PERFORM private.assert_ok((SELECT status='pending' FROM public.friendships WHERE requester_id=u AND recipient_id=private.fixture_id(15)),'sixth acceptance rolled back, invitation remains pending');
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(10)::text,true);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(private.fixture_id(10),u,'accepted friend');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.new_contact_log WHERE user_id=private.fixture_id(10)),'accepted recipient first DM does not charge');
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(16),'sixth');
  RAISE EXCEPTION 'Unexpected DM';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
 UPDATE private.new_contact_log SET created_at=now()-interval '24 hours' WHERE user_id=u AND recipient_id=private.fixture_id(10);
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(15)::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=private.fixture_id(15);
 PERFORM private.assert_ok((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=u AND created_at>now()-interval '24 hours'),'rolling boundary permits deferred acceptance');
 INSERT INTO public.premium_entitlements VALUES(u,now()+interval '1 hour');
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(16)::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=private.fixture_id(16);
 PERFORM private.assert_ok((SELECT count(*)=6 FROM private.new_contact_log WHERE user_id=u AND created_at>now()-interval '24 hours'),'premium requester exempt');
 UPDATE public.premium_entitlements SET valid_until=now() WHERE user_id=u;
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,private.fixture_id(17));
 DELETE FROM public.friendships WHERE requester_id=u AND recipient_id=private.fixture_id(17);
 PERFORM private.assert_ok((SELECT count(*)=7 FROM private.new_contact_log WHERE user_id=u),'cancellation does not spend or refund contact quota');
 -- independent actor: block and suspend after pending request.
 u:=private.fixture_id(2); p:=private.fixture_id(20);
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,p);
 INSERT INTO public.user_blocks VALUES(p,u);
 PERFORM set_config('request.jwt.claim.sub',p::text,true);
 BEGIN UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=p;
  RAISE EXCEPTION 'Unexpected blocked acceptance';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Contact not permitted' THEN RAISE; END IF; END;
 DELETE FROM public.user_blocks WHERE blocker_id=p AND blocked_id=u;
 INSERT INTO private.account_suspensions VALUES(u,NULL,now()+interval '1 hour');
 BEGIN UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=p;
  RAISE EXCEPTION 'Unexpected suspended acceptance';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Contact not permitted' THEN RAISE; END IF; END;
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.new_contact_log WHERE user_id=u),'blocked and suspended acceptance leave no ledger');
 -- A conflict-skipped message must not consume a contact slot, even when
 -- the attempted payload names an otherwise-new peer.
 u:=private.fixture_id(3);
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(private.fixture_id(80),u,private.fixture_id(30),'original');
 INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(private.fixture_id(80),u,private.fixture_id(31),'duplicate ID') ON CONFLICT(id) DO NOTHING;
 PERFORM private.assert_ok((SELECT count(*)=1 FROM private.new_contact_log WHERE user_id=u),'conflict-skipped DM does not spend quota');
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES
  (u,private.fixture_id(31),'first'),(u,private.fixture_id(31),'second'),
  (u,private.fixture_id(32),'third'),(u,private.fixture_id(33),'fourth');
 PERFORM private.assert_ok((SELECT count(*)=4 FROM private.new_contact_log WHERE user_id=u),'same-pair batch spends one slot; distinct pairs spend separate slots');
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES
   (u,private.fixture_id(34),'would be fifth'),(u,private.fixture_id(35),'would be sixth');
  RAISE EXCEPTION 'Unexpected batch success';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
 PERFORM private.assert_ok((SELECT count(*)=4 FROM private.new_contact_log WHERE user_id=u),'rejected batch rolls back all ledger changes');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM public.direct_messages WHERE sender_id=u AND recipient_id IN (private.fixture_id(34),private.fixture_id(35))),'rejected batch rolls back all messages');
 PERFORM private.assert_ok(NOT has_function_privilege('authenticated','private.charge_inserted_contacts()','EXECUTE') AND NOT has_function_privilege('anon','private.charge_inserted_contacts()','EXECUTE'),'transition-table guard cannot be called directly');
 PERFORM private.assert_ok(NOT has_function_privilege('authenticated','private.record_established_contact(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('anon','private.record_established_contact(uuid,uuid)','EXECUTE'),'shared ledger function not publicly callable');
 PERFORM private.assert_ok(NOT has_function_privilege('authenticated','private.guard_new_contacts()','EXECUTE') AND NOT has_function_privilege('anon','private.guard_new_contacts()','EXECUTE'),'DM guard cannot be called directly');
 PERFORM private.assert_ok(NOT has_function_privilege('authenticated','private.guard_accepted_friend_contact()','EXECUTE') AND NOT has_function_privilege('anon','private.guard_accepted_friend_contact()','EXECUTE'),'friend acceptance guard cannot be called directly');
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE n integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(99)::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=private.fixture_id(2);
 GET DIAGNOSTICS n=ROW_COUNT;
 PERFORM private.assert_ok(n=0,'unrelated authenticated user cannot accept');
 BEGIN
   INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(private.fixture_id(2),private.fixture_id(99),'spoof');
   RAISE EXCEPTION 'Unexpected sender spoof';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Invalid sender' THEN RAISE; END IF; END;
 BEGIN
   PERFORM private.record_established_contact(private.fixture_id(99),private.fixture_id(2));
   RAISE EXCEPTION 'Unexpected direct call';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
-- Exercise the client role through the real candidate triggers and fixture RLS.
-- Never use hosted users; fixture IDs and all writes roll back.
SET LOCAL ROLE authenticated;
DO $$
DECLARE u uuid:=private.fixture_id(1000); p uuid:=private.fixture_id(1001); i integer; n integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,p);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=p;
 GET DIAGNOSTICS n=ROW_COUNT;
 PERFORM private.assert_ok(n=0,'authenticated requester cannot self-accept');
 BEGIN
   INSERT INTO public.friendships(requester_id,recipient_id,status)
   VALUES(u,private.fixture_id(1002),'accepted');
   RAISE EXCEPTION 'Unexpected directly accepted insert';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',p::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=p;
 GET DIAGNOSTICS n=ROW_COUNT;
 PERFORM private.assert_ok(n=1,'authenticated recipient can accept');
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(p,u,'reply');
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(1010)::text,true);
 FOR i IN 1101..1130 LOOP
   INSERT INTO public.friendships(requester_id,recipient_id)
   VALUES(private.fixture_id(1010),private.fixture_id(i));
 END LOOP;
 DELETE FROM public.friendships WHERE requester_id=private.fixture_id(1010) AND recipient_id=private.fixture_id(1101);
 BEGIN
   INSERT INTO public.friendships(requester_id,recipient_id)
   VALUES(private.fixture_id(1010),private.fixture_id(1131));
   RAISE EXCEPTION 'Unexpected 31st request';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Friend request daily limit reached' THEN RAISE; END IF; END;
END $$;
RESET ROLE;
DO $$
BEGIN
 PERFORM private.assert_ok((SELECT count(*)=1 FROM private.new_contact_log WHERE user_id=private.fixture_id(1000) AND recipient_id=private.fixture_id(1001)),'authenticated acceptance charges the requester exactly once');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.new_contact_log WHERE user_id=private.fixture_id(1001)),'authenticated recipient reply remains exempt');
 PERFORM private.assert_ok((SELECT count(*)=30 FROM private.friend_request_log WHERE user_id=private.fixture_id(1010)),'failed 31st request leaves 30 spam entries');
 PERFORM private.assert_ok((SELECT count(*)=29 FROM public.friendships WHERE requester_id=private.fixture_id(1010)),'cancelled pending invitation stays removed');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.new_contact_log WHERE user_id=private.fixture_id(1010)),'30 pending requests and cancellation spend no established-contact quota');
END $$;

\ir unified-contact-reverse.sql
\ir unified-contact-recontact.sql

-- A suspension prevents initiating friend requests, just like sending DMs.
-- This fixture exercises the authenticated role and the server trigger,
-- even when the deployed-style friendship RLS does not check suspension.
DO $pending_suspension_setup$
BEGIN
 INSERT INTO private.account_suspensions VALUES
  (private.fixture_id(3600),NULL,clock_timestamp()+interval '1 hour'),
  (private.fixture_id(3601),NULL,clock_timestamp()-interval '1 hour'),
  (private.fixture_id(3602),clock_timestamp(),clock_timestamp()+interval '1 hour');
END $pending_suspension_setup$;
SET LOCAL ROLE authenticated;
DO $pending_suspension$
BEGIN
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(3600)::text,true);
 BEGIN
  INSERT INTO public.friendships(requester_id,recipient_id)
   VALUES(private.fixture_id(3600),private.fixture_id(3610));
  RAISE EXCEPTION 'Unexpected suspended request';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Contact not permitted' THEN RAISE; END IF;
 END;
 PERFORM private.assert_ok(NOT EXISTS(SELECT 1 FROM public.friendships
  WHERE requester_id=private.fixture_id(3600)),'active suspension prevents pending request');
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(3601)::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id)
  VALUES(private.fixture_id(3601),private.fixture_id(3610));
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(3602)::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id)
  VALUES(private.fixture_id(3602),private.fixture_id(3610));
END $pending_suspension$;
RESET ROLE;
DO $pending_suspension_ledger$
BEGIN
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.friend_request_log
  WHERE user_id=private.fixture_id(3600)),'suspended request leaves no spam charge');
 PERFORM private.assert_ok((SELECT count(*)=2 FROM private.friend_request_log
  WHERE user_id IN (private.fixture_id(3601),private.fixture_id(3602))),'expired and revoked suspensions permit ordinary pending requests');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.new_contact_log
  WHERE user_id IN (private.fixture_id(3600),private.fixture_id(3601),private.fixture_id(3602))),'pending suspension tests leave established quota intact');
END $pending_suspension_ledger$;

-- PostgreSQL UPDATE OF fires based on the SET target list, not the actual
-- final row. Exercise a synthetic future BEFORE trigger in this disposable
-- transaction. An indirect pending->accepted change must still authenticate
-- the recipient, charge the requester once and reject a sixth contact.
CREATE FUNCTION private.fixture_indirect_acceptance() RETURNS trigger
 LANGUAGE plpgsql SET search_path='' AS $indirect$
BEGIN
 IF old.status='pending' THEN new.status:='accepted'; END IF;
 RETURN new;
END $indirect$;
CREATE TRIGGER fixture_indirect_acceptance BEFORE UPDATE OF requester_id
 ON public.friendships FOR EACH ROW
 EXECUTE FUNCTION private.fixture_indirect_acceptance();
DO $indirect$
DECLARE u uuid:=private.fixture_id(3400); peer uuid; i integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 FOR i IN 3401..3406 LOOP
  INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,private.fixture_id(i));
 END LOOP;
 -- Privileged fixture writer with a requester JWT simulates a drifted
 -- server-side update path; the quota trigger must enforce actor identity.
 peer:=private.fixture_id(3401);
 BEGIN
  UPDATE public.friendships SET requester_id=requester_id WHERE requester_id=u AND recipient_id=peer;
  RAISE EXCEPTION 'Unexpected indirect self-acceptance';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Only recipient can accept' THEN RAISE; END IF; END;
 PERFORM private.assert_ok((SELECT status='pending' FROM public.friendships WHERE requester_id=u AND recipient_id=peer),'indirect requester self-acceptance denied');
 FOR i IN 3401..3405 LOOP
  peer:=private.fixture_id(i);
  PERFORM set_config('request.jwt.claim.sub',peer::text,true);
  UPDATE public.friendships SET requester_id=requester_id WHERE requester_id=u AND recipient_id=peer;
 END LOOP;
 PERFORM private.assert_ok((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=u),'five indirect acceptances charge requester');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.new_contact_log WHERE user_id BETWEEN private.fixture_id(3401) AND private.fixture_id(3406)),'indirect acceptance never charges recipients');
 peer:=private.fixture_id(3406);
 PERFORM set_config('request.jwt.claim.sub',peer::text,true);
 BEGIN
  UPDATE public.friendships SET requester_id=requester_id WHERE requester_id=u AND recipient_id=peer;
  RAISE EXCEPTION 'Unexpected indirect sixth acceptance';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
 PERFORM private.assert_ok((SELECT status='pending' FROM public.friendships WHERE requester_id=u AND recipient_id=peer),'indirect sixth acceptance rolls back status');
 PERFORM private.assert_ok((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=u),'indirect sixth acceptance leaves ledger intact');
END $indirect$;
DROP TRIGGER fixture_indirect_acceptance ON public.friendships;
DROP FUNCTION private.fixture_indirect_acceptance();

-- Defense against future column-grant or RLS drift: even if a client can
-- edit friendship identity/status, it cannot repoint a pending invitation
-- or accepted relationship without a new, authorized accounting event.
-- These permissive grants/policy are local to the rollback-only fixture.
GRANT UPDATE(id,requester_id,recipient_id) ON public.friendships TO authenticated;
CREATE POLICY fixture_friend_update_drift ON public.friendships
 FOR UPDATE TO authenticated USING(auth.uid() IN (requester_id,recipient_id))
 WITH CHECK(auth.uid() IN (requester_id,recipient_id));
SET LOCAL ROLE authenticated;
DO $identity_drift$
DECLARE u uuid:=private.fixture_id(3500); p uuid:=private.fixture_id(3501);
        q uuid:=private.fixture_id(3502); row_id uuid; n integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,p) RETURNING id INTO row_id;
 BEGIN
  UPDATE public.friendships SET recipient_id=q WHERE id=row_id;
  RAISE EXCEPTION 'Unexpected pending recipient rewrite';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Friendship identity is immutable' THEN RAISE; END IF;
 END;
 PERFORM private.assert_ok((SELECT status='pending' AND recipient_id=p FROM public.friendships WHERE id=row_id),'pending identity rewrite refused');
 PERFORM set_config('request.jwt.claim.sub',p::text,true);
 UPDATE public.friendships SET status='accepted' WHERE id=row_id;
 GET DIAGNOSTICS n=ROW_COUNT;
 PERFORM private.assert_ok(n=1,'normal recipient acceptance survives identity protection');
 BEGIN
  UPDATE public.friendships SET requester_id=q WHERE id=row_id;
  RAISE EXCEPTION 'Unexpected accepted requester rewrite';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Friendship identity is immutable' THEN RAISE; END IF;
 END;
 BEGIN
  UPDATE public.friendships SET id=private.fixture_id(3599) WHERE id=row_id;
  RAISE EXCEPTION 'Unexpected accepted row ID rewrite';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Friendship identity is immutable' THEN RAISE; END IF;
 END;
 BEGIN
  UPDATE public.friendships SET status='pending' WHERE id=row_id;
  RAISE EXCEPTION 'Unexpected accepted to pending transition';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Invalid friendship transition' THEN RAISE; END IF;
 END;
 UPDATE public.friendships SET status='accepted' WHERE id=row_id;
 GET DIAGNOSTICS n=ROW_COUNT;
 PERFORM private.assert_ok(n=1,'unchanged status remains a harmless no-op');
 PERFORM private.assert_ok((SELECT status='accepted' AND requester_id=u AND recipient_id=p FROM public.friendships WHERE id=row_id),'identity and status preserved after refused updates');
 -- Existing delete/re-request path remains valid; the pair is not charged twice.
 DELETE FROM public.friendships WHERE id=row_id;
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,p);
 PERFORM set_config('request.jwt.claim.sub',p::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=p;
 GET DIAGNOSTICS n=ROW_COUNT;
 PERFORM private.assert_ok(n=1,'ordinary delete and re-request can be accepted');
END $identity_drift$;
RESET ROLE;
DROP POLICY fixture_friend_update_drift ON public.friendships;
REVOKE UPDATE(id,requester_id,recipient_id) ON public.friendships FROM authenticated;
DO $identity_ledger$
BEGIN
 PERFORM private.assert_ok((SELECT count(*)=1 FROM private.new_contact_log WHERE user_id=private.fixture_id(3500) AND recipient_id=private.fixture_id(3501)),'identity guard and re-request leave exactly one established charge');
 PERFORM private.assert_ok((SELECT count(*)=1 FROM private.new_contact_log WHERE user_id IN (private.fixture_id(3500),private.fixture_id(3501),private.fixture_id(3502))),'refused friendship rewrites leave no phantom charges');
 PERFORM private.assert_ok((SELECT count(*)=2 FROM private.friend_request_log WHERE user_id=private.fixture_id(3500)),'two actual requests consume exactly two spam charges');
END $identity_ledger$;

-- Authorization must fail closed if a dependency returns SQL NULL.
-- Test the trigger boundary as the fixture owner, deliberately bypassing
-- RLS; otherwise RLS could mask a permissive SECURITY DEFINER guard.
-- Restore the original helper and all synthetic rows at the savepoint.
SAVEPOINT quota_null_permission;
DO $null_permission$
DECLARE u uuid:=private.fixture_id(3700); p uuid:=private.fixture_id(3701);
        args text;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,p);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body)
 VALUES(u,private.fixture_id(3702),'established before dependency drift');
 SELECT pg_catalog.pg_get_function_arguments('private.message_allowed(uuid,uuid)'::regprocedure) INTO args;
 EXECUTE format('CREATE OR REPLACE FUNCTION private.message_allowed(%s) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='''' AS %L',
   args,'SELECT NULL::boolean');
 PERFORM private.assert_ok(private.message_allowed(u,p) IS NULL,'simulated indeterminate authorization');
 BEGIN
   INSERT INTO public.direct_messages(sender_id,recipient_id,body)
   VALUES(u,private.fixture_id(3703),'new contact denied');
   RAISE EXCEPTION 'Unexpected NULL-authorized new DM';
 EXCEPTION WHEN insufficient_privilege THEN
   IF SQLERRM<>'Contact not permitted' THEN RAISE; END IF;
 END;
 BEGIN
   INSERT INTO public.direct_messages(sender_id,recipient_id,body)
   VALUES(u,private.fixture_id(3702),'existing contact denied');
   RAISE EXCEPTION 'Unexpected NULL-authorized existing DM';
 EXCEPTION WHEN insufficient_privilege THEN
   IF SQLERRM<>'Contact not permitted' THEN RAISE; END IF;
 END;
 BEGIN
   INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,private.fixture_id(3704));
   RAISE EXCEPTION 'Unexpected NULL-authorized friend request';
 EXCEPTION WHEN insufficient_privilege THEN
   IF SQLERRM<>'Contact not permitted' THEN RAISE; END IF;
 END;
 PERFORM set_config('request.jwt.claim.sub',p::text,true);
 BEGIN
   UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=p;
   RAISE EXCEPTION 'Unexpected NULL-authorized acceptance';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'Contact not permitted' THEN RAISE; END IF;
 END;
 PERFORM private.assert_ok((SELECT count(*)=1 FROM public.direct_messages WHERE sender_id=u),'NULL-denied new and established DMs roll back');
 PERFORM private.assert_ok((SELECT count(*)=1 FROM private.new_contact_log WHERE user_id=u),'NULL-denied operations do not charge contacts');
 PERFORM private.assert_ok((SELECT count(*)=1 FROM private.friend_request_log WHERE user_id=u),'NULL-denied pending request does not charge spam quota');
 PERFORM private.assert_ok((SELECT count(*)=1 FROM public.friendships WHERE requester_id=u AND recipient_id=p AND status='pending'),'NULL-denied acceptance remains pending');
 PERFORM private.assert_ok((SELECT count(*)=1 FROM public.friendships WHERE requester_id=u),'NULL-denied request leaves no friendship');
END $null_permission$;
ROLLBACK TO SAVEPOINT quota_null_permission;
RELEASE SAVEPOINT quota_null_permission;

-- Production trigger interaction snapshot (catalog inspected 2026-12-16).
-- Minimal synthetic dependency tables, all created inside this rollback-only
-- transaction. No hosted subscriptions, push calls or accounts are involved.
\ir unified-contact-chat-dependencies.sql
INSERT INTO public.push_subscriptions(id,user_id)
 SELECT private.fixture_id(i+10000),private.fixture_id(i) FROM generate_series(2001,2007) i;
INSERT INTO public.push_subscriptions(id,user_id)
 SELECT private.fixture_id(i+10000),private.fixture_id(i) FROM generate_series(2011,2016) i;
INSERT INTO public.push_subscriptions(id,user_id)
 SELECT private.fixture_id(i+10000),private.fixture_id(i) FROM generate_series(2021,2026) i;
INSERT INTO public.premium_entitlements VALUES(private.fixture_id(2020),now()+interval '1 hour');
INSERT INTO public.notification_preferences(user_id,messages) VALUES(private.fixture_id(2005),false);
SET LOCAL ROLE authenticated;
DO $quota_test$
DECLARE u uuid:=private.fixture_id(2000); i integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 FOR i IN 2001..2005 LOOP
   INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(private.fixture_id(i+20000),u,private.fixture_id(i),'first '||i);
 END LOOP;
 -- Row-level push enqueue runs before the statement-level quota check.
 BEGIN
   INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(private.fixture_id(22006),u,private.fixture_id(2006),'sixth');
   RAISE EXCEPTION 'Unexpected sixth message';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,private.fixture_id(2007));
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(2007)::text,true);
 BEGIN
   UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=private.fixture_id(2007);
   RAISE EXCEPTION 'Unexpected sixth acceptance';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
 u:=private.fixture_id(2010);
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 FOR i IN 2011..2014 LOOP
   INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(private.fixture_id(i+20000),u,private.fixture_id(i),'first '||i);
 END LOOP;
 BEGIN
   INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES
     (private.fixture_id(22015),u,private.fixture_id(2015),'would be fifth'),
     (private.fixture_id(22016),u,private.fixture_id(2016),'would be sixth');
   RAISE EXCEPTION 'Unexpected over-quota batch';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
 u:=private.fixture_id(2020);
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 FOR i IN 2021..2025 LOOP
   INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(private.fixture_id(i+20000),u,private.fixture_id(i),' repeated  text ');
 END LOOP;
 BEGIN
   INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(private.fixture_id(22026),u,private.fixture_id(2026),'Repeated text');
   RAISE EXCEPTION 'Unexpected duplicate spam';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Repeated message limit reached. Try again later.' THEN RAISE; END IF; END;
 FOR i IN 1..25 LOOP
   INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(2021),'unique '||i);
 END LOOP;
 BEGIN
   INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(2026),'31st');
   RAISE EXCEPTION 'Unexpected rate limit bypass';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Message rate limit reached. Try again shortly.' THEN RAISE; END IF; END;
END $quota_test$;
RESET ROLE;
DO $quota_test$
BEGIN
 PERFORM private.assert_ok((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=private.fixture_id(2000)),'failed sixth DM and acceptance preserve five established contacts');
 PERFORM private.assert_ok((SELECT count(*)=4 FROM private.push_delivery_queue WHERE subscription_id IN (SELECT id FROM public.push_subscriptions WHERE user_id BETWEEN private.fixture_id(2001) AND private.fixture_id(2006))),'only allowed messages enqueue push; opted-out user and rejected sixth do not');
 PERFORM private.assert_ok((SELECT count(*)=1 FROM private.push_delivery_queue WHERE subscription_id=private.fixture_id(12007) AND category='friend_request'),'pending invitation notification survives deferred acceptance');
 PERFORM private.assert_ok((SELECT status='pending' FROM public.friendships WHERE requester_id=private.fixture_id(2000) AND recipient_id=private.fixture_id(2007)),'quota-denied acceptance still pending with push enabled');
 PERFORM private.assert_ok((SELECT count(*)=4 FROM private.new_contact_log WHERE user_id=private.fixture_id(2010)),'over-quota batch preserves four ledger entries');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.push_delivery_queue WHERE source_key IN ('message:'||private.fixture_id(22015)::text,'message:'||private.fixture_id(22016)::text)),'over-quota batch rolls back both queued pushes');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM public.direct_messages WHERE id IN (private.fixture_id(22006),private.fixture_id(22015),private.fixture_id(22016),private.fixture_id(22026))),'all rejected messages absent');
 PERFORM private.assert_ok((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=private.fixture_id(2020)),'premium remains subject to independent duplicate/rate guards; no phantom sixth contact');
 PERFORM private.assert_ok((SELECT count(*)=30 FROM public.direct_messages WHERE sender_id=private.fixture_id(2020)),'premium message-rate guard remains effective');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.push_delivery_queue WHERE subscription_id=private.fixture_id(12026)),'duplicate and rate rejected attempts enqueue no push');
END $quota_test$;

-- Photo RPC integration snapshot (production catalog inspected 2026-12-16).
-- Match the SECURITY INVOKER two-insert RPC, photo FK/check and insert RLS.
-- Synthetic JPEG-shaped text exercises the DB check, not image decoding.
INSERT INTO public.push_subscriptions(id,user_id)
 SELECT private.fixture_id(13000+i),private.fixture_id(3000+i) FROM generate_series(1,6) i;
SET LOCAL ROLE authenticated;
DO $photo_test$
DECLARE u uuid:=private.fixture_id(3000); i integer; n integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 FOR i IN 1..4 LOOP
  INSERT INTO public.direct_messages(sender_id,recipient_id,body)
  VALUES(u,private.fixture_id(3000+i),'photo fixture contact '||i);
 END LOOP;
 -- Invalid second insert must roll back message, quota and queued push.
 BEGIN
  PERFORM public.send_chat_photo(private.fixture_id(3105),private.fixture_id(3005),'📷 invalid','bad');
  RAISE EXCEPTION 'Unexpected invalid photo success';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
  PERFORM public.send_chat_photo(private.fixture_id(3105),private.fixture_id(3005),'missing marker','/9j/AAAAAAAAAAAA');
  RAISE EXCEPTION 'Unexpected photo policy bypass';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 -- Same ID remains reusable; fifth contact is successfully charged only now.
 PERFORM public.send_chat_photo(private.fixture_id(3105),private.fixture_id(3005),'📷 valid','/9j/AAAAAAAAAAAA');
 BEGIN
  PERFORM public.send_chat_photo(private.fixture_id(3106),private.fixture_id(3006),'📷 sixth','/9j/AAAAAAAAAAAA');
  RAISE EXCEPTION 'Unexpected sixth photo success';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
 PERFORM public.send_chat_photo(private.fixture_id(3107),private.fixture_id(3005),'📷 repeat','/9j/AAAAAAAAAAAA');
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(3005)::text,true);
 SELECT count(*) INTO n FROM public.chat_photos WHERE message_id=private.fixture_id(3105);
 PERFORM private.assert_ok(n=1,'recipient reads valid photo');
 PERFORM set_config('request.jwt.claim.sub',private.fixture_id(3006)::text,true);
 SELECT count(*) INTO n FROM public.chat_photos WHERE message_id=private.fixture_id(3105);
 PERFORM private.assert_ok(n=0,'unrelated user cannot read photo');
END $photo_test$;
RESET ROLE;
DO $photo_test$
BEGIN
 PERFORM private.assert_ok((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=private.fixture_id(3000)),'photo RPC and text share the same five-contact quota');
 PERFORM private.assert_ok((SELECT count(*)=2 FROM public.chat_photos WHERE author=private.fixture_id(3000)),'only successful photo RPCs persist');
 PERFORM private.assert_ok((SELECT count(*)=6 FROM public.direct_messages WHERE sender_id=private.fixture_id(3000)),'invalid and sixth photo RPCs leave no messages');
 PERFORM private.assert_ok((SELECT count(*)=2 FROM private.push_delivery_queue WHERE subscription_id=private.fixture_id(13005)),'failed second inserts leave no phantom push; valid retry and repeat enqueue once each');
 PERFORM private.assert_ok((SELECT count(*)=0 FROM private.push_delivery_queue WHERE subscription_id=private.fixture_id(13006)),'sixth contact photo enqueues no push');
 PERFORM private.assert_ok(NOT has_function_privilege('anon','public.send_chat_photo(uuid,uuid,text,text)','EXECUTE'),'anonymous photo RPC denied');
END $photo_test$;

-- Only a duplicate of the same ledger pair is idempotent. An unrelated
-- uniqueness conflict must abort the complete DM/acceptance rather than
-- silently admitting an uncharged contact. The partial index is synthetic
-- schema drift, limited to a fresh fixture owner and rolled back below.
SAVEPOINT unrelated_ledger_conflict;
CREATE UNIQUE INDEX fixture_unrelated_contact_unique
 ON private.new_contact_log(user_id)
 WHERE user_id='00000000-0000-4000-8000-000000003800'::uuid;
DO $ledger_conflict$
DECLARE u uuid:=private.fixture_id(3800); p uuid:=private.fixture_id(3801);
        q uuid:=private.fixture_id(3802); r uuid:=private.fixture_id(3803);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,p,'first');
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,r);
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,q,'unrelated conflict');
  RAISE EXCEPTION 'Unexpected uncharged DM';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 PERFORM private.assert_ok(NOT EXISTS(SELECT 1 FROM public.direct_messages
  WHERE sender_id=u AND recipient_id=q),'unrelated ledger conflict rolls back DM');
 PERFORM set_config('request.jwt.claim.sub',r::text,true);
 BEGIN
  UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=r;
  RAISE EXCEPTION 'Unexpected uncharged acceptance';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 PERFORM private.assert_ok((SELECT status='pending' FROM public.friendships
  WHERE requester_id=u AND recipient_id=r),'unrelated ledger conflict preserves pending request');
 PERFORM private.assert_ok((SELECT count(*)=1 FROM private.new_contact_log
  WHERE user_id=u),'unrelated ledger conflict does not alter existing charge');
END $ledger_conflict$;
DROP INDEX private.fixture_unrelated_contact_unique;
DO $ledger_retry$
DECLARE u uuid:=private.fixture_id(3800); q uuid:=private.fixture_id(3802);
        r uuid:=private.fixture_id(3803);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,q,'valid retry');
 PERFORM set_config('request.jwt.claim.sub',r::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=u AND recipient_id=r;
 PERFORM private.assert_ok((SELECT count(*)=3 FROM private.new_contact_log
  WHERE user_id=u),'valid retry charges both previously rejected contacts');
END $ledger_retry$;
ROLLBACK TO SAVEPOINT unrelated_ledger_conflict;
RELEASE SAVEPOINT unrelated_ledger_conflict;


-- A null JWT subject from a client role is not the privileged maintenance
-- path. Temporarily weaken only the disposable RLS/ACL to isolate trigger
-- enforcement from the ordinary production policy, then restore it.
SAVEPOINT missing_friend_subject;
CREATE POLICY fixture_missing_subject ON public.friendships FOR INSERT TO anon,authenticated WITH CHECK (true);
GRANT USAGE ON SCHEMA private TO anon;
GRANT INSERT(requester_id,recipient_id,status) ON public.friendships TO anon;
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE authenticated;
DO $missing_subject$
BEGIN
 BEGIN
  INSERT INTO public.friendships(requester_id,recipient_id) VALUES(private.fixture_id(3900),private.fixture_id(3901));
  RAISE EXCEPTION 'Unexpected missing subject success';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Authentication required for friend request' THEN RAISE; END IF;
 END;
END $missing_subject$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $missing_subject$
BEGIN
 BEGIN
  INSERT INTO public.friendships(requester_id,recipient_id) VALUES(private.fixture_id(3900),private.fixture_id(3902));
  RAISE EXCEPTION 'Unexpected anonymous subject success';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Authentication required for friend request' THEN RAISE; END IF;
 END;
END $missing_subject$;
RESET ROLE;
-- A role reachable by an application identity via SET ROLE is not a
-- trusted null-JWT writer. The fixture models a two-hop delegated role
-- with no inherited privileges; the current production roles have no
-- such extra membership at the time of this change.
CREATE ROLE fixture_friend_bridge NOLOGIN;
CREATE ROLE fixture_friend_delegate NOLOGIN;
GRANT fixture_friend_bridge TO authenticated WITH INHERIT FALSE, SET TRUE;
GRANT fixture_friend_delegate TO fixture_friend_bridge WITH INHERIT FALSE, SET TRUE;
GRANT USAGE ON SCHEMA public,private,auth TO fixture_friend_delegate;
GRANT INSERT(requester_id,recipient_id,status) ON public.friendships TO fixture_friend_delegate;
CREATE POLICY fixture_delegate_subject ON public.friendships FOR INSERT TO fixture_friend_delegate WITH CHECK (true);
SET LOCAL ROLE fixture_friend_delegate;
DO $missing_subject$
BEGIN
 BEGIN
  INSERT INTO public.friendships(requester_id,recipient_id) VALUES(private.fixture_id(3900),private.fixture_id(3904));
  RAISE EXCEPTION 'Unexpected delegated missing subject success';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Authentication required for friend request' THEN RAISE; END IF;
 END;
END $missing_subject$;
RESET ROLE;
DO $missing_subject$
DECLARE u uuid:=private.fixture_id(3900);
BEGIN
 PERFORM private.assert_ok(NOT EXISTS(SELECT 1 FROM public.friendships WHERE requester_id=u),
  'null-subject client writes leave no requests');
 PERFORM private.assert_ok(NOT EXISTS(SELECT 1 FROM private.friend_request_log WHERE user_id=u),
  'null-subject client writes leave no spam charges');
 -- Preserve the existing trusted owner path; this does not authorize
 -- an application role without a JWT subject or establish a contact.
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,private.fixture_id(3903));
 PERFORM private.assert_ok((SELECT count(*)=1 FROM public.friendships WHERE requester_id=u AND status='pending'),
  'privileged null-subject pending insert remains compatible');
 PERFORM private.assert_ok(NOT EXISTS(SELECT 1 FROM private.new_contact_log WHERE user_id=u)
  AND NOT EXISTS(SELECT 1 FROM private.friend_request_log WHERE user_id=u),
  'privileged null-subject path retains existing accounting');
END $missing_subject$;
-- Model a later BEFORE trigger losing the subject after the ordinary
-- BEFORE checks have accepted a valid requester. The permissive fixture
-- policy ensures the AFTER recheck, not RLS, rejects the actual insert.
CREATE FUNCTION private.fixture_clear_friend_subject() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $clear_subject$
BEGIN
 IF new.requester_id='00000000-0000-4000-8000-000000003910'::uuid THEN
  PERFORM pg_catalog.set_config('request.jwt.claim.sub','',true);
  PERFORM pg_catalog.set_config('request.jwt.claims','{}',true);
  RAISE NOTICE 'Fixture: valid subject cleared by later BEFORE trigger';
 END IF;
 RETURN new;
END $clear_subject$;
CREATE TRIGGER zz_fixture_clear_friend_subject BEFORE INSERT ON public.friendships
FOR EACH ROW EXECUTE FUNCTION private.fixture_clear_friend_subject();
SET LOCAL ROLE authenticated;
DO $missing_subject$
DECLARE u uuid:=private.fixture_id(3910); p uuid:=private.fixture_id(3911);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 PERFORM private.assert_ok(auth.uid()=u,'valid client subject before late trigger');
 BEGIN
  INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,p);
  RAISE EXCEPTION 'Unexpected late missing subject success';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Authentication required for friend request' THEN RAISE; END IF;
 END;
END $missing_subject$;
RESET ROLE;
SET LOCAL ROLE fixture_friend_delegate;
DO $missing_subject$
DECLARE u uuid:=private.fixture_id(3910); p uuid:=private.fixture_id(3911);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 PERFORM private.assert_ok(auth.uid()=u,'valid delegated subject before late trigger');
 BEGIN
  INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,p);
  RAISE EXCEPTION 'Unexpected delegated late missing subject success';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM<>'Authentication required for friend request' THEN RAISE; END IF;
 END;
END $missing_subject$;
RESET ROLE;
DO $missing_subject$
DECLARE u uuid:=private.fixture_id(3910);
BEGIN
 PERFORM private.assert_ok(NOT EXISTS(SELECT 1 FROM public.friendships WHERE requester_id=u)
  AND NOT EXISTS(SELECT 1 FROM private.friend_request_log WHERE user_id=u),
  'late missing subject rolls back actual pending request and spam ledger');
END $missing_subject$;
DROP TRIGGER zz_fixture_clear_friend_subject ON public.friendships;
DROP FUNCTION private.fixture_clear_friend_subject();
SET LOCAL ROLE authenticated;
DO $missing_subject$
DECLARE u uuid:=private.fixture_id(3910); p uuid:=private.fixture_id(3911);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,p);
END $missing_subject$;
RESET ROLE;
DO $missing_subject$
DECLARE u uuid:=private.fixture_id(3910);
BEGIN
 PERFORM private.assert_ok((SELECT count(*)=1 FROM public.friendships WHERE requester_id=u AND status='pending')
  AND (SELECT count(*)=1 FROM private.friend_request_log WHERE user_id=u)
  AND NOT EXISTS(SELECT 1 FROM private.new_contact_log WHERE user_id=u),
  'explicit valid retry charges spam only once after late missing subject rejection');
END $missing_subject$;
-- A delegated writer with a valid subject remains governed by the same
-- pending-only spam charge, not a blanket denial of delegated roles.
SET LOCAL ROLE fixture_friend_delegate;
DO $missing_subject$
DECLARE u uuid:=private.fixture_id(3912); p uuid:=private.fixture_id(3913);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(u,p);
END $missing_subject$;
RESET ROLE;
DO $missing_subject$
DECLARE u uuid:=private.fixture_id(3912);
BEGIN
 PERFORM private.assert_ok((SELECT count(*)=1 FROM public.friendships WHERE requester_id=u AND status='pending')
  AND (SELECT count(*)=1 FROM private.friend_request_log WHERE user_id=u)
  AND NOT EXISTS(SELECT 1 FROM private.new_contact_log WHERE user_id=u),
  'valid delegated pending request charged spam only');
END $missing_subject$;
ROLLBACK TO SAVEPOINT missing_friend_subject;
RELEASE SAVEPOINT missing_friend_subject;


-- A block belongs to its creator, not the blocked peer. Exercise the
-- production-shaped RLS with ordinary authenticated DML, not an admin.
SET LOCAL ROLE authenticated;
DO $block_authority$
DECLARE blocker uuid:=private.fixture_id(9300); peer uuid:=private.fixture_id(9301); affected integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',blocker::text,true);
 INSERT INTO public.user_blocks(blocker_id,blocked_id) VALUES(blocker,peer);
 PERFORM private.assert_ok(EXISTS(SELECT 1 FROM public.user_blocks WHERE blocker_id=blocker AND blocked_id=peer),'owner sees own block');
 PERFORM set_config('request.jwt.claim.sub',peer::text,true);
 DELETE FROM public.user_blocks WHERE blocker_id=blocker AND blocked_id=peer;
 GET DIAGNOSTICS affected=ROW_COUNT;
 PERFORM private.assert_ok(affected=0,'blocked peer cannot delete another user block');
 BEGIN
   INSERT INTO public.user_blocks(blocker_id,blocked_id) VALUES(blocker,private.fixture_id(9302));
   RAISE EXCEPTION 'Unexpected spoofed block';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(peer,blocker,'blocked');
   RAISE EXCEPTION 'Unexpected blocked DM';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
   INSERT INTO public.friendships(requester_id,recipient_id) VALUES(peer,blocker);
   RAISE EXCEPTION 'Unexpected blocked request';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',blocker::text,true);
 DELETE FROM public.user_blocks WHERE blocker_id=blocker AND blocked_id=peer;
 GET DIAGNOSTICS affected=ROW_COUNT;
 PERFORM private.assert_ok(affected=1,'owner may remove own block');
 PERFORM set_config('request.jwt.claim.sub',peer::text,true);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(peer,blocker,'allowed after unblock');
END $block_authority$;
RESET ROLE;
DO $block_authority_accounting$
BEGIN
 PERFORM private.assert_ok((SELECT count(*)=1 FROM private.new_contact_log WHERE user_id=private.fixture_id(9301) AND recipient_id=private.fixture_id(9300)),'blocked attempts spend nothing; first allowed DM spends once');
 PERFORM private.assert_ok(NOT EXISTS(SELECT 1 FROM private.friend_request_log WHERE user_id=private.fixture_id(9301)),'blocked friend request leaves no spam charge');
END $block_authority_accounting$;

ROLLBACK;
