-- Fresh throwaway PostgreSQL 16/17 database. No hosted Auth or Storage.
\set ON_ERROR_STOP on
select (current_database()='zazimo_visibility_test' and :'HOST'='127.0.0.1'
    and current_user='postgres' and to_regnamespace('auth') is null
    and to_regnamespace('private') is null and to_regnamespace('storage') is null
    and to_regclass('public.profiles') is null
    and (select count(*)=3 from pg_roles where rolname in ('anon','authenticated','service_role'))) as isolated \gset
select 1/(:'isolated'::boolean::int) as guarded;

create schema auth;
create schema private;
create schema storage;
grant usage on schema auth,private,storage to authenticated;
create function auth.uid() returns uuid language sql stable set search_path = '' as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text,city text,bio text check (length(bio)<=500),
  interests text[] not null default '{}',avatar_path text,created_at timestamptz not null default now()
);
-- The legacy trigger leaks the email prefix. Its replacement must work for
-- the same trigger, including signups with no submitted display name.
create function public.create_user_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles(id,display_name) values(new.id,split_part(new.email,'@',1));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.create_user_profile();
create table private.blocks(blocker uuid,blocked uuid,primary key(blocker,blocked));
create function private.visit_pair_allowed(a uuid,b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) in (a,b) and not exists(select from private.blocks
    where (blocker=a and blocked=b) or (blocker=b and blocked=a))
$$;
alter table public.profiles enable row level security;
grant select,insert,update on public.profiles to authenticated;
-- Simulate an existing public read grant and permissive policy.
grant select on public.profiles to anon;
create policy legacy_public_profiles on public.profiles for select to public using (true);
create policy member_profiles on public.profiles for select to authenticated
  using ((select auth.uid()) is not null);
create policy profile_blocks on public.profiles as restrictive for select to authenticated
  using (private.visit_pair_allowed((select auth.uid()),id));
create policy own_insert on public.profiles for insert to authenticated
  with check (id=(select auth.uid()));
create policy own_update on public.profiles for update to authenticated
  using (id=(select auth.uid())) with check (id=(select auth.uid()));

create table storage.objects (
  id uuid primary key default gen_random_uuid(),bucket_id text not null,name text not null,
  owner_id text default auth.uid()::text,archived_at timestamptz,
  is_delete_marker boolean default false,is_versioned boolean default false,unique(bucket_id,name)
);
alter table storage.objects enable row level security;
grant select,insert,update,delete on storage.objects to authenticated;
create policy current_avatar on storage.objects for select to authenticated
  using (bucket_id='avatars' and exists (select from public.profiles p where p.avatar_path=objects.name));
create policy avatar_insert on storage.objects for insert to authenticated
  with check (bucket_id='avatars' and split_part(name,'/',1)=auth.uid()::text);
create policy avatar_update on storage.objects for update to authenticated
  using (bucket_id='avatars' and split_part(name,'/',1)=auth.uid()::text)
  with check (bucket_id='avatars' and split_part(name,'/',1)=auth.uid()::text);
create policy avatar_delete on storage.objects for delete to authenticated
  using (bucket_id='avatars' and split_part(name,'/',1)=auth.uid()::text);

\set owner 11111111-1111-4111-8111-111111111111
\set viewer 22222222-2222-4222-8222-222222222222
\set signup 33333333-3333-4333-8333-333333333333
insert into auth.users(id,email) values
  (:'owner','first@example.com'),(:'viewer','second@example.com');
update public.profiles set display_name='Original',city='Vienna',bio='Existing bio',
  interests=array['Art'],avatar_path=:'owner'||'/avatar-1.jpg' where id=:'owner';
insert into storage.objects(bucket_id,name,owner_id,archived_at,is_delete_marker) values
  ('avatars',:'owner'||'/avatar-1.jpg',:'owner',null,false),
  ('avatars',:'owner'||'/avatar-2.png',:'owner',null,false),
  ('avatars',:'owner'||'/archive.jpg',:'owner',now(),false),
  ('avatars',:'owner'||'/deleted.png',:'owner',null,true),
  ('events',:'owner'||'/event.jpg',:'owner',null,false),
  ('avatars',:'viewer'||'/avatar-1.jpg',:'viewer',null,false);

