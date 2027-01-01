\set ON_ERROR_STOP on
-- Disposable PostgreSQL only. No Supabase accounts, production URL or rows.
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE anon NOLOGIN;
CREATE TABLE public.direct_messages(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 sender_id uuid NOT NULL,
 recipient_id uuid NOT NULL,
 body text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 read_at timestamptz
);
ALTER TABLE public.direct_messages ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION public.fixture_uid() RETURNS uuid LANGUAGE sql STABLE
 AS $$ SELECT nullif(current_setting('fixture.uid',true),'')::uuid $$;
CREATE POLICY own_chat ON public.direct_messages FOR SELECT TO authenticated
 USING (public.fixture_uid() IN (sender_id,recipient_id));
CREATE POLICY send_chat ON public.direct_messages FOR INSERT TO authenticated
 WITH CHECK (sender_id=public.fixture_uid());
CREATE POLICY mark_read ON public.direct_messages FOR UPDATE TO authenticated
 USING (recipient_id=public.fixture_uid()) WITH CHECK (recipient_id=public.fixture_uid());
CREATE POLICY delete_sent ON public.direct_messages FOR DELETE TO authenticated
 USING (sender_id=public.fixture_uid());
GRANT SELECT, INSERT, DELETE ON public.direct_messages TO authenticated;
GRANT UPDATE(read_at) ON public.direct_messages TO authenticated;
-- Model the currently deployed broad auxiliary privileges in the fixture only.
GRANT TRUNCATE, REFERENCES, TRIGGER ON public.direct_messages TO anon, authenticated;
GRANT REFERENCES(id) ON public.direct_messages TO anon, authenticated;
\ir ../../db/direct-message-server-timestamps-draft.sql
\ir ../../db/direct-message-server-timestamps-draft.sql
DO $acl$
DECLARE app_role text;
BEGIN
 FOREACH app_role IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF has_table_privilege(app_role,'public.direct_messages','TRUNCATE,REFERENCES,TRIGGER')
   OR has_any_column_privilege(app_role,'public.direct_messages','REFERENCES') THEN
   RAISE EXCEPTION 'Unexpected auxiliary chat privileges for %',app_role;
  END IF;
 END LOOP;
END $acl$;
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('fixture.uid','00000000-0000-4000-8000-000000000001',true);
DO $$
DECLARE m public.direct_messages%ROWTYPE;
BEGIN
 INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES
 ('00000000-0000-4000-8000-000000000003',public.fixture_uid(),'00000000-0000-4000-8000-000000000002','fixture')
 RETURNING * INTO m;
 IF m.created_at IS DISTINCT FROM now() OR m.read_at IS NOT NULL THEN
  RAISE EXCEPTION 'Server defaults did not apply'; END IF;
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES
 (public.fixture_uid(),'00000000-0000-4000-8000-000000000002','default id') RETURNING * INTO m;
 IF m.id IS NULL THEN RAISE EXCEPTION 'Missing default ID'; END IF;
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body,created_at) VALUES
  (public.fixture_uid(),'00000000-0000-4000-8000-000000000002','past',now()-interval '1 day');
  RAISE EXCEPTION 'Backdating allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body,read_at) VALUES
  (public.fixture_uid(),'00000000-0000-4000-8000-000000000002','already read',now());
  RAISE EXCEPTION 'Sender may set recipient read state';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 UPDATE public.direct_messages SET read_at=now() WHERE id='00000000-0000-4000-8000-000000000003';
 IF FOUND THEN RAISE EXCEPTION 'Sender may update read state'; END IF;
END $$;
SELECT set_config('fixture.uid','00000000-0000-4000-8000-000000000002',true);
DO $$
BEGIN
 UPDATE public.direct_messages SET read_at=now() WHERE id='00000000-0000-4000-8000-000000000003';
 IF NOT FOUND THEN RAISE EXCEPTION 'Recipient cannot mark read'; END IF;
 DELETE FROM public.direct_messages WHERE id='00000000-0000-4000-8000-000000000003';
 IF FOUND THEN RAISE EXCEPTION 'Recipient may delete sender message'; END IF;
 BEGIN
  UPDATE public.direct_messages SET body='tampered' WHERE id='00000000-0000-4000-8000-000000000003';
  RAISE EXCEPTION 'Recipient may change body';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$
BEGIN
 BEGIN
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','anon');
  RAISE EXCEPTION 'Anonymous insert allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  DELETE FROM public.direct_messages WHERE id='00000000-0000-4000-8000-000000000003';
  RAISE EXCEPTION 'Anonymous delete allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('fixture.uid','00000000-0000-4000-8000-000000000004',true);
DO $delete_third_party$
BEGIN
 DELETE FROM public.direct_messages WHERE id='00000000-0000-4000-8000-000000000003';
 IF FOUND THEN RAISE EXCEPTION 'Third party may delete sender message'; END IF;
END $delete_third_party$;
SELECT set_config('fixture.uid','00000000-0000-4000-8000-000000000001',true);
DO $delete_sender$
BEGIN
 DELETE FROM public.direct_messages WHERE id='00000000-0000-4000-8000-000000000003';
 IF NOT FOUND THEN RAISE EXCEPTION 'Sender cannot delete own message'; END IF;
 IF EXISTS(SELECT 1 FROM public.direct_messages WHERE id='00000000-0000-4000-8000-000000000003') THEN
  RAISE EXCEPTION 'Sender deletion did not remove message';
 END IF;
 IF (SELECT count(*) FROM public.direct_messages WHERE sender_id=public.fixture_uid())<>1 THEN
  RAISE EXCEPTION 'Deleting one message removed unrelated message';
 END IF;
END $delete_sender$;
ROLLBACK;
SELECT 'Direct-message ACL regression passed' AS result;
