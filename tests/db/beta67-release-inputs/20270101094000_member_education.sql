-- Release candidate; not an automatic migration. Review before deployment.
-- No data backfill: absent row means no education and no discoverability.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
create table private.member_education (
 user_id uuid primary key references public.profiles(id) on delete cascade,
 education_level text check (education_level in ('secondary','vocational','bachelor','master','doctorate','other')),
 discoverable boolean not null default false,
 revision bigint not null check (revision>=1 and revision<=9007199254740991),
 check (education_level is not null or not discoverable)
);
alter table private.member_education enable row level security;
revoke all on private.member_education from public,anon,authenticated;
create index member_education_discoverable_idx on private.member_education(education_level,user_id) where discoverable;
create function private.my_member_education() returns jsonb language plpgsql stable security definer
set search_path='' as $fn$
declare actor uuid:=auth.uid(); result jsonb;
begin
 if actor is null or not exists(select 1 from public.profiles p where p.id=actor) then raise exception 'Profile unavailable' using errcode='42501'; end if;
 select jsonb_build_object('user_id',actor,'education_level',e.education_level,'discoverable',coalesce(e.discoverable,false),'revision',coalesce(e.revision,0))
 into result from public.profiles p left join private.member_education e on e.user_id=p.id where p.id=actor;
 return result;
end $fn$;
create function private.set_my_member_education(p_level text,p_discoverable boolean,p_revision bigint) returns jsonb
language plpgsql security definer set search_path='' as $fn$
declare actor uuid:=auth.uid(); saved private.member_education;
begin
 if actor is null or not exists(select 1 from public.profiles p where p.id=actor) then raise exception 'Profile unavailable' using errcode='42501'; end if;
 if p_discoverable is null or p_revision is null or p_revision<0 or p_revision>=9007199254740991 or
    (p_level is not null and p_level not in ('secondary','vocational','bachelor','master','doctorate','other')) or
    (p_level is null and p_discoverable) then raise exception 'Invalid education settings' using errcode='22023'; end if;
 if p_revision=0 then
   insert into private.member_education(user_id,education_level,discoverable,revision) values(actor,p_level,p_discoverable,1)
   on conflict(user_id) do nothing returning * into saved;
 else
   update private.member_education e set education_level=p_level,discoverable=p_discoverable,revision=e.revision+1
    where e.user_id=actor and e.revision=p_revision returning * into saved;
 end if;
 if not found then raise exception 'education_changed' using errcode='40001'; end if;
 return jsonb_build_object('user_id',saved.user_id,'education_level',saved.education_level,'discoverable',saved.discoverable,'revision',saved.revision);
end $fn$;
create function private.discoverable_education(p_target uuid,p_level text) returns boolean
language sql stable security definer set search_path='' as $fn$
 select auth.uid() is not null and p_target<>auth.uid()
  and p_level in ('secondary','vocational','bachelor','master','doctorate','other')
  and exists(select 1 from public.premium_entitlements e where e.user_id=auth.uid() and e.valid_until>now())
  and private.visit_pair_allowed(auth.uid(),p_target)
  and exists(select 1 from public.profiles p where p.id=p_target and coalesce(trim(p.display_name),'')<>'')
  and exists(select 1 from private.member_education e where e.user_id=p_target and e.discoverable and e.education_level=p_level)
