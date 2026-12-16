-- Disposable quota fixture dependencies only. Shared by SQL and PostgREST tests.
-- Production-like chat-rate, duplicate-message, notification and photo RPC/RLS snapshot.
DO $$ BEGIN IF current_database()<>'zazimo_unified_contact_test' THEN RAISE EXCEPTION 'Disposable fixture only'; END IF; END $$;
ALTER TABLE public.direct_messages ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
CREATE TABLE public.event_chat_messages(author_id uuid,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE private.push_delivery_config(singleton boolean,enabled boolean);
CREATE TABLE public.push_subscriptions(id uuid PRIMARY KEY,user_id uuid NOT NULL);
CREATE TABLE public.notification_preferences(user_id uuid PRIMARY KEY,messages boolean,friends boolean,event_changes boolean);
CREATE TABLE private.push_delivery_queue(subscription_id uuid,source_key text,category text,PRIMARY KEY(subscription_id,source_key));
INSERT INTO private.push_delivery_config VALUES(true,true);
CREATE FUNCTION private.guard_chat_rate() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $quota_test$
DECLARE uid uuid; n bigint;
BEGIN
 uid:=auth.uid(); IF uid IS NULL THEN RETURN new; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('chat-rate:'||uid::text,0));
 SELECT (SELECT count(*) FROM public.direct_messages WHERE sender_id=uid AND created_at>now()-interval '1 minute')+
        (SELECT count(*) FROM public.event_chat_messages WHERE author_id=uid AND created_at>now()-interval '1 minute') INTO n;
 IF n>=30 THEN RAISE EXCEPTION 'Message rate limit reached. Try again shortly.' USING errcode='P0001'; END IF;
 RETURN new;
END $quota_test$;
CREATE FUNCTION private.guard_duplicate_direct_messages() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $quota_test$
DECLARE uid uuid:=auth.uid(); n bigint;
BEGIN
 IF uid IS NULL THEN RETURN new; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('chat-rate:'||uid::text,0));
 SELECT count(DISTINCT recipient_id) INTO n FROM public.direct_messages
 WHERE sender_id=uid AND created_at>now()-interval '10 minutes'
 AND lower(regexp_replace(trim(body),'[[:space:]]+',' ','g'))=lower(regexp_replace(trim(new.body),'[[:space:]]+',' ','g'))
 AND recipient_id<>new.recipient_id;
 IF n>=5 THEN RAISE EXCEPTION 'Repeated message limit reached. Try again later.'; END IF;
 RETURN new;
END $quota_test$;
CREATE FUNCTION private.enqueue_core_push() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $quota_test$
DECLARE recipient uuid; category_name text; source text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.push_delivery_config WHERE singleton AND enabled) THEN RETURN new; END IF;
 IF tg_table_name='direct_messages' THEN
   recipient:=new.recipient_id; category_name:='message'; source:='message:'||new.id::text;
 ELSIF tg_table_name='friendships' THEN
   IF new.status<>'pending' THEN RETURN new; END IF;
   recipient:=new.recipient_id; category_name:='friend_request'; source:='friend_request:'||new.id::text;
 ELSIF tg_table_name='event_change_notifications' THEN
   recipient:=new.user_id; category_name:='event_change'; source:='event_change:'||new.id::text;
 ELSE RETURN new; END IF;
 IF recipient IS NULL THEN RETURN new; END IF;
 INSERT INTO private.push_delivery_queue(subscription_id,source_key,category)
 SELECT s.id,source,category_name FROM public.push_subscriptions s
 LEFT JOIN public.notification_preferences p ON p.user_id=s.user_id
 WHERE s.user_id=recipient AND CASE category_name
 WHEN 'message' THEN coalesce(p.messages,true)
 WHEN 'friend_request' THEN coalesce(p.friends,true)
 WHEN 'event_change' THEN coalesce(p.event_changes,true)
 ELSE false END
 ON CONFLICT(subscription_id,source_key) DO NOTHING;
 RETURN new;
END $quota_test$;
CREATE TRIGGER direct_chat_rate BEFORE INSERT ON public.direct_messages FOR EACH ROW EXECUTE FUNCTION private.guard_chat_rate();
CREATE TRIGGER direct_duplicate_spam_guard BEFORE INSERT ON public.direct_messages FOR EACH ROW EXECUTE FUNCTION private.guard_duplicate_direct_messages();
CREATE TRIGGER enqueue_message_push AFTER INSERT ON public.direct_messages FOR EACH ROW EXECUTE FUNCTION private.enqueue_core_push();
CREATE TRIGGER enqueue_friend_request_push AFTER INSERT ON public.friendships FOR EACH ROW EXECUTE FUNCTION private.enqueue_core_push();
CREATE TABLE public.chat_photos(
 message_id uuid PRIMARY KEY REFERENCES public.direct_messages(id) ON DELETE CASCADE,
 author uuid NOT NULL,viewer uuid NOT NULL,jpeg text NOT NULL,
 CHECK(length(jpeg) BETWEEN 16 AND 700000 AND left(jpeg,4)='/9j/' AND jpeg !~ '[^a-zA-Z0-9+/=]')
);
ALTER TABLE public.chat_photos ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.direct_messages TO authenticated;
CREATE POLICY dm_read ON public.direct_messages FOR SELECT TO authenticated
 USING(auth.uid() IN(sender_id,recipient_id));
GRANT INSERT,SELECT ON public.chat_photos TO authenticated;
CREATE POLICY photo_write ON public.chat_photos FOR INSERT TO authenticated
 WITH CHECK(author=auth.uid() AND EXISTS(
 SELECT 1 FROM public.direct_messages m WHERE m.id=message_id
 AND m.sender_id=author AND m.recipient_id=viewer AND left(m.body,1)='📷'));
CREATE POLICY photo_read ON public.chat_photos FOR SELECT TO authenticated
 USING(auth.uid() IN(author,viewer));
CREATE FUNCTION public.send_chat_photo(mid uuid,target uuid,caption text,picture text)
 RETURNS void LANGUAGE plpgsql SET search_path='' AS $photo_rpc$
 BEGIN
  INSERT INTO public.direct_messages(id,sender_id,recipient_id,body) VALUES(mid,auth.uid(),target,caption);
  INSERT INTO public.chat_photos(message_id,author,viewer,jpeg) VALUES(mid,auth.uid(),target,picture);
 END $photo_rpc$;
REVOKE ALL ON FUNCTION public.send_chat_photo(uuid,uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.send_chat_photo(uuid,uuid,text,text) TO authenticated;
