-- Review and test in staging before deployment.
begin;
create or replace function public.recommend_members()
returns table(user_id uuid,display_name text,common_interests text[],distance_km integer)
language sql stable security invoker set search_path='' as $$
 select p.id,p.display_name,s.shared,null::integer
 from public.profiles me
 join public.profiles p on p.id<>me.id
 cross join lateral (
 select array(select distinct lower(trim(i)) from unnest(me.interests) i
 where lower(trim(i)) in (select lower(trim(j)) from unnest(p.interests) j)
 and lower(trim(i)) not in ('beziehung','relationship','dating','partnerschaft','vzťah','vztah','partnersuche','romance','liebe','láska','laska','zoznamovanie','seznamování')
 and trim(i)<>'' order by 1) shared
 ) s
 where me.id=(select auth.uid()) and private.visit_pair_allowed(me.id,p.id)
 and cardinality(s.shared)>0
 order by cardinality(s.shared) desc,p.id limit 20
$$;
revoke all on function public.recommend_members() from public,anon;
grant execute on function public.recommend_members() to authenticated;
commit;
-- Distance deliberately null until coarse-distance integration is reviewed.
-- Prefer an explicit allowlist of non-romantic taxonomy identifiers before release.
