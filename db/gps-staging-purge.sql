-- GPS privacy housekeeping for the isolated staging project only.
set local lock_timeout = '2s';
set local statement_timeout = '15s';
do $guard$
begin
 if current_database()<>'postgres' or current_user<>'postgres'
    or not exists(select from supabase_migrations.schema_migrations
      where version='20261223082908' and name='staging_gps_precision_and_block_revocation')
    or to_regclass('public.direct_messages') is not null or to_regnamespace('cron') is not null
    or exists(select from auth.users) or exists(select from public.live_location_shares)
    or exists(select from private.event_chat_photo_writer)
    or not exists(select from pg_proc where oid='private.purge_expired_live_locations()'::regprocedure
      and md5(prosrc)='1d79d7dff4b2d7cbe8f1ee1c2b0cd808' and not prosecdef
      and not has_function_privilege('authenticated',oid,'EXECUTE')
      and not has_function_privilege('anon',oid,'EXECUTE'))
 then raise exception 'Unexpected staging or maintenance configuration'; end if;
end $guard$;
create extension pg_cron;
do $job$
begin
 if exists(select from cron.job where jobname='zazimo-purge-live-location')
 then raise exception 'Do not replace an existing job'; end if;
 perform cron.schedule('zazimo-purge-live-location','*/5 * * * *','select private.purge_expired_live_locations();');
 if not exists(select from cron.job where jobname='zazimo-purge-live-location' and active
    and username=current_user and database=current_database() and schedule='*/5 * * * *'
    and command='select private.purge_expired_live_locations();')
 then raise exception 'GPS scheduler configuration did not match'; end if;
end $job$;
