\set ON_ERROR_STOP on
-- These assertions run only on disposable CI PostgreSQL, never on a hosted database.
set role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(3)::text,false);
do $check$
declare a jsonb;
begin
 a:=public.my_member_education();
 if a->>'user_id'<>fixture_id(3)::text or a->>'revision'<>'0' or a->>'education_level' is not null or (a->>'discoverable')::boolean then raise exception 'default is not private'; end if;
 a:=public.set_my_member_education('bachelor',false,0);
 if a->>'revision'<>'1' or (a->>'discoverable')::boolean then raise exception 'private save'; end if;
 begin perform public.set_my_member_education('master',true,0); raise exception 'stale revision accepted'; exception when serialization_failure then null;end;
 begin perform public.set_my_member_education(null,true,1); raise exception 'consent without level'; exception when invalid_parameter_value then null; end;
 a:=public.set_my_member_education('bachelor',true,1);
 if a->>'revision'<>'2' or not (a->>'discoverable')::boolean then raise exception 'opt-in save';end if;
end $check$;
select set_config('request.jwt.claim.sub',fixture_id(4)::text,false);
select public.set_my_member_education('bachelor',true,0);
select set_config('request.jwt.claim.sub',fixture_id(5)::text,false);
select public.set_my_member_education('bachelor',true,0);
select set_config('request.jwt.claim.sub',fixture_id(6)::text,false);
select public.set_my_member_education('bachelor',false,0);
select set_config('request.jwt.claim.sub',fixture_id(7)::text,false);
select public.set_my_member_education('bachelor',true,0);
select set_config('request.jwt.claim.sub',fixture_id(8)::text,false);
select public.set_my_member_education('master',true,0);
select set_config('request.jwt.claim.sub',fixture_id(2)::text,false);
do $check$
begin
 if exists(select 1 from public.search_members_by_education('bachelor')) then raise exception 'expired Premium matched'; end if;
 if private.discoverable_education(fixture_id(3),'bachelor') then raise exception 'expired Premium private match';end if;
 if public.my_member_education()->>'education_level' is not null then raise exception 'foreign education leaked'; end if;
end $check$;
select set_config('request.jwt.claim.sub',fixture_id(1)::text,false);
do $check$
declare ids uuid[];
begin
 select array_agg(id) into ids from public.search_members_by_education('bachelor');
 if ids is distinct from array[fixture_id(3),fixture_id(4)] then raise exception 'privacy, blocking, ranking or category failed: %',ids;end if;
 if (select id from public.search_members_by_education('bachelor',page_size=>1,page_offset=>1))<>fixture_id(4) then raise exception 'postfilter page offset';end if;
 if (select count(*) from public.search_members_by_education('bachelor',premium_city=>'Berlin'))<>1 then raise exception 'combined city';end if;
 if (select id from public.search_members_by_education('bachelor',friends_only=>true))<>fixture_id(3) then raise exception 'friend filter';end if;
 if (select id from public.search_members_by_education('bachelor',requests_only=>true))<>fixture_id(4) then raise exception 'request filter';end if;
 if exists(select 1 from public.search_members_by_education('invalid')) then raise exception 'invalid category matched';end if;
 if not exists(select 1 from public.search_members_advanced() where id=fixture_id(6)) then raise exception 'old search affected by opt-in';end if;
 if (select count(*) from public.search_members_by_education('master'))<>1 then raise exception 'master filter';end if;
 if exists(select 1 from public.search_members_by_education('bachelor') where to_jsonb(search_members_by_education) ? 'education_level') then raise exception 'education leaked in search projection';end if;
 if has_table_privilege('authenticated','private.member_education','select') or has_table_privilege('authenticated','private.member_education','update') then raise exception 'direct table access granted';end if;
end $check$;
select set_config('request.jwt.claim.sub',fixture_id(3)::text,false);
select public.set_my_member_education(null,false,2);
select set_config('request.jwt.claim.sub',fixture_id(1)::text,false);
do $check$
begin
 if exists(select 1 from public.search_members_by_education('bachelor') where id=fixture_id(3)) then raise exception 'revoked consent remains searchable';end if;
end $check$;
reset role;
do $check$
begin
 if has_function_privilege('anon','public.search_members_by_education(text,text,integer,integer,text,boolean,boolean,boolean,text,text,boolean)','execute') or
 has_function_privilege('anon','public.my_member_education()','execute') then raise exception 'guest granted education';end if;
 if exists(select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name='education_level') then raise exception 'public projection expanded';end if;
end $check$;
-- Expire entitlement: next request must no longer match, without any UI state.
update public.premium_entitlements set valid_until=now()-interval '1 second' where user_id=fixture_id(1);
set role authenticated;
select set_config('request.jwt.claim.sub',fixture_id(1)::text,false);
do $check$ begin if exists(select 1 from public.search_members_by_education('master')) then raise exception 'expiry not enforced';end if;end $check$;
reset role;
\echo PASS: optional consent, owner-only settings, revision protection, blocked/private/hidden exclusion, Premium expiry, preserved search filters and pagination
