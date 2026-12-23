-- Included in the disposable acceptance transaction, before the chat fixtures.
-- Two inbound contacts, one from each channel, leave no visible relationship.
SET LOCAL ROLE authenticated;
DO $establish$
DECLARE member_id uuid:=private.fixture_id(8600); dm_peer uuid:=private.fixture_id(8601);
 friend_peer uuid:=private.fixture_id(8602); i integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',dm_peer::text,true);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(dm_peer,member_id,'first');
 DELETE FROM public.direct_messages WHERE sender_id=dm_peer AND recipient_id=member_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing first DM to delete'; END IF;
 PERFORM set_config('request.jwt.claim.sub',friend_peer::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(friend_peer,member_id);
 PERFORM set_config('request.jwt.claim.sub',member_id::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=friend_peer AND recipient_id=member_id;
 DELETE FROM public.friendships WHERE requester_id=friend_peer AND recipient_id=member_id AND status='accepted';
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing accepted friendship to remove'; END IF;
 FOR i IN 8610..8614 LOOP
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(member_id,private.fixture_id(i),'other '||i);
 END LOOP;
END $establish$;
RESET ROLE;
SELECT private.assert_ok((SELECT count(*)=2 AND bool_and(confirmed_pair)
 FROM private.new_contact_log WHERE user_id IN (private.fixture_id(8601),private.fixture_id(8602))
 AND recipient_id=private.fixture_id(8600) AND created_at>now()-interval '24 hours'),
 'deleting the last DM and removing an accepted friendship retain both confirmed charges');
UPDATE private.new_contact_log SET created_at=now()-interval '25 hours'
 WHERE user_id=private.fixture_id(8601) AND recipient_id=private.fixture_id(8600);

-- A legacy BEFORE INSERT guard could log a skipped write. Exercise another
-- zero-row attempt as the same sender and a stale acceptance as the recipient.
INSERT INTO private.new_contact_log(user_id,recipient_id) VALUES(private.fixture_id(8603),private.fixture_id(8600));
SET LOCAL ROLE authenticated;
DO $no_write$
DECLARE legacy_peer uuid:=private.fixture_id(8603); member_id uuid:=private.fixture_id(8600);
 mid uuid:=private.fixture_id(8620);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',legacy_peer::text,true);
 INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(mid,legacy_peer,private.fixture_id(8604),'another pair');
 INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(mid,legacy_peer,member_id,'skipped')
  ON CONFLICT(id) DO NOTHING;
 IF FOUND THEN RAISE EXCEPTION 'Expected conflict skip'; END IF;
 UPDATE public.friendships SET status='accepted' WHERE requester_id=member_id AND recipient_id=legacy_peer;
 IF FOUND THEN RAISE EXCEPTION 'Unexpected acceptance without a pending row'; END IF;
END $no_write$;
RESET ROLE;
SELECT private.assert_ok((SELECT NOT confirmed_pair FROM private.new_contact_log
 WHERE user_id=private.fixture_id(8603) AND recipient_id=private.fixture_id(8600)),
 'zero-row writes do not turn an ambiguous legacy charge into a confirmed pair');

-- At the cap neither deleted channel may consume a new slot in reverse.
-- Delete the replies too, so no surviving DM can mask the acceptance check.
SET LOCAL ROLE authenticated;
DO $reconnect$
DECLARE member_id uuid:=private.fixture_id(8600); dm_peer uuid:=private.fixture_id(8601);
 legacy_peer uuid:=private.fixture_id(8603); peer uuid; i integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',dm_peer::text,true);
 INSERT INTO public.user_blocks(blocker_id,blocked_id) VALUES(dm_peer,member_id);
 PERFORM set_config('request.jwt.claim.sub',member_id::text,true);
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(member_id,dm_peer,'blocked');
  RAISE EXCEPTION 'Confirmed history bypassed block';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',dm_peer::text,true);
 DELETE FROM public.user_blocks WHERE blocker_id=dm_peer AND blocked_id=member_id;
 FOR i IN 8601..8602 LOOP
  peer:=private.fixture_id(i);
  PERFORM set_config('request.jwt.claim.sub',member_id::text,true);
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(member_id,peer,'reconnect');
  DELETE FROM public.direct_messages WHERE sender_id=member_id AND recipient_id=peer;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing reverse DM for %',i; END IF;
  INSERT INTO public.friendships(requester_id,recipient_id) VALUES(member_id,peer);
  PERFORM set_config('request.jwt.claim.sub',peer::text,true);
  UPDATE public.friendships SET status='accepted' WHERE requester_id=member_id AND recipient_id=peer;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing reverse acceptance for %',i; END IF;
 END LOOP;
 PERFORM set_config('request.jwt.claim.sub',member_id::text,true);
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(member_id,legacy_peer,'sixth');
  RAISE EXCEPTION 'Legacy charge incorrectly exempted a new DM';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(member_id,legacy_peer);
 PERFORM set_config('request.jwt.claim.sub',legacy_peer::text,true);
 BEGIN
  UPDATE public.friendships SET status='accepted' WHERE requester_id=member_id AND recipient_id=legacy_peer;
  RAISE EXCEPTION 'Legacy charge incorrectly exempted a new acceptance';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
END $reconnect$;
RESET ROLE;
DO $result$
DECLARE member_id uuid:=private.fixture_id(8600);
BEGIN
 PERFORM private.assert_ok(
  (SELECT count(*)=5 AND bool_and(confirmed_pair AND recipient_id BETWEEN private.fixture_id(8610) AND private.fixture_id(8614))
   FROM private.new_contact_log WHERE user_id=member_id)
  AND (SELECT count(*)=2 FROM public.friendships WHERE requester_id=member_id AND status='accepted')
  AND (SELECT count(*)=3 FROM private.friend_request_log WHERE user_id=member_id)
  AND (SELECT confirmed_pair AND created_at=now()-interval '25 hours' FROM private.new_contact_log
       WHERE user_id=private.fixture_id(8601) AND recipient_id=member_id),
  'reconnecting through both channels preserves original charges, timestamps and request limits');
 PERFORM private.assert_ok(
  (SELECT status='pending' FROM public.friendships WHERE requester_id=member_id AND recipient_id=private.fixture_id(8603))
  AND NOT EXISTS(SELECT 1 FROM public.direct_messages WHERE sender_id=member_id
                 AND recipient_id BETWEEN private.fixture_id(8601) AND private.fixture_id(8603)),
  'ambiguous reverse history cannot admit a sixth DM or friendship');
END $result$;

-- A genuine later send by the original owner confirms that exact legacy
-- row. Remove it from chat before retrying the pending request at the cap.
SET LOCAL ROLE authenticated;
DO $confirm$
DECLARE member_id uuid:=private.fixture_id(8600); legacy_peer uuid:=private.fixture_id(8603);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',legacy_peer::text,true);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(legacy_peer,member_id,'confirmed');
 DELETE FROM public.direct_messages WHERE sender_id=legacy_peer AND recipient_id=member_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing corroborating message'; END IF;
 UPDATE public.friendships SET status='accepted' WHERE requester_id=member_id AND recipient_id=legacy_peer;
 IF NOT FOUND THEN RAISE EXCEPTION 'Expected acceptance after corroboration'; END IF;
END $confirm$;
RESET ROLE;
SELECT private.assert_ok(
 (SELECT confirmed_pair AND created_at=now() FROM private.new_contact_log
  WHERE user_id=private.fixture_id(8603) AND recipient_id=private.fixture_id(8600))
 AND (SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=private.fixture_id(8600)),
 'a real send confirms the original legacy row without resetting its timestamp or charging the other member');
