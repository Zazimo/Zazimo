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
ROLLBACK;
