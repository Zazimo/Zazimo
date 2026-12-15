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
