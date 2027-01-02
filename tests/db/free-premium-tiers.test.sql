-- Isolated synthetic Free/Premium acceptance. Not a migration.
-- Exact six production function definitions captured from read-only catalog 2027-01-02.
-- Table/ACL/policy subset mirrors the relevant owner, membership and preference paths.
-- No hosted identities, production data or network access.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF current_database() <> 'zazimo_quota_test' OR to_regnamespace('private') IS NOT NULL OR to_regnamespace('auth') IS NOT NULL
 THEN RAISE EXCEPTION 'Refusing to run outside fresh tier fixture'; END IF;
END $$;
BEGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE anon NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
CREATE FUNCTION private.tier_id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION private.assert_tier(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'Tier assertion failed: %',label; END IF;
 RAISE NOTICE 'PASS: %',label;
END $$;
CREATE TABLE public.community_groups(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, name text NOT NULL,
 description text NOT NULL DEFAULT '', city text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(),
 latitude double precision, longitude double precision
);
CREATE TABLE public.community_members(
 group_id uuid NOT NULL REFERENCES public.community_groups(id),user_id uuid NOT NULL,PRIMARY KEY(group_id,user_id)
);
CREATE TABLE public.premium_entitlements(user_id uuid PRIMARY KEY,valid_until timestamptz NOT NULL);
CREATE TABLE public.premium_badge_preferences(user_id uuid PRIMARY KEY,show_badge boolean NOT NULL DEFAULT true);
CREATE TABLE public.user_blocks(blocker_id uuid NOT NULL,blocked_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(blocker_id,blocked_id));
CREATE TABLE private.member_locations(user_id uuid PRIMARY KEY,lat double precision NOT NULL,lon double precision NOT NULL,updated_at timestamptz NOT NULL);
ALTER TABLE public.community_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.premium_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.premium_badge_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.member_locations ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION private.active_premium_members()
 RETURNS TABLE(member_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select e.user_id from public.premium_entitlements e left join public.premium_badge_preferences b on b.user_id=e.user_id where e.valid_until>now() and auth.uid() is not null and coalesce(b.show_badge,true) $function$;

CREATE OR REPLACE FUNCTION private.enforce_group_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.owner_id::text,0)); if not exists(select 1 from public.premium_entitlements p where p.user_id=new.owner_id and p.valid_until>now()) and (select count(*) from public.community_groups g where g.owner_id=new.owner_id)>=2 then raise exception 'Free: maximal 2 eigene Gruppen. Premium erforderlich.'; end if; return new; end $function$;

