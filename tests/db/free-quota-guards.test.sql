-- Disposable fixture for the two live Free quota guards, captured 2026-12-15.
-- Synthetic UUIDs only. Not a migration. No real accounts or production records.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF current_database() <> 'zazimo_quota_test' OR to_regnamespace('private') IS NOT NULL
 THEN RAISE EXCEPTION 'Refusing to run outside fresh quota fixture'; END IF;
END $$;
BEGIN;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
CREATE TABLE public.direct_messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sender_id uuid NOT NULL,
 recipient_id uuid NOT NULL, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 read_at timestamptz
);
CREATE TABLE public.premium_entitlements (user_id uuid PRIMARY KEY, valid_until timestamptz NOT NULL);
CREATE TABLE private.new_contact_log (
 user_id uuid NOT NULL, recipient_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,recipient_id)
);
CREATE TABLE private.photo_like_log (user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.profile_photo_likes (
 user_id uuid NOT NULL, profile_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,profile_id)
);
CREATE OR REPLACE FUNCTION private.guard_new_contacts()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ declare uid uuid:=auth.uid(); begin if uid is null then return new; end if; if new.sender_id<>uid then raise exception 'Invalid sender'; end if; perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('new-contact:'||uid::text,0)); if exists(select 1 from public.direct_messages m where (m.sender_id=uid and m.recipient_id=new.recipient_id) or (m.sender_id=new.recipient_id and m.recipient_id=uid)) or exists(select 1 from private.new_contact_log l where l.user_id=uid and l.recipient_id=new.recipient_id) then return new; end if; if not exists(select 1 from public.premium_entitlements e where e.user_id=uid and e.valid_until>now()) and (select count(*) from private.new_contact_log l where l.user_id=uid and l.created_at>now()-interval '24 hours')>=5 then raise exception 'Free: daily new contact limit reached'; end if; insert into private.new_contact_log(user_id,recipient_id) values(uid,new.recipient_id) on conflict do nothing; return new; end $function$;
CREATE OR REPLACE FUNCTION private.guard_photo_like_quota()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ declare uid uuid:=auth.uid(); begin if uid is null or new.user_id<>uid then raise exception 'Invalid user'; end if; perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('photo-like:'||uid::text,0)); if not exists(select 1 from public.premium_entitlements e where e.user_id=uid and e.valid_until>now()) and (select count(*) from private.photo_like_log l where l.user_id=uid and l.created_at>now()-interval '24 hours')>=5 then raise exception 'Free: daily photo like limit reached'; end if; insert into private.photo_like_log(user_id) values(uid); return new; end $function$;
CREATE TRIGGER free_new_contact_guard BEFORE INSERT ON public.direct_messages
 FOR EACH ROW EXECUTE FUNCTION private.guard_new_contacts();
CREATE TRIGGER photo_like_quota BEFORE INSERT ON public.profile_photo_likes
 FOR EACH ROW EXECUTE FUNCTION private.guard_photo_like_quota();

