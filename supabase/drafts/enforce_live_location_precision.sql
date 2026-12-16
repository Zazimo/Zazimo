-- DRAFT ONLY — issue #53. Review and test in a disposable DB before deploying.
-- Requires approximate_location_1km.sql from this branch.
-- Existing active shares are downgraded to approximate and precise coordinates cleared.
begin;
alter table public.live_location_shares
  add column if not exists precision_mode text not null default 'approximate';
alter table public.live_location_shares
  drop constraint if exists live_location_precision_mode_check;
alter table public.live_location_shares
  add constraint live_location_precision_mode_check
  check (precision_mode in ('approximate','precise'));

-- Avoid exposing pre-existing precise coordinates under the new default.
update public.live_location_shares
set latitude=null, longitude=null, accuracy_m=null, updated_at=null
where precision_mode='approximate' and (latitude is not null or longitude is not null);

create or replace function private.set_live_location_precision(share uuid, precise boolean)
returns boolean language plpgsql security definer set search_path=''
as $$
declare changed boolean;
begin
  if auth.uid() is null or share is null or precise is null then return false; end if;
  -- A single row UPDATE serializes against concurrent GPS writes.
  update public.live_location_shares s
  set precision_mode=case when precise then 'precise' else 'approximate' end,
      latitude=null, longitude=null, accuracy_m=null, updated_at=null
  where s.id=share and s.sender_id=auth.uid()
    and s.stopped_at is null and s.expires_at>now()
    and not exists(
      select 1 from public.user_blocks b
      where (b.blocker_id=s.sender_id and b.blocked_id=s.recipient_id)
         or (b.blocker_id=s.recipient_id and b.blocked_id=s.sender_id)
    );
  get diagnostics changed = row_count;
  return changed;
end $$;

create or replace function private.update_live_location(
  share uuid, lat double precision, lon double precision,
  accuracy double precision default null
) returns boolean language plpgsql security definer set search_path=''
as $$
declare s public.live_location_shares%rowtype;
declare a record;
begin
  if auth.uid() is null or lat is null or lon is null
     or not isfinite(lat) or not isfinite(lon)
     or lat not between -90 and 90 or lon not between -180 and 180
     or (accuracy is not null and (not isfinite(accuracy) or accuracy<0 or accuracy>100000))
  then raise exception 'Invalid location'; end if;
  select * into s from public.live_location_shares x
  where x.id=share and x.sender_id=auth.uid()
    and x.stopped_at is null and x.expires_at>now()
    and not exists(select 1 from public.user_blocks b
      where (b.blocker_id=x.sender_id and b.blocked_id=x.recipient_id)
         or (b.blocker_id=x.recipient_id and b.blocked_id=x.sender_id))
  for update;
  if not found then return false; end if;
  if s.precision_mode='precise' then
    update public.live_location_shares
      set latitude=lat,longitude=lon,accuracy_m=accuracy,updated_at=now()
      where id=share;
  else
    select * into a from private.approximate_location_1km(lat,lon);
    update public.live_location_shares
      set latitude=a.latitude,longitude=a.longitude,
          accuracy_m=greatest(1000.0,coalesce(accuracy,1000.0)),updated_at=now()
      where id=share;
  end if;
  return true;
end $$;

-- Existing public.update_live_location wrapper continues to call private function.
-- New authenticated RPC; private function retains the authorization check.
create or replace function public.set_live_location_precision(share uuid, precise boolean)
returns boolean language sql set search_path=''
as $$select private.set_live_location_precision(share,precise)$$;
revoke all on function public.set_live_location_precision(uuid,boolean) from public,anon;
grant execute on function public.set_live_location_precision(uuid,boolean) to authenticated;
revoke all on function private.set_live_location_precision(uuid,boolean) from public,anon;
grant execute on function private.set_live_location_precision(uuid,boolean) to authenticated;
commit;

-- Release gate: add explicit opt-in UX; test permissions, mode races, purge and
-- DB read behavior. This script must NOT be merged/deployed on its own.