-- No billing in this disposable database. Only the test administrator may
-- grant an entitlement, and each user may read only their own row.
create table public.premium_entitlements(user_id uuid primary key,valid_until timestamptz not null);
alter table public.premium_entitlements enable row level security;
revoke all on public.premium_entitlements from public,anon,authenticated;
grant select on public.premium_entitlements to authenticated;
create policy entitlement_own on public.premium_entitlements for select to authenticated
  using (user_id=(select auth.uid()));
\ir ../../supabase/chat-photos/profile-photo-limit.sql
\ir ../../supabase/chat-photos/profile-visibility.sql

begin;
-- Exercise the directory functions in this rollback-only fixture. The queries
-- match the 2026-12-22 functions. Empty stubs isolate relationship and GPS data.
create schema extensions;
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;
grant usage on schema extensions to authenticated;
create table public.friendships(requester_id uuid,recipient_id uuid,status text);
grant select on public.friendships to authenticated;
create function public.relationship_matches() returns table(member_id uuid)
language sql as $$ select null::uuid where false $$;
create function public.nearby_members(integer) returns table(member_id uuid,distance_band text)
language sql as $$ select null::uuid,null::text where false $$;
insert into public.premium_entitlements values (:'viewer',now()+interval '1 day');
CREATE FUNCTION public.search_members_advanced(query_text text DEFAULT ''::text, page_size integer DEFAULT 30, page_offset integer DEFAULT 0, sort_mode text DEFAULT 'shared'::text, friends_only boolean DEFAULT false, requests_only boolean DEFAULT false, relationship_only boolean DEFAULT false, premium_city text DEFAULT ''::text, premium_interest text DEFAULT ''::text, premium_shared boolean DEFAULT false)
 RETURNS TABLE(id uuid, display_name text, city text, bio text, interests text[], avatar_path text, shared_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ with q as (select lower(extensions.unaccent(coalesce(left(trim(query_text),100),''))) as term) select p.id,p.display_name,p.city,p.bio,p.interests,p.avatar_path,(select count(distinct lower(extensions.unaccent(i))) from unnest(p.interests) i where lower(extensions.unaccent(i)) in (select lower(extensions.unaccent(j))
 from public.profiles me cross join lateral unnest(me.interests) j where me.id=auth.uid())) as shared_count
 from public.profiles p cross join q where auth.uid() is not null and p.id<>auth.uid() and private.visit_pair_allowed(auth.uid(),p.id)
 and ( (coalesce(trim(premium_city),'')='' and coalesce(trim(premium_interest),'')='' and not coalesce(premium_shared,false)) or (exists(select 1
 from public.premium_entitlements e where e.user_id=auth.uid() and e.valid_until>now())
 and (coalesce(trim(premium_city),'')=''
 or strpos(lower(extensions.unaccent(coalesce(p.city,''))),lower(extensions.unaccent(left(trim(premium_city),100))))>0)
 and (coalesce(trim(premium_interest),'')='' or exists(select 1 from unnest(p.interests) i where strpos(lower(extensions.unaccent(i)),lower(extensions.unaccent(left(trim(premium_interest),100))))>0))
 and (not coalesce(premium_shared,false) or exists(select 1
 from public.profiles me cross join lateral unnest(me.interests) j cross join lateral unnest(p.interests) i where me.id=auth.uid() and lower(extensions.unaccent(i))=lower(extensions.unaccent(j))))))
 and (not coalesce(friends_only,false) or exists(select 1
 from public.friendships f where f.status='accepted'
 and ((f.requester_id=auth.uid() and f.recipient_id=p.id) or (f.recipient_id=auth.uid() and f.requester_id=p.id))))
 and (not coalesce(requests_only,false) or exists(select 1
 from public.friendships f where f.status='pending'
 and ((f.requester_id=auth.uid() and f.recipient_id=p.id) or (f.recipient_id=auth.uid() and f.requester_id=p.id))))
 and (not coalesce(relationship_only,false) or exists(select 1
 from public.relationship_matches() m where m.member_id=p.id))
 and (q.term=''
 or strpos(lower(extensions.unaccent(coalesce(p.display_name,''))),q.term)>0
 or strpos(lower(extensions.unaccent(coalesce(p.city,''))),q.term)>0 or exists(select 1 from unnest(p.interests) i where strpos(lower(extensions.unaccent(i)),q.term)>0) or (length(q.term)>=4
 and (extensions.similarity(lower(extensions.unaccent(coalesce(p.display_name,''))),q.term)>=0.4 or extensions.similarity(lower(extensions.unaccent(coalesce(p.city,''))),q.term)>=0.4)))
 order by case when sort_mode='city' then (lower(extensions.unaccent(coalesce(p.city,'')))=lower(extensions.unaccent(coalesce((select me.city
 from public.profiles me where me.id=auth.uid()),''))) and coalesce(p.city,'')<>'') end desc nulls last, case when sort_mode in ('shared','city') then (select count(distinct lower(extensions.unaccent(i))) from unnest(p.interests) i where lower(extensions.unaccent(i)) in (select lower(extensions.unaccent(j))
 from public.profiles me cross join lateral unnest(me.interests) j where me.id=auth.uid())) end desc nulls last,lower(p.display_name),p.id limit greatest(1,least(coalesce(page_size,30),100)) offset greatest(0,least(coalesce(page_offset,0),10000)) $function$
;
CREATE FUNCTION public.recommend_members()
 RETURNS TABLE(user_id uuid, display_name text, common_interests text[], distance_km integer)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
$function$
;
grant execute on function public.search_members_advanced(text,integer,integer,text,boolean,boolean,boolean,text,text,boolean),public.recommend_members() to authenticated;

insert into auth.users(id,email) values(:'signup','never-publish-this@example.com');
do $permissions$
declare routine text;
begin
  if not exists(select from public.profiles where id='33333333-3333-4333-8333-333333333333'
      and display_name ~ '^ZAZIMO [0-9a-f]{8}$')
    then raise exception 'Unsafe or missing new profile display name'; end if;
  foreach routine in array array['public.my_profile_details()',
      'public.save_profile_details(text,text,text,text[],text[],bigint)',
      'public.choose_profile_photo(text,bigint)','public.my_profile_photos()'] loop
    if has_function_privilege('anon',routine,'execute')
      or not has_function_privilege('authenticated',routine,'execute')
      then raise exception 'Incorrect grants on %',routine; end if;
  end loop;
  if has_any_column_privilege('authenticated','private.profile_details','SELECT,INSERT,UPDATE')
    or has_any_column_privilege('anon','private.profile_details','SELECT,INSERT,UPDATE')
    then raise exception 'Direct access to hidden fields'; end if;
end $permissions$;

set local role anon;
do $guest$
begin
  if exists(select from public.profiles) then raise exception 'Guest can read member profiles'; end if;
end $guest$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',:'viewer',true);
-- Existing clients can still upsert their own profile before opting in.
insert into public.profiles(id,display_name,city) values(auth.uid(),'Legacy member','Graz')
  on conflict(id) do update set display_name=excluded.display_name,city=excluded.city;
do $legacy$
begin
  if not exists(select from public.profiles where id=auth.uid() and city='Graz')
    or public.my_profile_details()->>'revision' is distinct from '1'
    then raise exception 'Ordinary legacy upsert failed to advance revision'; end if;
  update public.profiles set avatar_path=auth.uid()::text||'/avatar-1.jpg' where id=auth.uid();
  if public.my_profile_details()->>'revision' is distinct from '2'
    then raise exception 'Legacy avatar update did not advance revision exactly once'; end if;
  update public.profiles set city='Wrong user' where id='11111111-1111-4111-8111-111111111111';
  if found then raise exception 'Legacy client could change another member'; end if;
end $legacy$;
update public.profiles set interests=array['Hiking'] where id=auth.uid();

select set_config('request.jwt.claim.sub',:'owner',true);
do $hide$
declare
  folder text := auth.uid()::text||'/';
  fields text[] := array['display_name','city','bio','interests','avatar_path'];
  details jsonb := public.my_profile_details();
  bad_path text;
begin
  if (details @> jsonb_build_object('id',auth.uid(),'display_name','Original','city','Vienna',
      'bio','Existing bio','interests',array['Art'],'avatar_path',folder||'avatar-1.jpg',
      'revision',0,'hidden_fields',array[]::text[])) is not true
    or details->>'created_at' is null or details->'hidden_fields'<>'[]'::jsonb
    then raise exception 'Existing profile was not preserved at revision 0'; end if;
  details := public.save_profile_details('Klara','Brno','Private bio',array['Hiking'],fields,0);
  if (details @> jsonb_build_object('id',auth.uid(),'display_name','Klara','city','Brno',
      'bio','Private bio','interests',array['Hiking'],'avatar_path',folder||'avatar-1.jpg',
      'hidden_fields',fields,'revision',1)) is not true
    or public.my_profile_details() is distinct from details
    then raise exception 'Owner cannot recover hidden originals'; end if;
  begin
    perform public.save_profile_details('Stale','City','Bio',array['Art'],'{}',0);
    raise exception 'Accepted a stale profile update';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'profile_changed' then raise; end if;
  end;
  begin
    perform public.save_profile_details('Test','City','Bio','{}',array['email'],1);
    raise exception 'Unknown visibility setting accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    update public.profiles set city='Exposed' where id=auth.uid();
    raise exception 'Legacy update could publish a hidden city';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.profiles(id,avatar_path) values(auth.uid(),folder||'avatar-2.png')
      on conflict(id) do update set avatar_path=excluded.avatar_path;
    raise exception 'Legacy upsert could publish a hidden avatar';
  exception when insufficient_privilege then null;
  end;
  foreach bad_path in array array[folder||'missing.jpg',folder||'archive.jpg',
      folder||'deleted.png',folder||'event.jpg','22222222-2222-4222-8222-222222222222/avatar-1.jpg'] loop
    begin
      perform public.choose_profile_photo(bad_path,1);
      raise exception 'Selected an unavailable or foreign avatar';
    exception when insufficient_privilege then null;
    end;
  end loop;
  if public.my_profile_details() is distinct from details then raise exception 'Rejected edit changed data'; end if;
  if public.choose_profile_photo(folder||'avatar-2.png',1) is distinct from 2 then
    raise exception 'Hidden photo selection returned incorrect revision';
  end if;
  -- An earlier tab may still have the old photo selected or a form that
  -- would reveal the new photo. Neither request may overwrite the choice.
  begin
    perform public.choose_profile_photo(folder||'avatar-1.jpg',1);
    raise exception 'Accepted a stale photo selection';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'profile_changed' then raise; end if;
  end;
  begin
    perform public.save_profile_details('Stale','City','Bio',array['Art'],'{}',1);
    raise exception 'Accepted a stale form after a photo selection';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'profile_changed' then raise; end if;
  end;
  if public.my_profile_details() is distinct from (details || jsonb_build_object('avatar_path',folder||'avatar-2.png','revision',2))
    or (select count(*) from public.my_profile_photos())<>2
    or (select count(*) from public.my_profile_photos() where is_current)<>1
    or not exists(select from public.my_profile_photos() where path=folder||'avatar-2.png' and is_current)
    then raise exception 'Hidden photo selection, revision or list incorrect'; end if;
  delete from storage.objects where name=folder||'avatar-2.png';
  if found then raise exception 'Deleted a hidden current avatar'; end if;
end $hide$;

select set_config('request.jwt.claim.sub',:'viewer',true);
do $discover$
declare target uuid := '11111111-1111-4111-8111-111111111111';
begin
  if not exists(select from public.profiles where id=target and display_name ~ '^ZAZIMO [0-9a-f]{8}$'
      and city is null and bio is null and interests='{}' and avatar_path is null)
    then raise exception 'Hidden profile disappeared or exposed fields'; end if;
  if exists(select from storage.objects where starts_with(name,target::text||'/'))
    or exists(select from public.my_profile_photos() where starts_with(path,target::text||'/'))
    or public.my_profile_details()->>'id' is distinct from auth.uid()::text
    then raise exception 'Viewer obtained private data from another profile'; end if;
  if not exists(select from public.search_members_advanced() where id=target and city is null and avatar_path is null and interests='{}' and bio is null and shared_count=0)
     or exists(select from public.search_members_advanced('Klara') where id=target)
     or exists(select from public.search_members_advanced(premium_city=>'Brno') where id=target)
     or exists(select from public.search_members_advanced(premium_interest=>'Hiking') where id=target)
     or exists(select from public.search_members_advanced(premium_shared=>true) where id=target)
     or exists(select from public.recommend_members() where user_id=target)
    then raise exception 'Discovery exposed hidden profile values'; end if;
end $discover$;

select set_config('request.jwt.claim.sub',:'owner',true);
do $reveal$
declare details jsonb;
begin
  details := public.save_profile_details('Klara','Brno','Private bio',array['Hiking'],array['city','interests'],2);
  if (details @> '{"revision":3,"city":"Brno","interests":["Hiking"],"hidden_fields":["city","interests"]}') is not true
    or jsonb_array_length(details->'hidden_fields')<>2 or public.my_profile_details() is distinct from details
    then raise exception 'Partial visibility edit lost private fields'; end if;
end $reveal$;
select set_config('request.jwt.claim.sub',:'viewer',true);
do $partial$
declare target uuid := '11111111-1111-4111-8111-111111111111';
begin
  if not exists(select from public.profiles where id=target and display_name='Klara' and city is null
      and bio='Private bio' and interests='{}' and avatar_path=target::text||'/avatar-2.png')
    or not exists(select from storage.objects where name=target::text||'/avatar-2.png')
    or exists(select from storage.objects where name=target::text||'/avatar-1.jpg')
    then raise exception 'Partial visibility or avatar signing incorrect'; end if;
end $partial$;

select set_config('request.jwt.claim.sub',:'owner',true);
do $show$
declare folder text := auth.uid()::text||'/';
begin
  if public.choose_profile_photo(folder||'avatar-1.jpg',3) is distinct from 4 then
    raise exception 'Public photo selection returned incorrect revision';
  end if;
  if not exists(select from public.profiles where id=auth.uid() and avatar_path=folder||'avatar-1.jpg')
    or public.my_profile_details()->>'revision' is distinct from '4'
    then raise exception 'Public photo selection did not advance exactly once'; end if;
  if public.choose_profile_photo(folder||'avatar-1.jpg',4) is distinct from 5 then
    raise exception 'Reselecting current photo returned incorrect revision';
  end if;
  delete from storage.objects where name=folder||'avatar-1.jpg';
  if found then raise exception 'Deleted a public current avatar'; end if;
  delete from storage.objects where name=folder||'avatar-2.png';
  if not found then raise exception 'Previous hidden avatar stayed protected'; end if;
  perform public.save_profile_details('Klara','Brno','Private bio',array['Hiking'],'{}',5);
  if not exists(select from public.profiles where id=auth.uid() and city='Brno' and interests=array['Hiking'])
    or public.my_profile_details()->>'revision' is distinct from '6'
    or public.my_profile_details()->'hidden_fields' is distinct from '[]'::jsonb
    then raise exception 'Restoring public fields failed'; end if;
end $show$;
select set_config('request.jwt.claim.sub',:'viewer',true);
do $visible$
declare target uuid:='11111111-1111-4111-8111-111111111111';
begin
  if not exists(select from public.search_members_advanced('Klara',premium_city=>'Brno',premium_interest=>'Hiking',premium_shared=>true)
      where id=target and display_name='Klara' and city='Brno' and shared_count=1 and avatar_path=target::text||'/avatar-1.jpg')
     or not exists(select from public.recommend_members() where user_id=target and common_interests=array['hiking'])
    then raise exception 'Restored fields not discoverable'; end if;
end $visible$;

-- A private edit has no visible text change to trigger a revision update.
select set_config('request.jwt.claim.sub',:'signup',true);
do $private_edit$
begin
  perform public.save_profile_details('Member','Prague',null,'{}',array['city'],0);
  perform public.save_profile_details('Member','Vienna',null,'{}',array['city'],1);
  if (public.my_profile_details() @> '{"revision":2,"city":"Vienna"}') is not true
    or not exists(select from public.profiles where id=auth.uid() and city is null)
    then raise exception 'Private edit was lost or exposed'; end if;
end $private_edit$;

reset role;
insert into private.blocks(blocker,blocked) values (:'owner',:'viewer');
set local role authenticated;
select set_config('request.jwt.claim.sub',:'owner',true);
do $block$
declare viewer uuid := '22222222-2222-4222-8222-222222222222';
begin
  if exists(select from public.profiles where id=viewer) then raise exception 'Blocker still sees viewer'; end if;
  perform set_config('request.jwt.claim.sub',viewer::text,true);
  if exists(select from public.profiles where id='11111111-1111-4111-8111-111111111111')
    or exists(select from storage.objects where name='11111111-1111-4111-8111-111111111111/avatar-1.jpg')
    then raise exception 'Blocked viewer can find profile or sign avatar'; end if;
  if exists(select from public.search_members_advanced('Klara') where id='11111111-1111-4111-8111-111111111111')
     or exists(select from public.recommend_members() where user_id='11111111-1111-4111-8111-111111111111')
    then raise exception 'Blocked viewer can find private recommendations'; end if;
end $block$;
\echo 'Advanced premium filters, shared interests, recommendations and blocking verified.'
rollback;
\echo 'Profile privacy, revision checks, signup, legacy clients, avatar ownership and blocks verified.'
