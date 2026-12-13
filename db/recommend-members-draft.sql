-- Review and test in staging before deployment.
begin;
create or replace function public.recommend_members()
returns table(user_id uuid,display_name text,common_interests text[],distance_km integer)
language sql stable security invoker set search_path='' as $$
 with distances as materialized (
 select n.member_id,case n.distance_band when '0–5 km' then 5 when '5–10 km' then 10 when '10–25 km' then 25 when '25–50 km' then 50 when '50–100 km' then 100 when '100–250 km' then 250 end as coarse_km
 from public.nearby_members(250) n
 )
 select p.id,p.display_name,s.shared,d.coarse_km
 from public.profiles me
 join public.profiles p on p.id<>me.id
 cross join lateral (
 select array(select distinct lower(trim(i)) from unnest(me.interests) i
 where lower(trim(i)) in (select lower(trim(j)) from unnest(p.interests) j)
 and lower(trim(i)) not in ('beziehung','relationship','dating','partnerschaft','vzťah','vztah','partnersuche','romance','liebe','láska','laska','zoznamovanie','seznamování')
 and trim(i)<>'' order by 1) shared
 ) s
 left join distances d on d.member_id=p.id
 where me.id=(select auth.uid()) and private.visit_pair_allowed(me.id,p.id)
 and cardinality(s.shared)>0
 order by cardinality(s.shared) desc,d.coarse_km asc nulls last,p.id limit 20
$$;
revoke all on function public.recommend_members() from public,anon;
grant execute on function public.recommend_members() to authenticated;
commit;
-- Reuses existing tariff-aware distance bands; no raw coordinates exposed.
-- Distance is the upper bound of a band, not an exact measurement.
-- Prefer an explicit allowlist of non-romantic taxonomy identifiers before release.
