-- Run only during installation of the disposable Supabase Auth fixture.
-- Use its existing roles and grants. No service key or Auth account is needed.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL statement_timeout = '10s';
SET LOCAL search_path = pg_catalog;
DO $empty$
BEGIN
 IF current_database()<>'postgres' OR current_user<>'postgres'
    OR to_regclass('public.profiles') IS NOT NULL OR EXISTS (SELECT FROM auth.users)
    OR EXISTS (SELECT FROM public.friendships) OR EXISTS (SELECT FROM public.direct_messages)
    OR EXISTS (SELECT FROM private.new_contact_log) OR EXISTS (SELECT FROM private.friend_request_log)
    OR EXISTS (SELECT FROM public.user_blocks) OR EXISTS (SELECT FROM private.account_suspensions)
    OR EXISTS (SELECT FROM private.push_delivery_queue) OR EXISTS (SELECT FROM public.push_subscriptions)
 THEN RAISE EXCEPTION 'Expected the fresh local contact fixture'; END IF;
END $empty$;

-- One receiver for every case, with a local queue to detect stray deliveries.
INSERT INTO public.push_subscriptions(id,user_id)
VALUES (gen_random_uuid(),'00000000-0000-4000-8000-000000000002');
INSERT INTO public.user_blocks(blocker_id,blocked_id)
VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003');
INSERT INTO private.account_suspensions(user_id,expires_at)
VALUES ('00000000-0000-4000-8000-000000000004',now()+interval '1 hour');

SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claims" = '{"role":"service_role"}';
DO $service$
DECLARE
 sender constant uuid := '00000000-0000-4000-8000-000000000001';
 receiver constant uuid := '00000000-0000-4000-8000-000000000002';
 other uuid;
BEGIN
 IF current_user<>'service_role' OR auth.uid() IS NOT NULL THEN
  RAISE EXCEPTION 'Expected service role without a member identity';
 END IF;
 INSERT INTO public.friendships(requester_id,recipient_id) VALUES(sender,receiver);
 BEGIN
  UPDATE public.friendships SET status='accepted' WHERE requester_id=sender AND recipient_id=receiver;
  RAISE EXCEPTION 'Service acceptance was not rejected by the recipient guard';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Only recipient can accept' THEN RAISE; END IF;
 END;
 BEGIN
  INSERT INTO public.friendships(requester_id,recipient_id,status)
  VALUES('00000000-0000-4000-8000-000000000005',receiver,'accepted');
  RAISE EXCEPTION 'Service created an accepted friendship';
 EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM <> 'Friendship must start pending' THEN RAISE; END IF;
 END;
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(sender,receiver,'local fixture');
  RAISE EXCEPTION 'Service sent a member message without a subject';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Invalid sender' THEN RAISE; END IF;
 END;
 FOREACH other IN ARRAY ARRAY['00000000-0000-4000-8000-000000000003',
                              '00000000-0000-4000-8000-000000000004']::uuid[] LOOP
  BEGIN
   INSERT INTO public.friendships(requester_id,recipient_id) VALUES(other,receiver);
   RAISE EXCEPTION 'Service ignored a block or suspension';
  EXCEPTION WHEN insufficient_privilege THEN
   IF SQLERRM <> 'Contact not permitted' THEN RAISE; END IF;
  END;
 END LOOP;
END $service$;
RESET ROLE;
DO $pending$
BEGIN
 IF (SELECT count(*) FROM public.friendships)<>1
    OR NOT EXISTS (SELECT FROM public.friendships WHERE status='pending')
    OR EXISTS (SELECT FROM public.direct_messages) OR EXISTS (SELECT FROM private.new_contact_log)
    OR EXISTS (SELECT FROM private.friend_request_log)
    OR (SELECT count(*) FROM private.push_delivery_queue)<>1
    OR NOT EXISTS (SELECT FROM private.push_delivery_queue WHERE category='friend_request')
 THEN RAISE EXCEPTION 'Unexpected pending request, message, charge or notification'; END IF;
END $pending$;

-- The normal incoming-request action must still work with the same pending row.
SET LOCAL ROLE authenticated;
SET LOCAL "request.jwt.claims" = '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000002"}';
UPDATE public.friendships SET status='accepted'
 WHERE requester_id='00000000-0000-4000-8000-000000000001' AND recipient_id=auth.uid() AND status='pending';
RESET ROLE;
DO $accepted$
BEGIN
 IF (SELECT count(*) FROM private.new_contact_log)<>1
    OR NOT EXISTS (SELECT FROM public.friendships f JOIN private.new_contact_log l
                    ON l.user_id=f.requester_id AND l.recipient_id=f.recipient_id
                   WHERE f.status='accepted' AND l.confirmed_pair)
    OR EXISTS (SELECT FROM private.friend_request_log)
    OR (SELECT count(*) FROM private.push_delivery_queue)<>1
 THEN RAISE EXCEPTION 'Member acceptance must charge the original requester exactly once'; END IF;
END $accepted$;
ROLLBACK;

SELECT 'trusted_writers_rolled_back'
 WHERE current_user='postgres' AND auth.uid() IS NULL
   AND NOT EXISTS (SELECT FROM public.friendships) AND NOT EXISTS (SELECT FROM public.direct_messages)
   AND NOT EXISTS (SELECT FROM private.new_contact_log) AND NOT EXISTS (SELECT FROM private.friend_request_log)
   AND NOT EXISTS (SELECT FROM public.user_blocks) AND NOT EXISTS (SELECT FROM private.account_suspensions)
   AND NOT EXISTS (SELECT FROM private.push_delivery_queue) AND NOT EXISTS (SELECT FROM public.push_subscriptions);
