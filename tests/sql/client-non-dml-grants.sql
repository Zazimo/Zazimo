\set ON_ERROR_STOP on
-- Run ONLY against the disposable PostgreSQL service created by this workflow.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create table public.direct_messages(id bigint primary key, sender_id text not null, recipient_id text not null, body text not null, read_at timestamptz);
create table public.event_comments(id bigint primary key, user_id text not null, body text not null);
create table public.user_blocks(id bigint primary key, user_id text not null, blocked_id text not null);
revoke all on public.direct_messages, public.event_comments, public.user_blocks from public;
grant truncate, trigger, references on public.direct_messages, public.event_comments, public.user_blocks to anon, authenticated, service_role;
do $fixture$
begin
 if current_setting('server_version_num')::integer >= 170000 then
  execute 'grant maintain on public.direct_messages, public.event_comments, public.user_blocks to anon, authenticated, service_role';
 end if;
end
$fixture$;
grant select on public.event_comments to anon;
grant select,insert,delete on public.direct_messages, public.event_comments, public.user_blocks to authenticated;
grant update(read_at) on public.direct_messages to authenticated;
-- Unrelated service-role column grant must survive exactly.
grant references(id) on public.user_blocks to service_role;
grant update(body) on public.event_comments to authenticated;
alter table public.direct_messages enable row level security;
alter table public.event_comments enable row level security;
alter table public.user_blocks enable row level security;
create policy own_messages on public.direct_messages to authenticated
 using (sender_id=current_setting('fixture.uid',true) or recipient_id=current_setting('fixture.uid',true))
 with check (sender_id=current_setting('fixture.uid',true) or recipient_id=current_setting('fixture.uid',true));
create policy own_comments on public.event_comments to authenticated
 using (user_id=current_setting('fixture.uid',true)) with check (user_id=current_setting('fixture.uid',true));
create policy own_blocks on public.user_blocks to authenticated
 using (user_id=current_setting('fixture.uid',true)) with check (user_id=current_setting('fixture.uid',true));

-- Compare complete raw ACLs, retaining every grant except the four intended revocations.
create temporary view fixture_table_acl as
 select c.relname, a.grantee, a.grantor, a.privilege_type, a.is_grantable
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 cross join lateral aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
 where n.nspname='public' and c.relname in ('direct_messages','event_comments','user_blocks');
create temporary view fixture_column_acl as
 select c.relname, t.attname, a.grantee,a.grantor,a.privilege_type,a.is_grantable
 from pg_attribute t join pg_class c on c.oid=t.attrelid join pg_namespace n on n.oid=c.relnamespace
 cross join lateral aclexplode(t.attacl) a
 where n.nspname='public' and c.relname in ('direct_messages','event_comments','user_blocks') and t.attnum>0;
create temporary table expected_table_acl as
 select * from fixture_table_acl
 where not (grantee in ('anon'::regrole::oid,'authenticated'::regrole::oid)
 and privilege_type in ('TRUNCATE','TRIGGER','REFERENCES','MAINTAIN'));
create temporary table expected_column_acl as select * from fixture_column_acl;
\ir ../../supabase/drafts/revoke_client_non_dml_grants.sql
-- Migration must be idempotent.
\ir ../../supabase/drafts/revoke_client_non_dml_grants.sql

do $verify$
begin
 if exists((select * from fixture_table_acl except select * from expected_table_acl)
    union all (select * from expected_table_acl except select * from fixture_table_acl)) then
  raise exception 'Unexpected table ACL change';
 end if;
 if exists((select * from fixture_column_acl except select * from expected_column_acl)
    union all (select * from expected_column_acl except select * from fixture_column_acl)) then
  raise exception 'Unexpected column ACL change';
 end if;
 if (select count(*) from pg_class where oid in ('public.direct_messages'::regclass,'public.event_comments'::regclass,'public.user_blocks'::regclass) and relrowsecurity)<>3 then
  raise exception 'RLS changed';
 end if;
end
$verify$;

insert into public.direct_messages values(1,'alice','bob','synthetic',null),(2,'charlie','dave','hidden',null);
set role authenticated;
select set_config('fixture.uid','bob',false);
do $dml$
begin
 if (select count(*) from public.direct_messages)<>1 then raise exception 'RLS read changed'; end if;
 update public.direct_messages set read_at=now() where id=1;
 if (select read_at is null from public.direct_messages where id=1) then raise exception 'read update failed'; end if;
 begin
  update public.direct_messages set body='forbidden' where id=1;
  raise exception 'unexpected body write';
 exception when insufficient_privilege then null;
 end;
end
$dml$;
select set_config('fixture.uid','alice',false);
insert into public.direct_messages(id,sender_id,recipient_id,body) values(3,'alice','bob','new synthetic');
insert into public.event_comments values(1,'alice','synthetic comment');
insert into public.user_blocks values(1,'alice','charlie');
delete from public.user_blocks where id=1;
reset role;

-- Simulate inherited permission: direct REVOKE alone must fail atomically.
create role fixture_inherited nologin;
grant fixture_inherited to authenticated;
grant truncate on public.direct_messages to fixture_inherited;
grant trigger on public.event_comments to anon;
