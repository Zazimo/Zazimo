-- Plain PostgreSQL 16/17 in the disposable attachment job only. The first
-- database in this job already created the anon and authenticated roles.
\set ON_ERROR_STOP on
select (current_database()='zazimo_chat_staging_test'
    and :'HOST'='127.0.0.1' and current_user='postgres'
    and to_regnamespace('auth') is null and to_regnamespace('private') is null
    and not exists(select from pg_roles where rolname='service_role')) as isolated \gset
select 1/(:'isolated'::boolean::int) as guarded;
create role service_role nologin bypassrls;
create schema extensions;
create extension pgcrypto with schema extensions;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable set search_path = '' as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;
begin;
\ir ../../supabase/chat-photos/staging-base.sql
commit;
\ir ../../supabase/chat-photos/install.sql
\ir ../../supabase/chat-photos/conversation-limit.sql
begin;
\ir ../../supabase/chat-photos/staging-chat.sql
commit;
\ir chat-photo-https.staging.sql
begin;
\set zazimo_disposable_pair local-only
\ir chat-photo-https.leave-ci.sql
commit;
\ir chat-photo-https.staging.sql
\echo 'Staging chat roles, delivery, removal, pause and rollback verified.'
\ir ../../supabase/chat-photos/activity-quota.sql
-- Mirror the main project's server role only on this disposable database.
grant usage on schema private to service_role;
\ir ../../supabase/chat-photos/edge-authorize.sql
\ir chat-photo-https.edge-ci.sql