-- Exercise the guard functions and transaction rollback only, not full production RLS
-- or unrelated chat/push triggers. The UID emulates auth.uid in disposable CI.
CREATE FUNCTION private.fixture_id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION private.assert_quota(ok boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',label; END IF;
 RAISE NOTICE 'PASS: %',label;
END $$;
DO $$
DECLARE u uuid:=private.fixture_id(1); v uuid:=private.fixture_id(2);
 i integer; denied boolean;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 FOR i IN 10..14 LOOP
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(i),'fixture');
  INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(u,private.fixture_id(i));
 END LOOP;
 PERFORM private.assert_quota((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=u),'five new contacts');
 PERFORM private.assert_quota((SELECT count(*)=5 FROM private.photo_like_log WHERE user_id=u),'five likes');
 denied:=false;
 BEGIN INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(15),'sixth');
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Free: daily new contact limit reached' THEN RAISE; END IF; denied:=true; END;
 PERFORM private.assert_quota(denied,'sixth contact denied');
 denied:=false;
 BEGIN INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(u,private.fixture_id(15));
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Free: daily photo like limit reached' THEN RAISE; END IF; denied:=true; END;
 PERFORM private.assert_quota(denied,'sixth like denied');
 PERFORM private.assert_quota((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=u)
  AND (SELECT count(*)=5 FROM private.photo_like_log WHERE user_id=u),'denied inserts do not consume quota');
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(10),'existing');
 PERFORM private.assert_quota((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=u),'existing contact exempt');
 DELETE FROM public.profile_photo_likes WHERE user_id=u AND profile_id=private.fixture_id(10);
 denied:=false;
 BEGIN INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(u,private.fixture_id(10));
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Free: daily photo like limit reached' THEN RAISE; END IF; denied:=true; END;
 PERFORM private.assert_quota(denied,'unlike does not refund usage');
 -- Exactly 24 hours old is excluded by the current strict > comparison.
 UPDATE private.new_contact_log SET created_at=now()-interval '24 hours' WHERE user_id=u AND recipient_id=private.fixture_id(10);
 UPDATE private.photo_like_log SET created_at=now()-interval '24 hours' WHERE ctid=(SELECT ctid FROM private.photo_like_log WHERE user_id=u LIMIT 1);
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(15),'reset');
 INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(u,private.fixture_id(15));
 PERFORM private.assert_quota((SELECT count(*)=5 FROM private.new_contact_log WHERE user_id=u AND created_at>now()-interval '24 hours')
  AND (SELECT count(*)=5 FROM private.photo_like_log WHERE user_id=u AND created_at>now()-interval '24 hours'),'rolling boundary reset');
 -- Test duplicate insert rollback below quota on independent account.
 PERFORM set_config('request.jwt.claim.sub',v::text,true);
 INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(v,private.fixture_id(10));
 BEGIN INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(v,private.fixture_id(10));
  RAISE EXCEPTION 'Unexpected duplicate accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 PERFORM private.assert_quota((SELECT count(*)=1 FROM private.photo_like_log WHERE user_id=v),'failed duplicate rolls back log');
 denied:=false;
 BEGIN INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(16),'spoof');
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Invalid sender' THEN RAISE; END IF; denied:=true; END;
 PERFORM private.assert_quota(denied,'sender mismatch denied');
 denied:=false;
 BEGIN INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(u,private.fixture_id(16));
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Invalid user' THEN RAISE; END IF; denied:=true; END;
 PERFORM private.assert_quota(denied,'liker mismatch denied');
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(v,private.fixture_id(16),'independent');
 PERFORM private.assert_quota((SELECT count(*)=1 FROM private.new_contact_log WHERE user_id=v),'separate account quota');
 PERFORM set_config('request.jwt.claim.sub',u::text,true);
 INSERT INTO public.premium_entitlements VALUES(u,now()+interval '1 hour');
 FOR i IN 20..25 LOOP
  INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(i),'premium');
  INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(u,private.fixture_id(i));
 END LOOP;
 PERFORM private.assert_quota((SELECT count(*)=11 FROM private.new_contact_log WHERE user_id=u AND created_at>now()-interval '24 hours')
 AND (SELECT count(*)=11 FROM private.photo_like_log WHERE user_id=u AND created_at>now()-interval '24 hours'),'premium exemptions');
 UPDATE public.premium_entitlements SET valid_until=now() WHERE user_id=u;
 denied:=false;
 BEGIN INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(26),'expired');
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Free: daily new contact limit reached' THEN RAISE; END IF; denied:=true; END;
 PERFORM private.assert_quota(denied,'expired entitlement no contact exemption');
 denied:=false;
 BEGIN INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(u,private.fixture_id(26));
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Free: daily photo like limit reached' THEN RAISE; END IF; denied:=true; END;
 PERFORM private.assert_quota(denied,'expired entitlement no like exemption');
 PERFORM set_config('request.jwt.claim.sub','',true);
 denied:=false;
 BEGIN INSERT INTO public.profile_photo_likes(user_id,profile_id) VALUES(u,private.fixture_id(26));
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Invalid user' THEN RAISE; END IF; denied:=true; END;
 PERFORM private.assert_quota(denied,'missing UID photo guard rejects');
 -- Document existing trusted-writer behavior, not an endorsement of anonymous API access.
 INSERT INTO public.direct_messages(sender_id,recipient_id,body) VALUES(u,private.fixture_id(26),'service path');
 PERFORM private.assert_quota(NOT EXISTS(SELECT 1 FROM private.new_contact_log WHERE user_id=u AND recipient_id=private.fixture_id(26)),
  'missing UID contact guard bypasses quota (requires separate API ACL audit)');
END $$;
ROLLBACK;
