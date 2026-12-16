#!/usr/bin/env bash
# Concurrent publication/retirement assertions on the disposable local fixture.
set -euo pipefail
cid="$1"
sql() { docker exec -i -e "PGAPPNAME=$1" "$cid" psql -X -qAt -U postgres -d zazimo_cover_ci --set ON_ERROR_STOP=1; }
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
[[ "$(printf 'select current_database();\n' | sql cover-race-control)" == zazimo_cover_ci ]]
sql cover-race-control <<'SQL'
insert into public.events values
 ('10000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001',null),
 ('10000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000001',null);
insert into storage.objects(bucket_id,name,created_at) values
 ('event-cover-photos','10000000-0000-4000-8000-000000000011/aaaaaaaa-0000-4000-8000-000000000011.jpg',now()-interval '48 hours'),
 ('event-cover-photos','10000000-0000-4000-8000-000000000012/aaaaaaaa-0000-4000-8000-000000000012.jpg',now()-interval '48 hours');
-- Exclude race 2 from the first claim until explicitly aged.
update storage.objects set created_at=now() where name like '10000000-0000-4000-8000-000000000012/%';
SQL
wait_for() {
 local name="$1" condition="$2"
 for _ in $(seq 1 50); do
  if [[ "$(printf "select exists(select 1 from pg_stat_activity where application_name='%s' and (%s));\n" "$name" "$condition" | sql cover-race-control)" == t ]]; then return 0; fi
  sleep .1
 done
 echo "Expected concurrent database wait not observed: $name" >&2
 cat "$scratch"/*.log >&2 || true
 return 1
}
finish() {
 local pid="$1" log="$2"
 if ! wait "$pid"; then cat "$log" >&2; return 1; fi
}
# Publisher inserts the unique lifecycle key first, while claim sees an old
# orphan in its snapshot. The claim must wait, then skip the published path.
sql cover-race-publisher >"$scratch/publisher.log" 2>&1 <<'SQL' &
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
insert into public.event_cover_photos(event_id,object_path)
values ('10000000-0000-4000-8000-000000000011','10000000-0000-4000-8000-000000000011/aaaaaaaa-0000-4000-8000-000000000011.jpg');
select pg_sleep(10);
commit;
SQL
publisher=$!
wait_for cover-race-publisher "wait_event='PgSleep'"
sql cover-race-claim-loser >"$scratch/claim-loser.log" 2>&1 <<'SQL' &
set role service_role;
do $race$ begin
 if exists(select 1 from public.claim_event_cover_cleanup(100) where path='10000000-0000-4000-8000-000000000011/aaaaaaaa-0000-4000-8000-000000000011.jpg') then
  raise exception 'Concurrent claim retired a published object';
 end if;
end $race$;
SQL
claim_loser=$!
wait_for cover-race-claim-loser "wait_event_type='Lock'"
finish "$publisher" "$scratch/publisher.log"
finish "$claim_loser" "$scratch/claim-loser.log"
# Now the claim inserts the terminal lifecycle key first. Publication must
# wait for that transaction, then fail atomically without a metadata row.
sql cover-race-control <<'SQL'
update storage.objects set created_at=now()-interval '48 hours' where name like '10000000-0000-4000-8000-000000000012/%';
SQL
sql cover-race-claim-winner >"$scratch/claim-winner.log" 2>&1 <<'SQL' &
begin;
set local role service_role;
do $race$ begin
 if not exists(select 1 from public.claim_event_cover_cleanup(100) where path='10000000-0000-4000-8000-000000000012/aaaaaaaa-0000-4000-8000-000000000012.jpg') then
  raise exception 'Expected aged orphan to be claimed';
 end if;
end $race$;
select pg_sleep(10);
commit;
SQL
claim_winner=$!
wait_for cover-race-claim-winner "wait_event='PgSleep'"
sql cover-race-publish-loser >"$scratch/publish-loser.log" 2>&1 <<'SQL' &
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $race$ begin
 begin
  insert into public.event_cover_photos(event_id,object_path)
  values ('10000000-0000-4000-8000-000000000012','10000000-0000-4000-8000-000000000012/aaaaaaaa-0000-4000-8000-000000000012.jpg');
  raise exception 'Concurrent publication accepted a retired object';
 exception when check_violation then null;
 end;
 if exists(select 1 from public.event_cover_photos where event_id='10000000-0000-4000-8000-000000000012') then
  raise exception 'Failed publication left metadata';
 end if;
end $race$;
SQL
publish_loser=$!
wait_for cover-race-publish-loser "wait_event_type='Lock'"
finish "$claim_winner" "$scratch/claim-winner.log"
finish "$publish_loser" "$scratch/publish-loser.log"
sql cover-race-control <<'SQL'
do $race$ begin
 if not exists(select 1 from private.event_cover_lifecycle where object_path like '10000000-0000-4000-8000-000000000011/%' and state='published') or
    not exists(select 1 from private.event_cover_lifecycle where object_path like '10000000-0000-4000-8000-000000000012/%' and state='retired') then
  raise exception 'Unexpected final lifecycle state';
 end if;
end $race$;
select 'Both concurrent event cover transitions passed';
SQL
