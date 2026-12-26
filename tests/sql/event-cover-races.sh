#!/usr/bin/env bash
# Called only by run-event-cover-rls.sh with its disposable container.
set -euo pipefail
cid="$1"
psql_ci() { docker exec -i "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 "$@"; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Two old uploads; neither is published yet.
psql_ci -q <<'SQL'
insert into storage.objects(bucket_id,name,created_at) values
('event-cover-photos','10000000-0000-4000-8000-000000000001/11111111-0000-4000-8000-000000000001.jpg',now()-interval '25 hours'),
('event-cover-photos','10000000-0000-4000-8000-000000000001/22222222-0000-4000-8000-000000000001.jpg',now()-interval '25 hours');
SQL
wait_for_lock() {
 local name="$1" found
 for _ in $(seq 1 50); do
  found="$(psql_ci -Atqc "select exists(select 1 from pg_stat_activity where application_name='$name' and wait_event_type='Lock')")"
  [[ "$found" == t ]] && return 0
  sleep .1
 done
 echo "Expected concurrent row-lock wait not observed" >&2
 return 1
}
start_first() {
 local id="$1" cmd="$2"
 mkfifo "$tmp/$id.in"
 psql_ci -q <"$tmp/$id.in" >"$tmp/$id.log" 2>&1 &
 first_pid=$!
 exec 3>"$tmp/$id.in"
 printf '%s\n' "begin; $cmd select pg_advisory_xact_lock(77123);" >&3
 for _ in $(seq 1 50); do
  [[ "$(psql_ci -Atqc 'select not pg_try_advisory_lock(77123)')" == t ]] && return 0
  sleep .1
 done
 cat "$tmp/$id.log" >&2
 return 1
}
finish_first() {
 printf 'commit;\n\\q\n' >&3
 exec 3>&-
 wait "$first_pid"
}
# Race A: retirement acquires the path row, publication waits and fails after commit.
start_first a "set local role service_role; do \$\$ begin if not public.claim_event_cover_orphan('10000000-0000-4000-8000-000000000001/11111111-0000-4000-8000-000000000001.jpg') then raise exception 'claim failed'; end if; end \$\$;"
docker exec -i -e PGAPPNAME=cover-race-publisher "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 >"$tmp/publish.log" 2>&1 <<'SQL' &
set lock_timeout='20s';
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ begin
  begin
    insert into public.event_cover_photos values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/11111111-0000-4000-8000-000000000001.jpg');
    raise exception 'Publication won after retirement';
  exception when check_violation then null; end;
end $$;
SQL
second_pid=$!
wait_for_lock cover-race-publisher
finish_first
wait "$second_pid" || { cat "$tmp/publish.log" >&2; exit 1; }
# Race B: publication acquires the row, retirement waits then returns false.
start_first b "set local role authenticated; select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true); insert into public.event_cover_photos values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001/22222222-0000-4000-8000-000000000001.jpg');"
docker exec -i -e PGAPPNAME=cover-race-retirer "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 >"$tmp/retire.log" 2>&1 <<'SQL' &
set lock_timeout='20s';
set role service_role;
do $$ begin
 if public.claim_event_cover_orphan('10000000-0000-4000-8000-000000000001/22222222-0000-4000-8000-000000000001.jpg') then raise exception 'Retirement won after publication'; end if;
end $$;
SQL
second_pid=$!
wait_for_lock cover-race-retirer
finish_first
wait "$second_pid" || { cat "$tmp/retire.log" >&2; exit 1; }
psql_ci -q <<'SQL'
do $$ begin
 if not exists(select 1 from public.event_cover_photos where object_path like '%/22222222-%') then raise exception 'Published cover lost'; end if;
 if exists(select 1 from public.event_cover_photos where object_path like '%/11111111-%') then raise exception 'Retired cover published'; end if;
end $$;
SQL
echo 'Both concurrent publication/retirement orderings passed'

# Former owners must not publish or retire after a concurrent owner/scope
# change, even if the outer RLS snapshot saw the old event. Use separate
# paths from the downstream gateway fixtures.
psql_ci -q <<'SQL'
insert into storage.objects(bucket_id,name,created_at) values
('event-cover-photos','10000000-0000-4000-8000-000000000001/d0110000-0000-4000-8000-000000000001.jpg',now()),
('event-cover-photos','10000000-0000-4000-8000-000000000001/d0120000-0000-4000-8000-000000000001.jpg',now());
SQL
check_event_revocation() {
 local label="$1" change="$2" restore="$3"
 start_first "$label" "update public.events set $change where id='10000000-0000-4000-8000-000000000001';"
 docker exec -i -e PGAPPNAME=cover-publish-revoked "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 >"$tmp/$label.publish" 2>&1 <<'SQL' &
set lock_timeout='20s';
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ begin
  begin
    update public.event_cover_photos set object_path='10000000-0000-4000-8000-000000000001/d0110000-0000-4000-8000-000000000001.jpg' where event_id='10000000-0000-4000-8000-000000000001';
    raise exception 'Stale publication unexpectedly completed';
  exception when insufficient_privilege then null;
  end;
end $$;
SQL
 local publisher=$!
 wait_for_lock cover-publish-revoked
 docker exec -i -e PGAPPNAME=cover-retire-revoked "$cid" psql -X -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1 >"$tmp/$label.retire" 2>&1 <<'SQL' &
set lock_timeout='20s';
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ begin
  if public.retire_event_cover('10000000-0000-4000-8000-000000000001/d0120000-0000-4000-8000-000000000001.jpg') then
    raise exception 'Stale retirement unexpectedly completed';
  end if;
end $$;
SQL
 local retirer=$!
 wait_for_lock cover-retire-revoked
 finish_first
 wait "$publisher" || { cat "$tmp/$label.publish" >&2; exit 1; }
 wait "$retirer" || { cat "$tmp/$label.retire" >&2; exit 1; }
 psql_ci -q <<'SQL'
do $$ begin
  if not exists(select 1 from public.event_cover_photos where object_path like '%/22222222-%') or
     exists(select 1 from private.event_cover_path_state where object_path like '%/d0110000-%' or object_path like '%/d0120000-%') then
    raise exception 'Revoked operations changed cover metadata or path registry';
  end if;
end $$;
SQL
 psql_ci -q -c "update public.events set $restore where id='10000000-0000-4000-8000-000000000001';"
 echo "Concurrent $label change denied stale publication and retirement"
}
check_event_revocation ownership "organizer_id='00000000-0000-4000-8000-000000000002'" "organizer_id='00000000-0000-4000-8000-000000000001'"
check_event_revocation scope "group_id='20000000-0000-4000-8000-000000000001'" "group_id=null"
# A valid retry after restoration still works. Roll back so downstream
# fixtures retain the original cover and registry state.
psql_ci -q <<'SQL'
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
update public.event_cover_photos set object_path='10000000-0000-4000-8000-000000000001/d0110000-0000-4000-8000-000000000001.jpg' where event_id='10000000-0000-4000-8000-000000000001';
do $$ begin
  if not public.retire_event_cover('10000000-0000-4000-8000-000000000001/d0120000-0000-4000-8000-000000000001.jpg') then raise exception 'Authorized retirement retry failed'; end if;
end $$;
reset role;
do $$ begin
  if not exists(select 1 from public.event_cover_photos where object_path like '%/d0110000-%') or
     not exists(select 1 from private.event_cover_path_state where object_path like '%/d0120000-%' and state='retired') then
    raise exception 'Authorized publication/retirement retry failed';
  end if;
end $$;
rollback;
delete from storage.objects where bucket_id='event-cover-photos' and (name like '%/d0110000-%' or name like '%/d0120000-%');
SQL
echo 'Authorized publication and retirement retry passed'
