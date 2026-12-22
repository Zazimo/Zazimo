-- Additive follow-up to staging-base.sql in the dedicated test project.
-- Apply in one transaction. No fixture rows, API users or keys are created.
set local lock_timeout = '3s';
set local statement_timeout = '20s';
do $check$
begin
  if to_regclass('private.chat_staging_marker') is null then
    raise exception 'Missing isolated chat staging marker';
  end if;
  if (select scope from private.chat_staging_marker) is distinct from 'activity-chat-v1'
    or to_regprocedure('private.chat_member(uuid)') is null
    or not exists(select from pg_class where oid='public.event_chat_messages'::regclass
      and relrowsecurity) then
    raise exception 'Unexpected staging chat schema';
  end if;
end $check$;

-- PostgREST uses this one relationship for event_chat_messages!inner(author_id).
-- Even an organizer of two events cannot pin a message from the other event.
alter table public.event_chat_messages add constraint event_chat_message_event_key
  unique (event_id,id);
create table public.event_chat_pins (
  event_id uuid primary key,
  message_id uuid not null,
  foreign key (event_id,message_id) references public.event_chat_messages(event_id,id)
    on delete cascade
);
create index chat_pins_by_message on public.event_chat_pins(message_id);
create table public.event_announcement_reads (
  user_id uuid references auth.users(id) on delete cascade,
  message_id uuid references public.event_chat_messages(id) on delete cascade,
  read_at timestamptz not null default now(), primary key(user_id,message_id)
);
create index announcement_reads_by_message on public.event_announcement_reads(message_id);
create table public.event_chat_mutes (
  user_id uuid references auth.users(id) on delete cascade,
  event_id uuid references public.events(id) on delete cascade,
  muted boolean not null default true, primary key(user_id,event_id)
);
create index chat_mutes_by_event on public.event_chat_mutes(event_id);

alter table public.event_chat_pins enable row level security;
alter table public.event_announcement_reads enable row level security;
alter table public.event_chat_mutes enable row level security;
revoke all on public.event_chat_pins,public.event_announcement_reads,public.event_chat_mutes
  from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.event_chat_pins to authenticated;
grant select,insert(user_id,message_id) on public.event_announcement_reads to authenticated;
grant select,insert,update on public.event_chat_mutes to authenticated;

-- Security invoker keeps all three parent policies in force, including blocks.
create function private.can_pin_chat(target_event uuid,target_message uuid)
returns boolean language sql stable security invoker set search_path = '' as $pin$
  select not (select private.account_is_suspended()) and exists (
    select from public.event_chat_messages m join public.events e on e.id=m.event_id
    where m.id=target_message and e.id=target_event and (
      e.organizer_id=(select auth.uid()) or exists (
        select from public.event_coordinators c
        where c.event_id=e.id and c.user_id=(select auth.uid()))))
$pin$;
revoke all on function private.can_pin_chat(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.can_pin_chat(uuid,uuid) to authenticated;
create policy pin_read on public.event_chat_pins for select to authenticated
  using (exists(select from public.event_chat_messages m
    where m.id=event_chat_pins.message_id and m.event_id=event_chat_pins.event_id));
create policy pin_insert on public.event_chat_pins for insert to authenticated
  with check (private.can_pin_chat(event_id,message_id));
create policy pin_update on public.event_chat_pins for update to authenticated
  using (private.can_pin_chat(event_id,message_id))
  with check (private.can_pin_chat(event_id,message_id));
create policy pin_delete on public.event_chat_pins for delete to authenticated
  using (private.can_pin_chat(event_id,message_id));

-- Acknowledgements are private, idempotent and only available for visible pins.
create policy own_announcement_read on public.event_announcement_reads for select to authenticated
  using (user_id=(select auth.uid()) and exists(select from public.event_chat_pins p
    where p.message_id=event_announcement_reads.message_id));
create policy acknowledge_visible_pin on public.event_announcement_reads for insert to authenticated
  with check (user_id=(select auth.uid()) and exists(select from public.event_chat_pins p
    where p.message_id=event_announcement_reads.message_id));
create policy own_chat_mutes on public.event_chat_mutes for all to authenticated
  using (user_id=(select auth.uid()) and private.chat_member(event_id))
  with check (user_id=(select auth.uid()) and private.chat_member(event_id));
notify pgrst,'reload schema';
