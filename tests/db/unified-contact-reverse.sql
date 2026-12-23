-- Run inside the disposable acceptance transaction, before the chat fixtures.
-- A has five other contacts and sends a request to B. B writes first.
-- Accepting that request must not spend a sixth slot or bypass a block.
SET LOCAL ROLE authenticated;
DO $reverse_setup$
DECLARE a uuid:=private.fixture_id(8100); b uuid:=private.fixture_id(8101); i integer;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 FOR i IN 8110..8114 LOOP
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(a,private.fixture_id(i),'first '||i);
 END LOOP;
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(a,b),(a,private.fixture_id(8102));
 PERFORM set_config('request.jwt.claim.sub',b::text,true);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(b,a,'first from recipient');
 INSERT INTO public.user_blocks(blocker_id,blocked_id) VALUES(b,a);
 BEGIN
  UPDATE public.friendships SET status='accepted' WHERE requester_id=a AND recipient_id=b;
  RAISE EXCEPTION 'Unexpected acceptance after block';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Contact not permitted' THEN RAISE; END IF; END;
 DELETE FROM public.user_blocks WHERE blocker_id=b AND blocked_id=a;
END $reverse_setup$;
RESET ROLE;
-- Contact identity outlasts the rolling window.
UPDATE private.new_contact_log SET created_at=now()-interval '25 hours'
 WHERE user_id=private.fixture_id(8101) AND recipient_id=private.fixture_id(8100);
SET LOCAL ROLE authenticated;
DO $reverse_accept$
DECLARE a uuid:=private.fixture_id(8100); b uuid:=private.fixture_id(8101); c uuid:=private.fixture_id(8102);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',b::text,true);
 UPDATE public.friendships SET status='accepted' WHERE requester_id=a AND recipient_id=b;
 IF NOT FOUND THEN RAISE EXCEPTION 'Expected confirmed acceptance after prior inbound DM'; END IF;
 PERFORM set_config('request.jwt.claim.sub',c::text,true);
 BEGIN
  UPDATE public.friendships SET status='accepted' WHERE requester_id=a AND recipient_id=c;
  RAISE EXCEPTION 'Unexpected sixth new contact';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Free: daily new contact limit reached' THEN RAISE; END IF; END;
END $reverse_accept$;
RESET ROLE;
DO $reverse_result$
DECLARE a uuid:=private.fixture_id(8100); b uuid:=private.fixture_id(8101);
BEGIN
 PERFORM private.assert_ok((SELECT count(*)=5 AND bool_and(recipient_id<>b) FROM private.new_contact_log WHERE user_id=a)
  AND (SELECT count(*)=1 AND max(created_at)<now()-interval '24 hours' FROM private.new_contact_log WHERE user_id=b)
  AND (SELECT count(*)=2 FROM private.friend_request_log WHERE user_id=a)
  AND (SELECT status='accepted' FROM public.friendships WHERE requester_id=a AND recipient_id=b)
  AND (SELECT status='pending' FROM public.friendships WHERE requester_id=a AND recipient_id=private.fixture_id(8102)),
  'prior inbound conversation is free at the cap, new pair stays pending and spam charges remain');
END $reverse_result$;

-- Both AFTER triggers see the other write in a compound statement. They
-- must not both skip charging merely because the other row is visible.
SET LOCAL ROLE authenticated;
DO $combined$
DECLARE a uuid:=private.fixture_id(8120); b uuid:=private.fixture_id(8121);
BEGIN
 PERFORM set_config('request.jwt.claim.sub',a::text,true);
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(a,b);
 PERFORM set_config('request.jwt.claim.sub',b::text,true);
 WITH sent AS (
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(b,a,'same statement') RETURNING id
 )
 UPDATE public.friendships SET status='accepted' WHERE requester_id=a AND recipient_id=b AND EXISTS(SELECT 1 FROM sent);
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing compound acceptance'; END IF;
END $combined$;
RESET ROLE;
SELECT private.assert_ok((SELECT count(*)=1 FROM private.new_contact_log
 WHERE user_id IN (private.fixture_id(8120),private.fixture_id(8121))),
 'compound DM and acceptance spend exactly one slot');
