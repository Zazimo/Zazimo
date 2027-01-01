"""Exercise the actual release gate against the disposable GPS SQL fixture.
No Supabase accounts, production connection, or pg_cron extension required.
"""
import os
from pathlib import Path
import subprocess
import sys

if os.environ.get("PGHOST") != "127.0.0.1" or os.environ.get("PGDATABASE") != "zazimo_gps_test":
    raise SystemExit("Refusing to run outside the isolated GPS CI database")

gate = (Path(__file__).resolve().parents[2] / "db/live-location-release-check.sql").read_text()
setup = """
begin;
do $$
begin
 if current_database() <> 'zazimo_gps_test'
 or to_regclass('public.live_location_shares') is null
 or to_regnamespace('cron') is not null then
  raise exception 'Unexpected GPS fixture';
 end if;
end $$;
-- Historical fixture coordinates predate the timestamp audit; use a valid fix time.
update public.live_location_shares set updated_at=started_at
where latitude is not null and stopped_at is null;
-- The shared disposable GPS fixture already models auth.users ON DELETE CASCADE.
-- Model the reviewed block/entitlement authority contracts in this
-- rollback-only fixture. Other RPC/concurrency fixtures remain unchanged.
alter table public.user_blocks enable row level security;
alter table public.premium_entitlements enable row level security;
-- The precision HTTP fixture already installs the reviewed policies.
-- Do not duplicate or replace existing policies; the gate must detect drift.
do $block_policies$
begin
 if not exists(select 1 from pg_policies where schemaname='public' and tablename='user_blocks') then
  create policy "View own blocks" on public.user_blocks for select to authenticated using (blocker_id=(select auth.uid()));
  create policy "Unblock users" on public.user_blocks for delete to authenticated using (blocker_id=(select auth.uid()));
  create policy "Block users" on public.user_blocks for insert to authenticated with check (blocker_id=(select auth.uid()));
 end if;
end $block_policies$;
grant select,insert,delete on public.user_blocks to authenticated;
grant select on public.premium_entitlements to authenticated;
create schema cron;
create table cron.job(jobid bigint,jobname text,schedule text,active boolean,command text,database text,username text);
create table cron.job_run_details(jobid bigint,status text,start_time timestamptz,end_time timestamptz,database text,username text,command text);
insert into cron.job values(1,'zazimo-purge-live-location','*/5 * * * *',true,'select private.purge_expired_live_locations();',current_database(),current_user);
insert into cron.job_run_details
 select jobid,'succeeded',now()-make_interval(mins=>5*n),now()-make_interval(mins=>5*n),database,username,command from cron.job cross join generate_series(0,7) n;
"""
cases = [
    ("baseline", "", set()),
    ("legacy_rpc_anon_set_role", """
create role gps_fixture_rpc nologin;
grant execute on function public.read_live_location(uuid) to gps_fixture_rpc;
grant gps_fixture_rpc to anon with inherit false, set true;
""", {"gps_rpc_acl"}),
    ("legacy_rpc_delegation", "grant execute on function public.stop_live_location(uuid) to authenticated with grant option;", {"gps_rpc_acl"}),
    ("legacy_rpc_overload_set_role", """
create function public.stop_live_location(text) returns boolean language sql as 'select true';
revoke all on function public.stop_live_location(text) from public;
create role gps_fixture_rpc nologin;
grant execute on function public.stop_live_location(text) to gps_fixture_rpc;
grant gps_fixture_rpc to authenticated with inherit false, set true;
""", {"gps_rpc_acl"}),
    ("legacy_wrapper_owner_drift", """
create role gps_fixture_rpc nologin;
alter function public.stop_live_location(uuid) owner to gps_fixture_rpc;
""", {"gps_rpc_acl"}),
    ("missing_sender_account_cascade", "alter table public.live_location_shares drop constraint live_location_shares_sender_id_fkey;", {"table_contract"}),
    ("recipient_account_no_action", """
alter table public.live_location_shares drop constraint live_location_shares_recipient_id_fkey,
 add constraint live_location_shares_recipient_id_fkey foreign key(recipient_id) references auth.users(id);
""", {"table_contract"}),
    ("wrong_sender_identity_table", """
alter table public.live_location_shares drop constraint live_location_shares_sender_id_fkey,
 add constraint live_location_shares_sender_id_fkey foreign key(sender_id) references public.profiles(id) on delete cascade;
""", {"table_contract"}),
    ("unvalidated_recipient_cascade", """
alter table public.live_location_shares drop constraint live_location_shares_recipient_id_fkey,
 add constraint live_location_shares_recipient_id_fkey foreign key(recipient_id) references auth.users(id) on delete cascade not valid;
""", {"table_contract"}),
    ("disabled_account_delete_trigger", "alter table auth.users disable trigger all;", {"table_contract"}),
    ("disabled_gps_fk_triggers", "alter table public.live_location_shares disable trigger all;", {"table_contract"}),
    ("disabled_sender_insert_fk_trigger", """
do $disable_sender_insert$
declare trigger_name text;
begin
 select t.tgname into strict trigger_name from pg_trigger t join pg_constraint c on c.oid=t.tgconstraint
 where c.conrelid='public.live_location_shares'::regclass
 and c.conname='live_location_shares_sender_id_fkey'
 and t.tgrelid=c.conrelid and t.tgisinternal and t.tgtype=5;
 execute format('alter table public.live_location_shares disable trigger %I',trigger_name);
end $disable_sender_insert$;
""", {"table_contract"}),
    ("disabled_recipient_update_fk_trigger", """
do $disable_recipient_update$
declare trigger_name text;
begin
 select t.tgname into strict trigger_name from pg_trigger t join pg_constraint c on c.oid=t.tgconstraint
 where c.conrelid='public.live_location_shares'::regclass
 and c.conname='live_location_shares_recipient_id_fkey'
 and t.tgrelid=c.conrelid and t.tgisinternal and t.tgtype=17;
 execute format('alter table public.live_location_shares disable trigger %I',trigger_name);
end $disable_recipient_update$;
""", {"table_contract"}),
    ("synthetic_recipient_deletion", """
do $recipient_delete$
begin
 if not exists(select 1 from public.live_location_shares where id='00000000-0000-4000-8000-000000000013' and recipient_id='00000000-0000-4000-8000-000000000003') then
  raise exception 'Missing recipient deletion fixture';
 end if;
 delete from auth.users where id='00000000-0000-4000-8000-000000000003';
 if not found or exists(select 1 from public.live_location_shares where recipient_id='00000000-0000-4000-8000-000000000003' or sender_id='00000000-0000-4000-8000-000000000003') then
  raise exception 'Recipient deletion left GPS data';
 end if;
 if not exists(select 1 from public.live_location_shares where id='00000000-0000-4000-8000-000000000011') then
  raise exception 'Recipient deletion removed unrelated GPS data';
 end if;
end $recipient_delete$;
""", set()),
    ("synthetic_sender_deletion", """
do $sender_delete$
begin
 if not exists(select 1 from public.live_location_shares where sender_id='00000000-0000-4000-8000-000000000001')
 or not exists(select 1 from public.live_location_shares where recipient_id='00000000-0000-4000-8000-000000000001') then
  raise exception 'Missing bidirectional account deletion fixture';
 end if;
 delete from auth.users where id='00000000-0000-4000-8000-000000000001';
 if not found or exists(select 1 from public.live_location_shares where sender_id='00000000-0000-4000-8000-000000000001'
 or recipient_id='00000000-0000-4000-8000-000000000001') then
  raise exception 'Account deletion left GPS data';
 end if;
end $sender_delete$;
""", set()),
    ("missing_grant_id_default", "alter table public.live_location_shares alter column id drop default;", {"table_contract"}),
    ("constant_grant_id_default", "alter table public.live_location_shares alter column id set default '00000000-0000-4000-8000-000000000099'::uuid;", {"table_contract"}),
    ("wrong_grant_start_default", "alter table public.live_location_shares alter column started_at set default '2000-01-01'::timestamptz;", {"table_contract"}),
    ("new_grants_stopped_by_default", "alter table public.live_location_shares alter column stopped_at set default now();", {"table_contract"}),
    ("new_grants_fixed_by_default", "alter table public.live_location_shares alter column updated_at set default now();", {"table_contract"}),
    ("new_grants_coordinate_default", "alter table public.live_location_shares alter column latitude set default 0;", {"table_contract"}),
    ("missing_immediate_primary_id", "alter table public.live_location_shares drop constraint live_location_shares_pkey;", {"table_contract"}),
    ("deferred_primary_id", "alter table public.live_location_shares drop constraint live_location_shares_pkey, add primary key(id) deferrable initially deferred;", {"table_contract"}),
    ("unreviewed_gps_column", "alter table public.live_location_shares add column old_latitude double precision;", {"table_contract"}),
    ("nullable_sender", "alter table public.live_location_shares alter column sender_id drop not null;", {"table_contract"}),
    ("invalid_active_duration", "update public.live_location_shares set expires_at=started_at+interval '16 minutes' where id='00000000-0000-4000-8000-000000000013';", {"active_grant_shape"}),
    ("unbounded_active_duration", "update public.live_location_shares set expires_at='infinity' where id='00000000-0000-4000-8000-000000000013';", {"active_grant_shape"}),
    ("invalid_active_coordinates", "update public.live_location_shares set latitude='NaN' where id='00000000-0000-4000-8000-000000000013';", {"active_grant_shape"}),
    ("partial_active_coordinates", "update public.live_location_shares set longitude=null where id='00000000-0000-4000-8000-000000000013';", {"active_grant_shape"}),
    ("invalid_active_accuracy", "update public.live_location_shares set accuracy_m=-1 where id='00000000-0000-4000-8000-000000000013';", {"active_grant_shape"}),
    ("self_active_grant", "update public.live_location_shares set recipient_id=sender_id where id='00000000-0000-4000-8000-000000000013';", {"active_grant_shape"}),
    ("missing_fix_timestamp", "update public.live_location_shares set updated_at=null where id=\'00000000-0000-4000-8000-000000000013\';", {"active_grant_shape"}),
    ("future_fix_timestamp", "update public.live_location_shares set updated_at=now()+interval \'1 second\' where id=\'00000000-0000-4000-8000-000000000013\';", {"active_grant_shape"}),
    ("pre_grant_fix_timestamp", "update public.live_location_shares set updated_at=started_at-interval \'1 second\' where id=\'00000000-0000-4000-8000-000000000013\';", {"active_grant_shape"}),
    ("infinite_fix_timestamp", "update public.live_location_shares set updated_at=\'infinity\' where id=\'00000000-0000-4000-8000-000000000013\';", {"active_grant_shape"}),
    ("valid_stale_fix", "update public.live_location_shares set started_at=now()-interval \'5 minutes\',expires_at=now()+interval \'55 minutes\',updated_at=now()-interval \'4 minutes\' where id=\'00000000-0000-4000-8000-000000000013\';", set()),
    ("valid_waiting_for_fix", "update public.live_location_shares set latitude=null,longitude=null,accuracy_m=null where id='00000000-0000-4000-8000-000000000013';", set()),
    ("immutable_public_read", "alter function public.read_live_location(uuid) immutable;", {"gps_rpc_acl"}),
    ("immutable_private_recovery", "alter function private.my_active_live_locations() immutable;", {"gps_rpc_acl"}),
    ("strict_nullable_update", "alter function private.update_live_location(uuid,double precision,double precision,double precision) strict;", {"gps_rpc_acl"}),
    ("parallel_safe_read", "alter function public.read_live_location(uuid) parallel safe;", {"gps_rpc_acl"}),
    ("wrong_update_default", """
create or replace function public.update_live_location(share uuid,lat double precision,lon double precision,accuracy double precision default 0)
returns boolean language sql set search_path to ''
as $function$select private.update_live_location(share,lat,lon,accuracy)$function$;
""", {"gps_rpc_acl"}),
    ("renamed_recovery_output", """
drop function public.my_active_live_locations();
create function public.my_active_live_locations()
returns table(wrong_id uuid,recipient_id uuid,expires_at timestamptz,updated_at timestamptz)
language sql set search_path to ''
as $function$
 select * from private.my_active_live_locations()
$function$;
revoke execute on function public.my_active_live_locations() from public,anon;
grant execute on function public.my_active_live_locations() to authenticated;
""", {"gps_rpc_acl"}),
    ("unreviewed_public_overload", """
create function public.stop_live_location(share text) returns boolean
language sql as $overload$select false$overload$;
grant execute on function public.stop_live_location(text) to authenticated;
""", {"gps_rpc_acl"}),
    ("extra_rpc_configuration", "alter function private.read_live_location(uuid) set timezone to 'UTC';", {"gps_rpc_acl"}),
    ("stable_purge", "alter function private.purge_expired_live_locations() stable;", {"purge_rpc_acl"}),
    ("stable_block_trigger", "alter function private.revoke_gps_on_block() stable;", {"block_trigger"}),
    ("block_trigger_role_path", """
create role gps_fixture_trigger nologin;
grant execute on function private.revoke_gps_on_block() to gps_fixture_trigger;
grant gps_fixture_trigger to authenticated with inherit false, set true;
""", {"block_trigger"}),
    ("block_trigger_extra_binding", """
create table public.gps_fixture_other_blocks(blocker_id uuid,blocked_id uuid);
create trigger gps_fixture_other after insert on public.gps_fixture_other_blocks
for each row execute function private.revoke_gps_on_block();
alter table public.gps_fixture_other_blocks disable trigger gps_fixture_other;
""", {"block_trigger"}),
    ("base_write_rewrite", "create rule gps_fixture_no_delete as on delete to public.live_location_shares do instead nothing;", {"table_contract"}),
    ("base_write_trigger", """
create function public.gps_fixture_no_delete() returns trigger language plpgsql as 'begin return null; end;';
create trigger gps_fixture_no_delete before delete on public.live_location_shares
for each row execute function public.gps_fixture_no_delete();
""", {"table_contract"}),
    ("missing_rpc_schema_usage", "revoke usage on schema private from authenticated;", {"gps_rpc_acl"}),
    ("wrong_rpc_owner", """
create role gps_fixture_owner nologin;
alter function private.start_live_location(uuid,integer) owner to gps_fixture_owner;
""", {"gps_rpc_acl"}),
    ("wrong_trigger_owner", """
create role gps_fixture_owner nologin;
alter function private.revoke_gps_on_block() owner to gps_fixture_owner;
""", {"block_trigger"}),
    ("wrong_event", """
drop trigger revoke_gps_on_block on public.user_blocks;
create trigger revoke_gps_on_block after insert on public.user_blocks
for each row execute function private.revoke_gps_on_block();
""", {"block_trigger"}),
    ("conditional_trigger", """
drop trigger revoke_gps_on_block on public.user_blocks;
create trigger revoke_gps_on_block after insert or update of blocker_id,blocked_id
on public.user_blocks for each row when (new.blocker_id=new.blocked_id)
execute function private.revoke_gps_on_block();
""", {"block_trigger"}),
    ("disabled_trigger", "alter table public.user_blocks disable trigger revoke_gps_on_block;", {"block_trigger"}),
    ("old_recovery_rpc", """
create or replace function private.my_active_live_locations()
returns table(share_id uuid, recipient_id uuid, expires_at timestamptz, updated_at timestamptz)
language sql stable security definer set search_path = '' as $old_recovery$
 select s.id,s.recipient_id,s.expires_at,s.updated_at from public.live_location_shares s
 where s.sender_id=auth.uid() and s.stopped_at is null and s.expires_at>now()
 order by s.started_at desc limit 30
$old_recovery$;
""", {"reviewed_rpc_revision"}),
    ("changed_public_read_wrapper", """
create or replace function public.read_live_location(share uuid)
returns table(latitude double precision, longitude double precision, accuracy_m double precision, updated_at timestamptz, expires_at timestamptz)
language sql set search_path = '' as $changed$
 select * from private.read_live_location(share) where false
$changed$;
""", {"reviewed_rpc_revision"}),
    ("changed_purge_body", """
create or replace function private.purge_expired_live_locations()
returns integer language plpgsql set search_path = '' as $changed$
begin return 0; end
$changed$;
""", {"reviewed_rpc_revision"}),
    ("duplicate_cron_start", """
update cron.job_run_details set start_time=now() where start_time=now()-interval '5 minutes';
""", {"cron_recent_runs"}),
    ("compressed_cron_history", """
update cron.job_run_details set start_time=now()-(now()-start_time)*0.8;
""", {"cron_recent_runs"}),
    ("unknown_cron_status", """
update cron.job_run_details set status=null where start_time=(select max(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("missing_cron_start", """
update cron.job_run_details set start_time=null where start_time=(select max(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("missing_cron_end", """
update cron.job_run_details set end_time=null where start_time=(select max(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("cron_end_before_start", """
update cron.job_run_details set end_time=start_time-interval '1 second' where start_time=(select max(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("future_cron_end", """
update cron.job_run_details set end_time=now()+interval '2 minutes' where start_time=(select max(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("infinite_cron_end", """
update cron.job_run_details set end_time='infinity' where start_time=(select max(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("infinite_cron_start", """
update cron.job_run_details set start_time='infinity' where start_time=(select max(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("negative_infinite_cron_start", """
update cron.job_run_details set start_time='-infinity' where start_time=(select min(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("missing_cron_interval", """
update cron.job_run_details set start_time=start_time-interval '5 minutes'
where start_time<=now()-interval '15 minutes';
""", {"cron_recent_runs"}),
    ("future_cron", """
update cron.job_run_details set start_time=now()+interval '2 minutes'
where start_time=(select max(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("cron_overlap", """
update cron.job_run_details set end_time=start_time+interval '4 minutes 30 seconds'
where start_time=now()-interval '10 minutes';
update cron.job_run_details set start_time=now()-interval '6 minutes',end_time=now()-interval '6 minutes'
where start_time=now()-interval '5 minutes';
""", {"cron_recent_runs"}),
    ("cron_purge_too_slow", """
update cron.job_run_details set end_time=start_time+interval '5 minutes'
where start_time=now()-interval '5 minutes';
""", {"cron_recent_runs"}),
    ("cron_role_with_permissions", """
create role gps_fixture_purge login bypassrls;
grant usage on schema private to gps_fixture_purge;
grant execute on function private.purge_expired_live_locations() to gps_fixture_purge;
grant select,delete on public.live_location_shares to gps_fixture_purge;
update cron.job set username='gps_fixture_purge';
update cron.job_run_details set username='gps_fixture_purge';
""", set()),
    ("cron_role_cannot_login", """
create role gps_fixture_purge nologin bypassrls;
grant usage on schema private to gps_fixture_purge;
grant execute on function private.purge_expired_live_locations() to gps_fixture_purge;
grant select,delete on public.live_location_shares to gps_fixture_purge;
update cron.job set username='gps_fixture_purge';
update cron.job_run_details set username='gps_fixture_purge';
""", {"cron_configuration"}),
    ("wrong_cron_database", """
update cron.job set database='different_database';
update cron.job_run_details set database='different_database';
""", {"cron_configuration"}),
    ("cron_role_without_permissions", """
create role gps_fixture_purge login;
update cron.job set username='gps_fixture_purge';
update cron.job_run_details set username='gps_fixture_purge';
""", {"cron_configuration"}),
    ("cron_role_filtered_by_rls", """
create role gps_fixture_purge login;
grant usage on schema private to gps_fixture_purge;
grant execute on function private.purge_expired_live_locations() to gps_fixture_purge;
grant select,delete on public.live_location_shares to gps_fixture_purge;
update cron.job set username='gps_fixture_purge';
update cron.job_run_details set username='gps_fixture_purge';
""", {"cron_configuration"}),
    ("stale_cron_identity", """
update cron.job_run_details set command='select 1;' where start_time=(select max(start_time) from cron.job_run_details);
""", {"cron_recent_runs"}),
    ("owner_view", """
create view public.gps_fixture_view as select latitude from public.live_location_shares;
grant select on public.gps_fixture_view to authenticated;
""", {"no_gps_views"}),
    ("materialized_view", """
create materialized view public.gps_fixture_cache as select latitude from public.live_location_shares with no data;
""", {"no_gps_views"}),
    ("gps_publication", "create publication gps_fixture_publication for table public.live_location_shares;", {"no_gps_publication"}),
    ("all_tables_publication", "create publication gps_fixture_publication for all tables;", {"no_gps_publication"}),
    ("schema_publication", "create publication gps_fixture_publication for tables in schema public;", {"no_gps_publication"}),
    ("authority_block_suppressed_insert", """
create function public.gps_fixture_skip_block() returns trigger language plpgsql as 'begin return null; end;';
create trigger gps_fixture_skip_block before insert on public.user_blocks
for each row execute function public.gps_fixture_skip_block();
""", {"gps_authority_boundary"}),
    ("authority_block_disabled_extra_hook", """
create function public.gps_fixture_skip_block() returns trigger language plpgsql as 'begin return null; end;';
create trigger gps_fixture_skip_block before insert on public.user_blocks
for each row execute function public.gps_fixture_skip_block();
alter table public.user_blocks disable trigger gps_fixture_skip_block;
""", {"gps_authority_boundary"}),
    ("authority_block_rewrite", "create rule gps_fixture_no_block as on insert to public.user_blocks do instead nothing;", {"gps_authority_boundary"}),
    ("authority_premium_extra_hook", """
create function public.gps_fixture_entitlement_hook() returns trigger language plpgsql as 'begin return new; end;';
create trigger gps_fixture_entitlement_hook before update on public.premium_entitlements
for each row execute function public.gps_fixture_entitlement_hook();
""", {"gps_authority_boundary"}),
    ("authority_premium_rewrite", "create rule gps_fixture_no_entitlement as on insert to public.premium_entitlements do instead nothing;", {"gps_authority_boundary"}),
    ("authority_block_truncate", "grant truncate on public.user_blocks to authenticated;", {"gps_authority_boundary"}),
    ("authority_block_trigger_indirect", """
create role gps_fixture_block_admin nologin;
grant trigger on public.user_blocks to gps_fixture_block_admin;
grant gps_fixture_block_admin to anon with inherit false, set true;
""", {"gps_authority_boundary"}),
    ("authority_block_column_update", "grant update(blocker_id) on public.user_blocks to authenticated;", {"gps_authority_boundary"}),
    ("authority_block_rls_disabled", "alter table public.user_blocks disable row level security;", {"gps_authority_boundary"}),
    ("authority_block_delete_policy", "alter policy \"Unblock users\" on public.user_blocks using (true);", {"gps_authority_boundary"}),
    ("authority_block_extra_all_policy", "create policy gps_fixture_extra on public.user_blocks for all to authenticated using (true);", {"gps_authority_boundary"}),
    ("authority_premium_insert", "grant insert(user_id,valid_until) on public.premium_entitlements to authenticated;", {"gps_authority_boundary"}),
    ("authority_premium_update_indirect", """
create role gps_fixture_entitlement_admin nologin;
grant update(valid_until) on public.premium_entitlements to gps_fixture_entitlement_admin;
grant gps_fixture_entitlement_admin to authenticated with inherit false, set true;
""", {"gps_authority_boundary"}),
    ("authority_premium_delete", "grant delete on public.premium_entitlements to anon;", {"gps_authority_boundary"}),
    ("authority_premium_rls_disabled", "alter table public.premium_entitlements disable row level security;", {"gps_authority_boundary"}),
    ("app_replication_set_direct", "grant set on parameter session_replication_role to authenticated;", {"app_role_boundary"}),
    ("app_replication_set_indirect", """
create role gps_fixture_replica nologin;
grant set on parameter session_replication_role to gps_fixture_replica;
grant gps_fixture_replica to anon with inherit false, set true;
""", {"app_role_boundary"}),
    ("app_replication_replica_mode", "set local session_replication_role='replica';", {"app_role_boundary"}),
    ("app_replication_local_mode", "set local session_replication_role='local';", set()),
    ("app_bypassrls", "alter role authenticated bypassrls;", {"app_role_boundary", "gps_authority_boundary"}),
    ("anon_createrole", "alter role anon createrole;", {"app_role_boundary", "gps_authority_boundary"}),
    ("indirect_privileged_membership", """
create role gps_fixture_privileged nologin bypassrls;
create role gps_fixture_intermediate nologin noinherit;
grant gps_fixture_privileged to gps_fixture_intermediate;
grant gps_fixture_intermediate to authenticated;
""", {"app_role_boundary", "gps_authority_boundary"}),
    ("noninherited_gps_table_access", """
create role gps_fixture_reader nologin;
grant select on public.live_location_shares to gps_fixture_reader;
grant gps_fixture_reader to authenticated with inherit false, set true;
""", {"app_role_boundary"}),
    ("noninherited_gps_column_access", """
create role gps_fixture_reader nologin;
grant select(latitude) on public.live_location_shares to gps_fixture_reader;
grant gps_fixture_reader to anon with inherit false, set true;
""", {"app_role_boundary"}),
    ("noninherited_gps_purge_access", """
create role gps_fixture_maintenance nologin;
grant usage on schema private to gps_fixture_maintenance;
grant execute on function private.purge_expired_live_locations() to gps_fixture_maintenance;
grant gps_fixture_maintenance to authenticated with inherit false, set true;
""", {"app_role_boundary"}),
    ("ordinary_role_membership", """
create role gps_fixture_unprivileged nologin;
grant gps_fixture_unprivileged to authenticated;
""", set()),
    ("column_grant", "grant select(latitude) on public.live_location_shares to authenticated;", {"table_acl"}),
    ("direct_table_drift", """
grant select,insert,delete on public.live_location_shares to authenticated;
grant update(latitude,longitude,accuracy_m,updated_at,stopped_at) on public.live_location_shares to authenticated;
""", {"table_acl"}),
    ("stale_cron", "update cron.job_run_details set start_time=start_time-interval '1 hour';", {"cron_recent_runs"}),
    ("failed_cron", "update cron.job_run_details set status='failed' where start_time=(select max(start_time) from cron.job_run_details);", {"cron_recent_runs"}),
]
if sys.argv[1:] not in ([], ["--precision"]):
    raise SystemExit("Unknown release check mode")
precision = sys.argv[1:] == ["--precision"]
if precision:
    setup += "\nset local zazimo.gps_release_phase='precision';\n"
    cases = [
        ("precision_baseline", "", set()),
        *[case for case in cases if case[0].startswith(("legacy_rpc_", "app_replication_", "authority_")) or case[0]=="legacy_wrapper_owner_drift" or case[0] in ("block_trigger_role_path", "block_trigger_extra_binding")],
        ("precision_legacy_gate_cannot_pass", "set local zazimo.gps_release_phase='base';", {"gps_rpc_acl", "reviewed_rpc_revision", "table_contract"}),
        ("precision_wrong_phase", "set local zazimo.gps_release_phase='typo';", {"gps_rpc_acl", "reviewed_rpc_revision", "precision_schema", "table_contract"}),
        ("precision_unreviewed_gps_column", "alter table public.live_location_shares add column old_latitude double precision;", {"table_contract"}),
        ("precision_wrong_default", "alter table public.live_location_shares alter column precision_mode set default 'precise';", {"precision_schema"}),
        ("precision_missing_constraint", "alter table public.live_location_shares drop constraint live_location_precision_mode_check;", {"precision_schema"}),
        ("precision_unvalidated_revision", "alter table public.live_location_shares drop constraint live_location_precision_revision_check; alter table public.live_location_shares add constraint live_location_precision_revision_check check (precision_revision>=0) not valid;", {"precision_schema"}),
        ("precision_anon_role_path", "create role gps_fixture_precision nologin; grant execute on function public.read_live_location_v2(uuid) to gps_fixture_precision; grant gps_fixture_precision to anon with inherit false, set true;", {"precision_rpc_boundary","gps_rpc_acl"}),
        ("precision_quantizer_role_path", "create role gps_fixture_precision nologin; grant execute on function private.approximate_location_1km(double precision,double precision) to gps_fixture_precision; grant gps_fixture_precision to authenticated with inherit false, set true;", {"precision_rpc_boundary"}),
        ("precision_writer_role_path", "create role gps_fixture_precision nologin; grant execute on function private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint) to gps_fixture_precision; grant gps_fixture_precision to authenticated with inherit false, set true;", {"precision_rpc_boundary"}),
        ("precision_writer_direct_grant", "grant execute on function private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint) to authenticated;", {"precision_rpc_boundary"}),
        ("precision_writer_definer", "alter function private.write_live_location_fix(uuid,double precision,double precision,double precision,bigint) security definer;", {"precision_rpc_boundary"}),
        ("precision_writer_body_drift", """
create or replace function private.write_live_location_fix(share uuid,lat double precision,lon double precision,accuracy double precision,expected_revision bigint)
returns boolean language plpgsql security invoker set search_path='' as $fixture$begin return true; end$fixture$;
""", {"reviewed_rpc_revision"}),
        ("precision_delegation", "grant execute on function public.set_live_location_precision(uuid,boolean,bigint) to authenticated with grant option;", {"precision_rpc_boundary","gps_rpc_acl"}),
        ("precision_immutable_read", "alter function public.read_live_location_v2(uuid) immutable;", {"gps_rpc_acl"}),
        ("precision_exact_fix_disguised", "update public.live_location_shares set latitude=48.137154,longitude=11.576124,accuracy_m=1000,updated_at=started_at where id='00000000-0000-4000-8000-000000000013';", {"precision_stored_fixes"}),
        ("precision_valid_grid", "update public.live_location_shares s set latitude=q.latitude,longitude=q.longitude,accuracy_m=1000,updated_at=started_at from private.approximate_location_1km(48.137154,11.576124) q where s.id='00000000-0000-4000-8000-000000000013';", set()),
        ("precision_missing_empty_fix_time_check", "alter table public.live_location_shares drop constraint live_location_precision_empty_fix_time_check;", {"precision_schema"}),
        ("precision_timestamp_only_active_fix", """
alter table public.live_location_shares drop constraint live_location_precision_empty_fix_time_check;
update public.live_location_shares set latitude=null,longitude=null,accuracy_m=null,updated_at=started_at
 where id='00000000-0000-4000-8000-000000000013';
""", {"precision_schema","precision_stored_fixes"}),
        ("precision_timestamp_only_stopped_fix", """
update public.live_location_shares set latitude=null,longitude=null,accuracy_m=null,updated_at=started_at,stopped_at=now()
 where id='00000000-0000-4000-8000-000000000013';
""", set()),
        ("precision_missing_consent_check", "alter table public.live_location_shares drop constraint live_location_precision_consent_check;", {"precision_schema"}),
        ("precision_unvalidated_consent", """
alter table public.live_location_shares drop constraint live_location_precision_consent_check;
alter table public.live_location_shares add constraint live_location_precision_consent_check
 check (precision_mode <> 'precise' or precision_revision > 0) not valid;
""", {"precision_schema"}),
        ("precision_weakened_consent", """
alter table public.live_location_shares drop constraint live_location_precision_consent_check;
alter table public.live_location_shares add constraint live_location_precision_consent_check
 check (precision_mode <> 'precise' or precision_revision >= 0);
""", {"precision_schema"}),
        # Simulate both a missing constraint and a bad pre-existing row. The
        # independent data audit must still catch the impossible consent state.
        ("precision_zero_consent", """
alter table public.live_location_shares drop constraint live_location_precision_consent_check;
update public.live_location_shares set precision_mode='precise',precision_revision=0
 where id='00000000-0000-4000-8000-000000000013';
""", {"precision_schema","precision_stored_fixes"}),
        ("precision_rewrite", "create rule gps_fixture_no_delete as on delete to public.live_location_shares do instead nothing;", {"precision_write_paths"}),
        ("precision_write_trigger", """
create function public.gps_fixture_no_delete() returns trigger language plpgsql as 'begin return null; end;';
create trigger gps_fixture_no_delete before delete on public.live_location_shares
for each row execute function public.gps_fixture_no_delete();
""", {"precision_write_paths"}),
        ("precision_legacy_body_drift", """
create or replace function private.update_live_location(share uuid,lat double precision,lon double precision,accuracy double precision default null)
returns boolean language sql security definer set search_path='' as $$select true$$;
""", {"reviewed_rpc_revision"}),
        ("precision_base_cron_drift", "update cron.job set active=false;", {"cron_configuration"}),
    ]
for name, mutation, expected in cases:
    result = subprocess.run(
        ["psql", "-X", "-qAt", "-F", "|", "-v", "ON_ERROR_STOP=1"],
        input=setup + mutation + "\n" + gate + "\nrollback;\n",
        text=True, capture_output=True,
    )
    if result.returncode:
        raise AssertionError(f"{name}: psql failed: {result.stderr}")
    rows = [line.split("|", 2) for line in result.stdout.splitlines() if "|" in line]
    expected_count = 21 if precision and name not in ("precision_legacy_gate_cannot_pass", "precision_wrong_phase") else (18 if name == "precision_wrong_phase" else 17)
    if len(rows) != expected_count or any(len(row) != 3 or row[1] not in ("t", "f") for row in rows):
        raise AssertionError(f"{name}: unexpected gate output: {result.stdout}")
    failed = {row[0] for row in rows if row[1] == "f"}
    if failed != expected:
        raise AssertionError(f"{name}: expected {expected}, got {failed}: {result.stdout}")
    print(f"PASS: {name}")
