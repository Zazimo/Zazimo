-- Only inside the disposable unified-contact rehearsal. IDs 1–8 are distinct
-- from the historical contacts exercised earlier in the same transaction.
DO $$ BEGIN
 IF current_database()<>'zazimo_unified_contact_test' OR to_regprocedure('private.fixture_id(integer)') IS NULL
 THEN RAISE EXCEPTION 'Disposable fixture only'; END IF;
END $$;
SET LOCAL ROLE authenticated;
DO $invite$
DECLARE
 sender uuid:=private.fixture_id(1); peer uuid:=private.fixture_id(2);
 outsider uuid:=private.fixture_id(7); forward_id uuid; back_id uuid; denied_id uuid; existing_id uuid;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',sender::text,true);
 forward_id:=public.start_live_location(peer,15);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(sender,peer,'🛰 Live-Standort: '||forward_id);
 IF public.set_live_location_precision(forward_id,true,0) IS NOT TRUE
 THEN RAISE EXCEPTION 'Missing precision consent'; END IF;
 IF public.update_live_location_v2(forward_id,12.345,67.89,3,1) IS NOT TRUE
 THEN RAISE EXCEPTION 'Missing precise fix'; END IF;
 PERFORM set_config('request.jwt.claim.sub',peer::text,true);
 IF NOT EXISTS(SELECT FROM public.read_live_location_v2(forward_id) WHERE latitude=12.345 AND longitude=67.89)
 THEN RAISE EXCEPTION 'Recipient cannot read the authorized precise fix'; END IF;
 back_id:=public.start_live_location(sender,15);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(peer,sender,'🛰 Live-Standort: '||back_id);
 IF public.update_live_location_v2(back_id,12.345,67.89,3,0) IS NOT TRUE
 THEN RAISE EXCEPTION 'Missing approximate fix'; END IF;
 INSERT INTO public.user_blocks(blocker_id,blocked_id) VALUES(peer,sender);
 IF EXISTS(SELECT FROM public.read_live_location_v2(forward_id)) OR EXISTS(SELECT FROM public.read_live_location(back_id))
 THEN RAISE EXCEPTION 'Blocked grants visible'; END IF;
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(peer,sender,'blocked');
  RAISE EXCEPTION 'Unexpected blocked message';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
 DELETE FROM public.user_blocks WHERE blocker_id=peer AND blocked_id=sender;
 IF NOT FOUND OR EXISTS(SELECT FROM public.read_live_location(forward_id)) OR EXISTS(SELECT FROM public.read_live_location_v2(back_id))
 THEN RAISE EXCEPTION 'Unblocking failed or revived a grant'; END IF;
 PERFORM set_config('request.jwt.claim.sub',sender::text,true);
 IF public.update_live_location_v2(forward_id,12.345,67.89,3,1) IS DISTINCT FROM false
 THEN RAISE EXCEPTION 'Accepted delayed fix'; END IF;

 -- The original invitation plus four contacts use the five Free slots.
 FOR i IN 3..6 LOOP
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(sender,private.fixture_id(i),'fixture '||i);
 END LOOP;
 denied_id:=public.start_live_location(outsider,15);
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(sender,outsider,'🛰 Live-Standort: '||denied_id);
  RAISE EXCEPTION 'Sixth invitation accepted';
 EXCEPTION WHEN raise_exception THEN
  IF sqlerrm<>'Free: daily new contact limit reached' THEN RAISE; END IF;
 END;
 -- This is a separate client action after rejection. A rejected INSERT alone
 -- cannot roll back a grant from an earlier request.
 IF public.stop_live_location(denied_id) IS NOT TRUE THEN RAISE EXCEPTION 'Failed to retire invitation'; END IF;
 PERFORM set_config('request.jwt.claim.sub',outsider::text,true);
 IF EXISTS(SELECT FROM public.read_live_location_v2(denied_id)) OR EXISTS(SELECT FROM public.read_live_location(denied_id))
 THEN RAISE EXCEPTION 'Rejected invitation readable'; END IF;
 PERFORM set_config('request.jwt.claim.sub',sender::text,true);
 existing_id:=public.start_live_location(peer,15);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(sender,peer,'🛰 Live-Standort: '||existing_id);
 IF NOT EXISTS(SELECT FROM public.read_live_location_v2(existing_id)
               WHERE precision_mode='approximate' AND precision_revision=0 AND latitude IS NULL AND updated_at IS NULL)
 THEN RAISE EXCEPTION 'New grant to existing contact retained earlier consent'; END IF;
 IF public.stop_live_location(existing_id) IS NOT TRUE
 THEN RAISE EXCEPTION 'Failed to stop existing contact grant'; END IF;
END $invite$;
RESET ROLE;

SELECT private.assert_ok(
 (SELECT count(*)=5 AND bool_and(confirmed_pair AND recipient_id<>private.fixture_id(7))
    FROM private.new_contact_log WHERE user_id=private.fixture_id(1))
 AND NOT EXISTS(SELECT FROM private.new_contact_log WHERE user_id=private.fixture_id(2))
 AND (SELECT count(*)=7 AND bool_and(recipient_id<>private.fixture_id(7))
      FROM public.direct_messages WHERE sender_id IN (private.fixture_id(1),private.fixture_id(2)))
 AND (SELECT count(*)=4 AND bool_and(stopped_at IS NOT NULL AND latitude IS NULL AND longitude IS NULL AND accuracy_m IS NULL)
      FROM public.live_location_shares),
 'one charge per new contact, no sixth delivery, no active location or residual point');
SELECT private.assert_ok(private.purge_expired_live_locations()=4,'purge all four stopped grants');
SELECT private.assert_ok(NOT EXISTS(SELECT FROM public.live_location_shares),'no grants after purge');
