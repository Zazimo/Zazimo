-- Staging-only add-on to event_cover_photos.sql; never apply to production until the
-- validated Edge gateway, client, real Storage API and resource benchmarks pass.
begin;
-- Fail atomically rather than wait indefinitely on a busy staging schema.
set local lock_timeout = '3s';
set local statement_timeout = '30s';
-- Only the server gateway may write bytes. The base draft's owner INSERT policy
-- is deliberately overridden by these restrictive policies for this bucket only.
create policy event_cover_gateway_upload_only on storage.objects as restrictive
  for insert to anon,authenticated with check (bucket_id<>'event-cover-photos');
create policy event_cover_gateway_no_overwrite on storage.objects as restrictive
  for update to anon,authenticated using (bucket_id<>'event-cover-photos')
  with check (bucket_id<>'event-cover-photos');

-- Per-account counters, no image data, IP addresses, or activity details.
-- A burst of 5 attempts/15 minutes and 20 attempts/24 hours. An attempt counts
-- even if decoding or Storage later fails; this bounds expensive work.
create table private.event_cover_upload_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  burst_started_at timestamptz not null,
  burst_count integer not null check (burst_count between 1 and 5),
  day_started_at timestamptz not null,
  day_count integer not null check (day_count between 1 and 20)
);
alter table private.event_cover_upload_limits enable row level security;
revoke all on private.event_cover_upload_limits from public,anon,authenticated,service_role;

create function public.reserve_event_cover_upload(p_user_id uuid,p_event_id uuid)
returns text language plpgsql security definer set search_path='' as $$
declare
  t timestamptz;
  created boolean;
  candidate text;
begin
  -- Only callable by the service-role gateway, which obtains p_user_id from
  -- Supabase Auth's verified user response, never from a client-supplied ID.
  if not exists(select 1 from public.events e where e.id=p_event_id
      and e.organizer_id=p_user_id and e.group_id is null) then return null; end if;
  -- Serialize the quota decision before sampling the wall clock.
  -- A unique/row-lock wait must not backdate a newly opened window.
  insert into private.event_cover_upload_limits(user_id,burst_started_at,burst_count,day_started_at,day_count)
  values(p_user_id,clock_timestamp(),1,clock_timestamp(),1)
  on conflict(user_id) do nothing returning true into created;
  perform 1 from private.event_cover_upload_limits q
    where q.user_id=p_user_id for update;
  if not found then return null; end if;
  t:=clock_timestamp();
  update private.event_cover_upload_limits as q set
    burst_started_at=case when coalesce(created,false) or q.burst_started_at<=t-interval '15 minutes' then t else q.burst_started_at end,
    burst_count=case when coalesce(created,false) or q.burst_started_at<=t-interval '15 minutes' then 1 else q.burst_count+1 end,
    day_started_at=case when coalesce(created,false) or q.day_started_at<=t-interval '24 hours' then t else q.day_started_at end,
    day_count=case when coalesce(created,false) or q.day_started_at<=t-interval '24 hours' then 1 else q.day_count+1 end
  where q.user_id=p_user_id and
    (coalesce(created,false) or q.burst_started_at<=t-interval '15 minutes' or q.burst_count<5)
    and (coalesce(created,false) or q.day_started_at<=t-interval '24 hours' or q.day_count<20);
  if not found then return null; end if;
  -- A quota-row wait may have outlived the initial ownership/scope check.
  -- Revalidate the actual event row after that wait. FOR SHARE prevents
  -- ownership or scope changes until this reservation transaction ends and
  -- rejects a changed row under transaction-wide snapshots. As before, an
  -- attempt already reserved is consumed even if no upload path is returned.
  -- The separate publication check remains mandatory after Storage upload.
  perform 1 from public.events e where e.id=p_event_id
      and e.organizer_id=p_user_id and e.group_id is null
      for share;
  if not found then return null; end if;
  -- Generate the path on the server. Never accept a client-selected storage
  -- name or reuse a retired path. Storage also refuses duplicate objects.
  for attempt in 1..3 loop
    candidate:=p_event_id::text||'/'||gen_random_uuid()::text||'.jpg';
    if not exists(select 1 from private.event_cover_path_state s where s.object_path=candidate)
       and not exists(select 1 from storage.objects o where o.bucket_id='event-cover-photos' and o.name=candidate) then
      return candidate;
    end if;
  end loop;
  return null;
end $$;
revoke all on function public.reserve_event_cover_upload(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.reserve_event_cover_upload(uuid,uuid) to service_role;
commit;
