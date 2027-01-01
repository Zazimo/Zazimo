-- Disposable fixture only: exercise the exact reviewed #39 migration
-- before either GPS release migration. Never run on hosted databases.
do $guard$
begin
 if current_database() not in ('zazimo_gps_test','zazimo_precision_test')
 or to_regclass('public.user_blocks') is null
 or to_regclass('public.direct_messages') is not null
 or to_regclass('public.event_comments') is not null then
  raise exception 'Unexpected GPS ACL fixture';
 end if;
end $guard$;
create table public.direct_messages(id integer primary key, read_at timestamptz);
create table public.event_comments(id integer primary key);
alter table public.direct_messages enable row level security;
alter table public.event_comments enable row level security;
grant select on public.direct_messages, public.event_comments to authenticated;
grant update(read_at) on public.direct_messages to authenticated;
-- Recreate non-DML drift seen on the three production relations without
-- widening any user_blocks DML in the existing GPS fixture.
grant truncate, trigger, references on public.direct_messages, public.event_comments, public.user_blocks to anon, authenticated;
do $setup$
begin
 if current_setting('server_version_num')::integer >= 170000 then
  execute 'grant maintain on public.direct_messages, public.event_comments, public.user_blocks to anon, authenticated';
 end if;
end $setup$;
\ir ../../supabase/drafts/revoke_client_non_dml_grants.sql
-- The migration is safe to repeat and must retain unrelated column grants.
\ir ../../supabase/drafts/revoke_client_non_dml_grants.sql
do $verify$
declare rel regclass; actor name; privilege_name text;
 privileges text[] := array['TRUNCATE','TRIGGER','REFERENCES'];
begin
 if current_setting('server_version_num')::integer >= 170000 then
  privileges := array_append(privileges,'MAINTAIN');
 end if;
 foreach rel in array array['public.user_blocks'::regclass,'public.direct_messages'::regclass,'public.event_comments'::regclass] loop
  foreach actor in array array['anon'::name,'authenticated'::name] loop
   foreach privilege_name in array privileges loop
    if has_table_privilege(actor,rel,privilege_name) then
     raise exception 'GPS ACL prerequisite failed: %, %, %', actor,rel,privilege_name;
    end if;
   end loop;
   if has_any_column_privilege(actor,rel,'REFERENCES') then
    raise exception 'GPS ACL prerequisite left REFERENCES';
   end if;
  end loop;
 end loop;
 if not has_column_privilege('authenticated','public.direct_messages','read_at','UPDATE')
 or has_column_privilege('authenticated','public.direct_messages','id','UPDATE')
 or not has_table_privilege('authenticated','public.direct_messages','SELECT')
 or not has_table_privilege('authenticated','public.event_comments','SELECT')
 or exists(select 1 from pg_class where oid in ('public.direct_messages'::regclass,'public.event_comments'::regclass) and not relrowsecurity) then
  raise exception 'GPS ACL prerequisite changed ordinary message/comment authority';
 end if;
end $verify$;
\echo GPS client ACL dependency applied and verified twice
-- Keep the dummy relations isolated from the existing GPS HTTP fixtures.
drop table public.direct_messages, public.event_comments;