$fn$;
-- Public RPCs are invoker wrappers. Definer functions are in the private schema;
-- every helper checks the caller and never accepts an arbitrary settings owner.
create function public.my_member_education() returns jsonb language sql stable set search_path=''
as $fn$ select private.my_member_education() $fn$;
create function public.set_my_member_education(p_level text,p_discoverable boolean,p_revision bigint) returns jsonb language sql set search_path=''
as $fn$ select private.set_my_member_education(p_level,p_discoverable,p_revision) $fn$;
CREATE FUNCTION public.search_members_by_education(p_level text, query_text text DEFAULT ''::text, page_size integer DEFAULT 30, page_offset integer DEFAULT 0, sort_mode text DEFAULT 'shared'::text, friends_only boolean DEFAULT false, requests_only boolean DEFAULT false, relationship_only boolean DEFAULT false, premium_city text DEFAULT ''::text, premium_interest text DEFAULT ''::text, premium_shared boolean DEFAULT false)
 RETURNS TABLE(id uuid, display_name text, city text, bio text, interests text[], avatar_path text, shared_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ with q as (select lower(extensions.unaccent(coalesce(left(trim(query_text),100),''))) as term) select p.id,p.display_name,p.city,p.bio,p.interests,p.avatar_path,(select count(distinct lower(extensions.unaccent(i))) from unnest(p.interests) i where lower(extensions.unaccent(i)) in (select lower(extensions.unaccent(j)) from public.profiles me cross join lateral unnest(me.interests) j where me.id=auth.uid())) as shared_count from public.profiles p cross join q where auth.uid() is not null and p.id<>auth.uid() and private.visit_pair_allowed(auth.uid(),p.id) and private.discoverable_education(p.id,p_level) and ( (coalesce(trim(premium_city),'')='' and coalesce(trim(premium_interest),'')='' and not coalesce(premium_shared,false)) or (exists(select 1 from public.premium_entitlements e where e.user_id=auth.uid() and e.valid_until>now()) and (coalesce(trim(premium_city),'')='' or strpos(lower(extensions.unaccent(coalesce(p.city,''))),lower(extensions.unaccent(left(trim(premium_city),100))))>0) and (coalesce(trim(premium_interest),'')='' or exists(select 1 from unnest(p.interests) i where strpos(lower(extensions.unaccent(i)),lower(extensions.unaccent(left(trim(premium_interest),100))))>0)) and (not coalesce(premium_shared,false) or exists(select 1 from public.profiles me cross join lateral unnest(me.interests) j cross join lateral unnest(p.interests) i where me.id=auth.uid() and lower(extensions.unaccent(i))=lower(extensions.unaccent(j)))))) and (not coalesce(friends_only,false) or exists(select 1 from public.friendships f where f.status='accepted' and ((f.requester_id=auth.uid() and f.recipient_id=p.id) or (f.recipient_id=auth.uid() and f.requester_id=p.id)))) and (not coalesce(requests_only,false) or exists(select 1 from public.friendships f where f.status='pending' and ((f.requester_id=auth.uid() and f.recipient_id=p.id) or (f.recipient_id=auth.uid() and f.requester_id=p.id)))) and (not coalesce(relationship_only,false) or exists(select 1 from public.relationship_matches() m where m.member_id=p.id)) and (q.term='' or strpos(lower(extensions.unaccent(coalesce(p.display_name,''))),q.term)>0 or strpos(lower(extensions.unaccent(coalesce(p.city,''))),q.term)>0 or exists(select 1 from unnest(p.interests) i where strpos(lower(extensions.unaccent(i)),q.term)>0) or (length(q.term)>=4 and (extensions.similarity(lower(extensions.unaccent(coalesce(p.display_name,''))),q.term)>=0.4 or extensions.similarity(lower(extensions.unaccent(coalesce(p.city,''))),q.term)>=0.4))) order by case when sort_mode='city' then (lower(extensions.unaccent(coalesce(p.city,'')))=lower(extensions.unaccent(coalesce((select me.city from public.profiles me where me.id=auth.uid()),''))) and coalesce(p.city,'')<>'') end desc nulls last, case when sort_mode in ('shared','city') then (select count(distinct lower(extensions.unaccent(i))) from unnest(p.interests) i where lower(extensions.unaccent(i)) in (select lower(extensions.unaccent(j)) from public.profiles me cross join lateral unnest(me.interests) j where me.id=auth.uid())) end desc nulls last,lower(p.display_name),p.id limit greatest(1,least(coalesce(page_size,30),100)) offset greatest(0,least(coalesce(page_offset,0),10000)) $function$;

revoke all on function private.my_member_education(), private.set_my_member_education(text,boolean,bigint), private.discoverable_education(uuid,text),
 public.my_member_education(), public.set_my_member_education(text,boolean,bigint),
 public.search_members_by_education(text,text,integer,integer,text,boolean,boolean,boolean,text,text,boolean) from public,anon,authenticated;
grant execute on function private.my_member_education(), private.set_my_member_education(text,boolean,bigint), private.discoverable_education(uuid,text),
 public.my_member_education(), public.set_my_member_education(text,boolean,bigint),
 public.search_members_by_education(text,text,integer,integer,text,boolean,boolean,boolean,text,text,boolean) to authenticated;
commit;
