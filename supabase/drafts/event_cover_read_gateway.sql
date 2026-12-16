-- DRAFT ONLY. Apply after the stacked cover and upload gateway migrations.
-- Ordinary viewers must use the read gateway: Storage SELECT also permits
-- direct signed URL creation with a caller-chosen expiry.
-- Owners retain direct access to their own bytes for retirement/deletion;
-- their ability to distribute their own original image is not revocable.
begin;
-- Fail atomically rather than wait indefinitely on a busy staging schema.
set local lock_timeout = '3s';
set local statement_timeout = '30s';
create policy event_cover_viewer_read_gateway on storage.objects as restrictive
  for select to authenticated using (
    bucket_id <> 'event-cover-photos' or exists (
      select 1 from public.events e
      where e.id::text = (storage.foldername(objects.name))[1]
        and e.group_id is null
        and e.organizer_id = (select auth.uid())
    )
  );
-- Guests have no events-table grant; keep their restrictive expression independent.
create policy event_cover_guest_read_denied on storage.objects as restrictive
  for select to anon using (bucket_id <> 'event-cover-photos');
-- Bound expensive service-role signing requests across Edge workers. One row
-- per verified account; no event IDs, IP addresses, or image data retained.
-- Fixed 60-second window anchored at first attempt, not a sliding window.
create table private.event_cover_read_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  window_started_at timestamptz not null,
  attempt_count integer not null check (attempt_count between 1 and 120)
);
alter table private.event_cover_read_limits enable row level security;
revoke all on private.event_cover_read_limits from public,anon,authenticated,service_role;

create function public.reserve_event_cover_read(p_user_id uuid)
returns boolean language plpgsql security definer set search_path='' as $quota$
declare
  t timestamptz:=clock_timestamp();
  accepted boolean;
begin
  if p_user_id is null then return false; end if;
  insert into private.event_cover_read_limits as q(user_id,window_started_at,attempt_count)
    values(p_user_id,t,1)
  on conflict(user_id) do update set
    window_started_at=case when q.window_started_at<=t-interval '60 seconds'
      then t else q.window_started_at end,
    attempt_count=case when q.window_started_at<=t-interval '60 seconds'
      then 1 else q.attempt_count+1 end
  where q.window_started_at<=t-interval '60 seconds' or q.attempt_count<120
  returning true into accepted;
  return coalesce(accepted,false);
end $quota$;
revoke all on function public.reserve_event_cover_read(uuid) from public,anon,authenticated,service_role;
grant execute on function public.reserve_event_cover_read(uuid) to service_role;
commit;
