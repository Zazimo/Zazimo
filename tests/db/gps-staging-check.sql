-- SQL only. Supply zazimo.gps_test=isolated-staging on a verified empty
-- staging connection. Never issue credentials or contact the Auth API.
begin isolation level read committed;
set local lock_timeout='2s';
set local statement_timeout='15s';
set local search_path=pg_catalog;
do $gps_check$
declare
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
 actor uuid; target uuid; grant_id uuid; ab uuid; ba uuid; fresh uuid;
 duration integer; fix record;
begin
 if current_user<>'postgres' or current_setting('zazimo.gps_test',true) is distinct from 'isolated-staging'
    or to_regclass('public.direct_messages') is not null or to_regclass('public.friendships') is not null
    or to_regclass('private.event_chat_photo_writer') is null
    or current_setting('transaction_isolation')<>'read committed' then
  raise exception 'Isolated staging opt-in and READ COMMITTED required';
 end if;
 -- Exclude concurrent grants and blocks for the duration of this short test.
 lock table public.user_blocks,public.live_location_shares in share row exclusive mode nowait;
 if exists(select from auth.users) or exists(select from public.profiles)
    or exists(select from public.live_location_shares) or exists(select from public.user_blocks)
    or exists(select from public.premium_entitlements) or exists(select from private.event_chat_photo_writer)
    or exists(select from private.chat_blocks)
    or exists(select from pg_trigger where not tgisinternal
        and tgrelid in ('auth.users'::regclass,'public.profiles'::regclass)) then
  raise exception 'Empty staging with no identity hooks required';
 end if;
 insert into auth.users(id) values(a),(b),(outsider);
 insert into public.profiles(id) values(a),(b),(outsider);
 insert into public.premium_entitlements(user_id,valid_until) values(b,now()+interval '1 day');
 if private.chat_photo_limit_for(a) is distinct from 5 or private.chat_photo_limit_for(b) is distinct from 20
    or private.chat_photo_limit_for(outsider) is distinct from 5 then
  raise exception 'Chat limits must follow the correct entitlement';
 end if;

 -- Free and Premium each publish one precise fix before blocking.
 set local role authenticated;
 foreach actor in array array[a,b] loop
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  if current_user<>'authenticated' or auth.uid() is distinct from actor
     or (public.my_daily_quotas()->>'premium')::boolean is distinct from (actor=b) then
   raise exception 'Test identity mismatch';
  end if;
  target:=case when actor=a then b else a end;
  foreach duration in array array[60,240,480,720,1440] loop
   if actor=a then
    begin
     perform public.start_live_location(target,duration);
     raise exception 'Free account received a longer grant';
    exception when raise_exception then
     if sqlerrm<>'Premium required' then raise; end if;
    end;
   else
    grant_id:=public.start_live_location(target,duration);
    if public.stop_live_location(grant_id) is not true then raise exception 'Premium stop failed'; end if;
   end if;
  end loop;
  grant_id:=public.start_live_location(target,15);
  if actor=a then ab:=grant_id; else ba:=grant_id; end if;
  select * into strict fix from public.read_live_location_v2(grant_id);
  if fix.precision_mode is distinct from 'approximate' or fix.precision_revision is distinct from 0
     or fix.latitude is not null or fix.longitude is not null or fix.accuracy_m is not null then
   raise exception 'Expected empty approximate grant';
  end if;
  if public.update_live_location(grant_id,12.345,67.89,3) is not true then raise exception 'Grid write failed'; end if;
  select * into strict fix from public.read_live_location_v2(grant_id);
  if fix.accuracy_m is distinct from 1000 or fix.latitude is null or fix.longitude is null
     or fix.latitude=12.345 or fix.longitude=67.89 then raise exception 'Grid fix missing or exact'; end if;
  if public.set_live_location_precision(grant_id,true,0) is not true then raise exception 'Opt-in failed'; end if;
  if public.update_live_location_v2(grant_id,12.345,67.89,3,1) is not true then raise exception 'Precise write failed'; end if;
 end loop;

 -- Confirm a fresh recipient read immediately before testing the outsider.
 if not exists(select from public.read_live_location_v2(ab) where precision_mode='precise'
       and latitude=12.345 and longitude=67.89 and accuracy_m=3)
    or not exists(select from public.read_live_location(ab) where latitude=12.345 and longitude=67.89)
    or public.set_live_location_precision(ab,false,1) is not false then
  raise exception 'Recipient access or consent mismatch';
 end if;
 perform set_config('request.jwt.claim.sub',outsider::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',outsider,'role','authenticated')::text,true);
 if auth.uid() is distinct from outsider or exists(select from public.read_live_location(ab))
    or exists(select from public.read_live_location_v2(ab)) or exists(select from public.my_active_live_locations())
    or public.update_live_location_v2(ab,1,2,3,1) is not false or public.stop_live_location(ab) is not false then
  raise exception 'Outsider received GPS access';
 end if;

 perform set_config('request.jwt.claim.sub',a::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'role','authenticated')::text,true);
 if public.set_live_location_precision(ab,false,1) is not true then raise exception 'Downgrade failed'; end if;
 if public.update_live_location_v2(ab,12.345,67.89,3,1) is not false then raise exception 'Late fix restored'; end if;
 set local role postgres;
 if not exists(select from public.live_location_shares where id=ab and precision_mode='approximate'
    and precision_revision=2 and latitude is null and longitude is null and accuracy_m is null and updated_at is null)
 then raise exception 'Downgrade retained stored fix'; end if;

 set local role authenticated;
 if public.set_live_location_precision(ab,true,2) is not true then raise exception 'Second opt-in failed'; end if;
 if public.update_live_location_v2(ab,12.345,67.89,3,3) is not true then raise exception 'Second fix failed'; end if;
 if not exists(select from public.read_live_location_v2(ba) where latitude=12.345 and longitude=67.89) then
  raise exception 'Missing reverse fix';
 end if;
 insert into public.user_blocks(blocker_id,blocked_id) values(a,b);
 if not exists(select from public.user_blocks where blocker_id=a and blocked_id=b) then raise exception 'Block missing'; end if;
 set local role postgres;
 if (select count(*) from public.live_location_shares where id in (ab,ba) and stopped_at is not null
     and latitude is null and longitude is null and accuracy_m is null)<>2 then
  raise exception 'Block failed to erase both fixes';
 end if;
 set local role authenticated;
 begin
  perform public.start_live_location(b,15);
  raise exception 'Blocked grant restarted';
 exception when raise_exception then
  if sqlerrm<>'Sharing unavailable' then raise; end if;
 end;
 delete from public.user_blocks where blocker_id=a and blocked_id=b;
 if not found or exists(select from public.read_live_location_v2(ba)) or exists(select from public.read_live_location(ab))
    or exists(select from public.my_active_live_locations()) or public.update_live_location_v2(ab,1,2,3,3) is not false then
  raise exception 'Unblock failed or revived old grant';
 end if;
 fresh:=public.start_live_location(b,15);
 if fresh in (ab,ba) or not exists(select from public.read_live_location_v2(fresh)
    where precision_mode='approximate' and precision_revision=0 and latitude is null and longitude is null)
 then raise exception 'New grant did not reset consent'; end if;
 if public.update_live_location(fresh,12.345,67.89,3) is not true then raise exception 'Fresh grant write failed'; end if;

 -- Simulate time passing only on this transaction's new grant.
 set local role postgres;
 update public.live_location_shares set started_at=started_at-interval '3 minutes',
   updated_at=updated_at-interval '3 minutes',expires_at=expires_at-interval '3 minutes' where id=fresh;
 set local role authenticated;
 if not exists(select from public.read_live_location_v2(fresh) where latitude is null and longitude is null
      and accuracy_m is null and updated_at is not null) then raise exception 'Stale fix was not masked'; end if;
 set local role postgres;
 update public.live_location_shares set started_at=started_at-interval '13 minutes',
   updated_at=updated_at-interval '13 minutes',expires_at=expires_at-interval '13 minutes' where id=fresh;
 set local role authenticated;
 if exists(select from public.read_live_location(fresh)) or exists(select from public.read_live_location_v2(fresh))
    or exists(select from public.my_active_live_locations()) or public.update_live_location(fresh,1,2,3) is not false
 then raise exception 'Expired grant remains usable'; end if;
 set local role postgres;
 if exists(select from private.chat_blocks) or exists(select from private.event_chat_photo_writer)
 then raise exception 'Chat staging changed'; end if;
 if private.purge_expired_live_locations() is distinct from 8 then raise exception 'Expected eight retired grants'; end if;
 update public.premium_entitlements set valid_until=now()-interval '1 minute' where user_id=b;
 if private.chat_photo_limit_for(b) is distinct from 5 then raise exception 'Expired entitlement retained extra slots'; end if;
 if exists(select from public.live_location_shares) or exists(select from public.user_blocks) then
  raise exception 'Unexpected residue before rollback';
 end if;
end $gps_check$;
select 'gps_staging_checks_passed' as result;
rollback;
