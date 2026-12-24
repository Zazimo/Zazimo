-- Only in the disposable rehearsal, with the original contact guards active.
DO $$ BEGIN
 IF current_database()<>'zazimo_unified_contact_test' OR to_regprocedure('private.fixture_id(integer)') IS NULL
 THEN RAISE EXCEPTION 'Disposable fixture only'; END IF;
END $$;
SET LOCAL ROLE authenticated;
DO $legacy$
DECLARE sender uuid:=private.fixture_id(1); peer uuid:=private.fixture_id(2); grant_id uuid;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',sender::text,true);
 grant_id:=public.start_live_location(peer,15);
 IF public.set_live_location_precision(grant_id,true,0) IS NOT TRUE
 THEN RAISE EXCEPTION 'Missing synthetic prior consent'; END IF;
 IF public.update_live_location_v2(grant_id,12.345,67.89,3,1) IS NOT TRUE
 THEN RAISE EXCEPTION 'Could not create synthetic precise share'; END IF;
 INSERT INTO public.direct_messages(sender_id,recipient_id,body)
 VALUES(sender,peer,'🛰 Live-Standort: '||grant_id);
 FOR i IN 3..6 LOOP
  INSERT INTO public.direct_messages(sender_id,recipient_id,body)
  VALUES(sender,private.fixture_id(i),'before upgrade '||i);
 END LOOP;
 INSERT INTO public.friendships(requester_id,recipient_id)
 VALUES(sender,peer),(sender,private.fixture_id(7));
END $legacy$;
RESET ROLE;
CREATE TEMP TABLE prior_grant AS SELECT * FROM public.live_location_shares;
SELECT private.assert_ok(
 (SELECT count(*)=1 AND bool_and(latitude=12.345 AND longitude=67.89 AND stopped_at IS NULL)
  FROM prior_grant)
 AND (SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=private.fixture_id(1))
 AND (SELECT count(*)=2 FROM private.friend_request_log),
 'five charged conversations, two pending requests and one precise share before upgrade');

-- Install the contact candidate here.
SELECT private.assert_ok(
 (SELECT count(*)=5 AND bool_and(NOT confirmed_pair AND created_at=now())
  FROM private.new_contact_log WHERE user_id=private.fixture_id(1)),
 'existing charges retain their timestamps without blanket confirmation');
SET LOCAL ROLE authenticated;
DO $accept$
DECLARE sender uuid:=private.fixture_id(1); peer uuid:=private.fixture_id(2);
 outsider uuid:=private.fixture_id(7); grant_id uuid;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',sender::text,true);
 SELECT share_id INTO STRICT grant_id FROM public.my_active_live_locations() WHERE recipient_id=peer;
 PERFORM set_config('request.jwt.claim.sub',outsider::text,true);
 IF EXISTS(SELECT FROM public.read_live_location_v2(grant_id))
 THEN RAISE EXCEPTION 'Unrelated invitee gained access'; END IF;
 BEGIN
  UPDATE public.friendships SET status='accepted' WHERE requester_id=sender AND recipient_id=outsider;
  RAISE EXCEPTION 'Sixth legacy request bypassed the contact cap';
 EXCEPTION WHEN raise_exception THEN
  IF sqlerrm<>'Free: daily new contact limit reached' THEN RAISE; END IF;
 END;
 PERFORM set_config('request.jwt.claim.sub',peer::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=sender AND recipient_id=peer;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM public.read_live_location_v2(grant_id)
      WHERE precision_mode='precise' AND precision_revision=1 AND latitude=12.345 AND longitude=67.89)
 THEN RAISE EXCEPTION 'Could not accept existing contact or lost its authorized share'; END IF;
 INSERT INTO public.user_blocks(blocker_id,blocked_id) VALUES(peer,sender);
 DELETE FROM public.user_blocks WHERE blocker_id=peer AND blocked_id=sender;
 IF NOT FOUND OR EXISTS(SELECT FROM public.read_live_location(grant_id))
    OR EXISTS(SELECT FROM public.read_live_location_v2(grant_id))
 THEN RAISE EXCEPTION 'Unblocking revived the pre-upgrade grant'; END IF;
END $accept$;
RESET ROLE;
SELECT private.assert_ok(
 (SELECT count(*)=5 AND bool_and(confirmed_pair=(recipient_id=private.fixture_id(2)) AND created_at=now())
  FROM private.new_contact_log WHERE user_id=private.fixture_id(1))
 AND NOT EXISTS(SELECT FROM private.new_contact_log WHERE user_id IN (private.fixture_id(2),private.fixture_id(7)))
 AND (SELECT count(*)=2 FROM private.friend_request_log)
 AND (SELECT status='pending' FROM public.friendships WHERE recipient_id=private.fixture_id(7))
 AND (SELECT status='accepted' FROM public.friendships WHERE recipient_id=private.fixture_id(2))
 AND (SELECT count(*)=1 AND bool_and(stopped_at IS NOT NULL AND latitude IS NULL
       AND longitude IS NULL AND accuracy_m IS NULL) FROM public.live_location_shares),
 'only the prior conversation confirmed, sixth still pending, neither recipient charged and GPS cleared');
