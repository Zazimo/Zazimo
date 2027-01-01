\set ON_ERROR_STOP on
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema private;
create schema extensions;
create extension unaccent with schema extensions;
create extension pg_trgm with schema extensions;
grant usage on schema auth,public,private,extensions to authenticated;
grant usage on schema auth,public to anon;
create function auth.uid() returns uuid language sql stable as $fn$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $fn$;
create table public.profiles(id uuid primary key,display_name text,city text,bio text,interests text[],avatar_path text);
create table public.premium_entitlements(user_id uuid primary key references public.profiles(id),valid_until timestamptz not null);
create table public.friendships(requester_id uuid,recipient_id uuid,status text);
create table public.user_blocks(blocker_id uuid,blocked_id uuid);
alter table public.profiles enable row level security;
alter table public.premium_entitlements enable row level security;
alter table public.friendships enable row level security;
alter table public.user_blocks enable row level security;
grant select on public.profiles,public.friendships,public.premium_entitlements to authenticated;
create policy profile_read on public.profiles for select to authenticated using (true);
create policy entitlement_read on public.premium_entitlements for select to authenticated using (user_id=auth.uid());
create policy friendship_read on public.friendships for select to authenticated using (auth.uid() in (requester_id,recipient_id));
CREATE OR REPLACE FUNCTION private.visit_pair_allowed(a uuid, b uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select (select auth.uid()) in (a,b) and not exists(select 1 from public.user_blocks where (blocker_id=a and blocked_id=b) or (blocker_id=b and blocked_id=a)) $function$;
revoke all on function private.visit_pair_allowed(uuid,uuid) from public,anon;
grant execute on function private.visit_pair_allowed(uuid,uuid) to authenticated;
create function public.relationship_matches() returns table(member_id uuid) language sql stable as $fn$ select null::uuid where false $fn$;
CREATE OR REPLACE FUNCTION public.search_members_advanced(query_text text DEFAULT ''::text, page_size integer DEFAULT 30, page_offset integer DEFAULT 0, sort_mode text DEFAULT 'shared'::text, friends_only boolean DEFAULT false, requests_only boolean DEFAULT false, relationship_only boolean DEFAULT false, premium_city text DEFAULT ''::text, premium_interest text DEFAULT ''::text, premium_shared boolean DEFAULT false)
 RETURNS TABLE(id uuid, display_name text, city text, bio text, interests text[], avatar_path text, shared_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ with q as (select lower(extensions.unaccent(coalesce(left(trim(query_text),100),''))) as term) select p.id,p.display_name,p.city,p.bio,p.interests,p.avatar_path,(select count(distinct lower(extensions.unaccent(i))) from unnest(p.interests) i where lower(extensions.unaccent(i)) in (select lower(extensions.unaccent(j)) from public.profiles me cross join lateral unnest(me.interests) j where me.id=auth.uid())) as shared_count from public.profiles p cross join q where auth.uid() is not null and p.id<>auth.uid() and private.visit_pair_allowed(auth.uid(),p.id) and ( (coalesce(trim(premium_city),'')='' and coalesce(trim(premium_interest),'')='' and not coalesce(premium_shared,false)) or (exists(select 1 from public.premium_entitlements e where e.user_id=auth.uid() and e.valid_until>now()) and (coalesce(trim(premium_city),'')='' or strpos(lower(extensions.unaccent(coalesce(p.city,''))),lower(extensions.unaccent(left(trim(premium_city),100))))>0) and (coalesce(trim(premium_interest),'')='' or exists(select 1 from unnest(p.interests) i where strpos(lower(extensions.unaccent(i)),lower(extensions.unaccent(left(trim(premium_interest),100))))>0)) and (not coalesce(premium_shared,false) or exists(select 1 from public.profiles me cross join lateral unnest(me.interests) j cross join lateral unnest(p.interests) i where me.id=auth.uid() and lower(extensions.unaccent(i))=lower(extensions.unaccent(j)))))) and (not coalesce(friends_only,false) or exists(select 1 from public.friendships f where f.status='accepted' and ((f.requester_id=auth.uid() and f.recipient_id=p.id) or (f.recipient_id=auth.uid() and f.requester_id=p.id)))) and (not coalesce(requests_only,false) or exists(select 1 from public.friendships f where f.status='pending' and ((f.requester_id=auth.uid() and f.recipient_id=p.id) or (f.recipient_id=auth.uid() and f.requester_id=p.id)))) and (not coalesce(relationship_only,false) or exists(select 1 from public.relationship_matches() m where m.member_id=p.id)) and (q.term='' or strpos(lower(extensions.unaccent(coalesce(p.display_name,''))),q.term)>0 or strpos(lower(extensions.unaccent(coalesce(p.city,''))),q.term)>0 or exists(select 1 from unnest(p.interests) i where strpos(lower(extensions.unaccent(i)),q.term)>0) or (length(q.term)>=4 and (extensions.similarity(lower(extensions.unaccent(coalesce(p.display_name,''))),q.term)>=0.4 or extensions.similarity(lower(extensions.unaccent(coalesce(p.city,''))),q.term)>=0.4))) order by case when sort_mode='city' then (lower(extensions.unaccent(coalesce(p.city,'')))=lower(extensions.unaccent(coalesce((select me.city from public.profiles me where me.id=auth.uid()),''))) and coalesce(p.city,'')<>'') end desc nulls last, case when sort_mode in ('shared','city') then (select count(distinct lower(extensions.unaccent(i))) from unnest(p.interests) i where lower(extensions.unaccent(i)) in (select lower(extensions.unaccent(j)) from public.profiles me cross join lateral unnest(me.interests) j where me.id=auth.uid())) end desc nulls last,lower(p.display_name),p.id limit greatest(1,least(coalesce(page_size,30),100)) offset greatest(0,least(coalesce(page_offset,0),10000)) $function$;
revoke all on function public.search_members_advanced(text,integer,integer,text,boolean,boolean,boolean,text,text,boolean) from public,anon;
grant execute on function public.search_members_advanced(text,integer,integer,text,boolean,boolean,boolean,text,text,boolean) to authenticated;
create function public.fixture_id(n integer) returns uuid language sql immutable as $fn$ select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $fn$;
insert into public.profiles select fixture_id(n),'Member '||lpad(n::text,2,'0'),case when n in(1,3,5) then 'Berlin' else 'Rome' end,'',case when n in(1,3,4) then array['Hiking'] else array['Music'] end,null from generate_series(1,8)n;
update public.profiles set display_name='' where id=fixture_id(7);
insert into public.premium_entitlements values(fixture_id(1),now()+interval '1 day'),(fixture_id(2),now()-interval '1 second');
insert into public.friendships values(fixture_id(1),fixture_id(3),'accepted'),(fixture_id(1),fixture_id(4),'pending');
insert into public.user_blocks values(fixture_id(5),fixture_id(1));
\ir ../../supabase/release-candidates/20270101094000_member_education.sql
