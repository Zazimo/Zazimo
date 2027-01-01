-- Aggregate-only follow-up on dedicated staging. This supplements the full
-- precision release check. It never authenticates, schedules or changes data.
with stage as (
 select count(*)=2 as installed
 from supabase_migrations.schema_migrations
 where (version,name) in (
   ('20261223082908','staging_gps_precision_and_block_revocation'),
   ('20261223083029','staging_gps_purge_every_five_minutes'))
), recent as (
 select d.status,d.start_time,d.end_time,
    d.username=j.username and d.database=j.database and trim(d.command)=trim(j.command) as matched
 from cron.job j join cron.job_run_details d using(jobid)
 where j.jobname='zazimo-purge-live-location' and j.active
   and j.schedule='*/5 * * * *' and j.database=current_database()
   and trim(j.command)='select private.purge_expired_live_locations();'
 order by d.start_time desc limit 8
)
select stage.installed,
 (select count(*) from auth.users) as auth_users,
 (select count(*) from public.profiles) as profiles,
 (select count(*) from public.premium_entitlements) as entitlements,
 (select count(*) from public.user_blocks) as gps_blocks,
 (select count(*) from public.live_location_shares) as shares,
 (select count(*) from private.chat_blocks) as chat_blocks,
 not exists(select from private.event_chat_photo_writer) as photo_upload_paused,
 (select count(*) from recent) as observed,
 (select count(*) from recent where status='succeeded' and matched and end_time is not null) as completed_ok,
 (select max(end_time) from recent where status='succeeded' and matched) as latest_success
from stage;