CREATE OR REPLACE FUNCTION private.nearby_members(radius_km integer)
 RETURNS TABLE(member_id uuid, distance_band text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select x.user_id,case when x.km<5 then '0–5 km' when x.km<=10 then '5–10 km' when x.km<=25 then '10–25 km' when x.km<=50 then '25–50 km' when x.km<=100 then '50–100 km' else '100–250 km' end from (select b.user_id,6371*acos(least(1.0,greatest(-1.0,sin(radians(a.lat))*sin(radians(b.lat))+cos(radians(a.lat))*cos(radians(b.lat))*cos(radians(b.lon-a.lon))))) km from private.member_locations a cross join private.member_locations b where a.user_id=auth.uid() and b.user_id<>a.user_id and b.lat between a.lat-(case when radius_km in (10,25,50,100,250) then radius_km else 25 end)/110.0 and a.lat+(case when radius_km in (10,25,50,100,250) then radius_km else 25 end)/110.0 and b.updated_at>now()-interval '30 days' and a.updated_at>now()-interval '30 days' and not exists(select 1 from public.user_blocks u where (u.blocker_id=a.user_id and u.blocked_id=b.user_id) or (u.blocker_id=b.user_id and u.blocked_id=a.user_id))) x where x.km<=case when radius_km in (10,25,50,100,250) then radius_km else 25 end and (x.km>10 or exists(select 1 from public.premium_entitlements e where e.user_id=auth.uid() and e.valid_until>now())) order by x.km limit 100 $function$;

CREATE OR REPLACE FUNCTION private.visit_pair_allowed(a uuid, b uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select (select auth.uid()) in (a,b) and not exists(select 1 from public.user_blocks where (blocker_id=a and blocked_id=b) or (blocker_id=b and blocked_id=a)) $function$;

CREATE OR REPLACE FUNCTION public.active_premium_members()
 RETURNS TABLE(member_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select * from private.active_premium_members() $function$;

CREATE OR REPLACE FUNCTION public.nearby_members(radius_km integer DEFAULT 10)
 RETURNS TABLE(member_id uuid, distance_band text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select * from private.nearby_members(radius_km) $function$;

CREATE TRIGGER enforce_group_limit BEFORE INSERT ON public.community_groups FOR EACH ROW EXECUTE FUNCTION private.enforce_group_limit();
REVOKE ALL ON FUNCTION private.enforce_group_limit(),private.nearby_members(integer),public.nearby_members(integer),private.active_premium_members(),public.active_premium_members(),private.visit_pair_allowed(uuid,uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA public,private,auth TO authenticated;
GRANT EXECUTE ON FUNCTION private.nearby_members(integer),public.nearby_members(integer),private.active_premium_members(),public.active_premium_members(),private.visit_pair_allowed(uuid,uuid) TO authenticated;
GRANT SELECT ON public.community_groups,public.community_members,public.premium_entitlements,public.premium_badge_preferences TO authenticated;
GRANT INSERT(owner_id,name,description,city),UPDATE(city,description,name) ON public.community_groups TO authenticated;
GRANT INSERT(group_id,user_id),DELETE ON public.community_members TO authenticated;
GRANT INSERT(user_id,show_badge),UPDATE(show_badge) ON public.premium_badge_preferences TO authenticated;
CREATE POLICY groups_read ON public.community_groups FOR SELECT TO authenticated USING(true);
CREATE POLICY groups_create ON public.community_groups FOR INSERT TO authenticated WITH CHECK(owner_id=(SELECT auth.uid()));
CREATE POLICY group_owner_update_settings ON public.community_groups FOR UPDATE TO authenticated USING(owner_id=(SELECT auth.uid())) WITH CHECK(owner_id=(SELECT auth.uid()));
CREATE POLICY members_read ON public.community_members FOR SELECT TO authenticated USING(user_id=(SELECT auth.uid()));
CREATE POLICY group_owner_read_members ON public.community_members FOR SELECT TO authenticated USING(EXISTS(SELECT 1 FROM public.community_groups g WHERE g.id=group_id AND g.owner_id=(SELECT auth.uid())));
CREATE POLICY members_join ON public.community_members FOR INSERT TO authenticated WITH CHECK(user_id=(SELECT auth.uid()));
CREATE POLICY prevent_blocked_group_join ON public.community_members AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK(EXISTS(SELECT 1 FROM public.community_groups g WHERE g.id=group_id AND private.visit_pair_allowed((SELECT auth.uid()),g.owner_id)));
CREATE POLICY members_leave ON public.community_members FOR DELETE TO authenticated USING(user_id=(SELECT auth.uid()));
CREATE POLICY badge_own ON public.premium_badge_preferences FOR ALL TO authenticated USING(user_id=(SELECT auth.uid())) WITH CHECK(user_id=(SELECT auth.uid()));
CREATE POLICY entitlement_own ON public.premium_entitlements FOR SELECT TO authenticated USING(user_id=(SELECT auth.uid()));

-- Synthetic equatorial points bracket the 10 km decision by one metre.
-- Do not assert exact decimal equality of a spherical floating-point distance.
INSERT INTO private.member_locations VALUES
 (private.tier_id(1),0,0,now()),
 (private.tier_id(10),0,degrees(9.999/6371.0),now()),
 (private.tier_id(11),0,degrees(10.001/6371.0),now()),
 (private.tier_id(12),0,degrees(20.0/6371.0),now());
SELECT private.assert_tier(NOT has_function_privilege('anon','public.nearby_members(integer)','EXECUTE') AND NOT has_function_privilege('anon','public.active_premium_members()','EXECUTE'),'anonymous RPCs unavailable');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',private.tier_id(1)::text,true);
SELECT private.assert_tier((SELECT count(*)=0 FROM public.nearby_members(10)),'Free cannot see members within 10 km');
SELECT private.assert_tier((SELECT array_agg(member_id ORDER BY member_id)=ARRAY[private.tier_id(11),private.tier_id(12)] FROM public.nearby_members(25)),'Free sees only beyond 10 km in selected radius');
INSERT INTO public.community_groups(owner_id,name) VALUES(auth.uid(),'Free own one'),(auth.uid(),'Free own two');
DO $$ BEGIN
 BEGIN
  INSERT INTO public.community_groups(owner_id,name) VALUES(auth.uid(),'Free forbidden third');
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Unexpected third own group';
 EXCEPTION WHEN raise_exception THEN
  PERFORM private.assert_tier(SQLERRM LIKE 'Free: maximal 2 eigene Gruppen.%','Free third owned group rejected');
 END;
END $$;
SELECT set_config('request.jwt.claim.sub',private.tier_id(2)::text,true);
INSERT INTO public.community_groups(owner_id,name) VALUES(auth.uid(),'Other group one'),(auth.uid(),'Other group two');
SELECT set_config('request.jwt.claim.sub',private.tier_id(3)::text,true);
INSERT INTO public.community_groups(owner_id,name) VALUES(auth.uid(),'Other group three');
SELECT set_config('request.jwt.claim.sub',private.tier_id(1)::text,true);
INSERT INTO public.community_members(group_id,user_id) SELECT id,auth.uid() FROM public.community_groups WHERE name LIKE 'Other group %';
SELECT private.assert_tier((SELECT count(*)=3 FROM public.community_members WHERE user_id=auth.uid()),'Free may join more than two other-owned groups');
SELECT private.assert_tier((SELECT count(*)=2 FROM public.community_groups WHERE owner_id=auth.uid()),'foreign memberships are not owned groups');
RESET ROLE;
INSERT INTO public.premium_entitlements VALUES(private.tier_id(1),now()+interval '1 day'),(private.tier_id(2),now()+interval '1 day');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',private.tier_id(1)::text,true);
SELECT private.assert_tier((SELECT array_agg(member_id ORDER BY member_id)=ARRAY[private.tier_id(10)] FROM public.nearby_members(10)),'Premium sees inside 10 km, not outside selected radius');
SELECT private.assert_tier((SELECT count(*)=3 FROM public.nearby_members(25)),'Premium sees both sides of boundary within selected radius');
SELECT private.assert_tier(EXISTS(SELECT 1 FROM public.active_premium_members() WHERE member_id=auth.uid()),'active Premium badge defaults visible');
INSERT INTO public.premium_badge_preferences(user_id,show_badge) VALUES(auth.uid(),false) ON CONFLICT(user_id) DO UPDATE SET show_badge=excluded.show_badge;
SELECT private.assert_tier(NOT EXISTS(SELECT 1 FROM public.active_premium_members() WHERE member_id=auth.uid()),'hidden badge absent from public badge projection');
SELECT private.assert_tier(EXISTS(SELECT 1 FROM public.premium_entitlements WHERE user_id=auth.uid() AND valid_until>now()),'hidden badge does not change entitlement');
SELECT private.assert_tier(EXISTS(SELECT 1 FROM public.nearby_members(10) WHERE member_id=private.tier_id(10)),'hidden badge does not disable nearby Premium access');
INSERT INTO public.community_groups(owner_id,name) VALUES(auth.uid(),'Premium own three');
SELECT private.assert_tier((SELECT count(*)=3 FROM public.community_groups WHERE owner_id=auth.uid()),'hidden badge does not disable Premium group creation');
SELECT set_config('request.jwt.claim.sub',private.tier_id(2)::text,true);
SELECT private.assert_tier((SELECT count(*)=0 FROM public.premium_badge_preferences),'account switch does not expose prior preference');
SELECT private.assert_tier(EXISTS(SELECT 1 FROM public.active_premium_members() WHERE member_id=auth.uid()),'other Premium account retains visible default');
INSERT INTO public.premium_badge_preferences(user_id,show_badge) VALUES(auth.uid(),true);
SELECT set_config('request.jwt.claim.sub',private.tier_id(1)::text,true);
SELECT private.assert_tier((SELECT count(*)=1 AND bool_and(NOT show_badge) FROM public.premium_badge_preferences),'returning account keeps its own hidden badge');
RESET ROLE;
UPDATE public.premium_entitlements SET valid_until=now() WHERE user_id=private.tier_id(1);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',private.tier_id(1)::text,true);
SELECT private.assert_tier((SELECT count(*)=3 FROM public.community_groups WHERE owner_id=auth.uid()),'downgrade preserves all existing owned groups');
SELECT private.assert_tier((SELECT count(*)=3 FROM public.community_members WHERE user_id=auth.uid()),'downgrade preserves memberships');
DO $$ BEGIN
 BEGIN
  INSERT INTO public.community_groups(owner_id,name) VALUES(auth.uid(),'Downgrade forbidden fourth');
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Unexpected fourth own group';
 EXCEPTION WHEN raise_exception THEN
  PERFORM private.assert_tier(SQLERRM LIKE 'Free: maximal 2 eigene Gruppen.%','downgrade rejects new group above limit');
 END;
END $$;
SELECT private.assert_tier((SELECT count(*)=0 FROM public.nearby_members(10)),'expired Premium cannot see inside 10 km');
SELECT private.assert_tier((SELECT count(*)=2 FROM public.nearby_members(25)),'expired Premium retains Free wider-radius access');
SELECT private.assert_tier((SELECT count(*)=1 AND bool_and(NOT show_badge) FROM public.premium_badge_preferences),'downgrade retains badge preference');
RESET ROLE;
ROLLBACK;
