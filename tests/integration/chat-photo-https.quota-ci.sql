-- Disposable PostgreSQL only. No Supabase credentials, sessions or image data.
\set ON_ERROR_STOP on
select (current_database()='zazimo_conversation_test' and :'HOST'='127.0.0.1'
    and current_user='postgres' and to_regnamespace('private') is null
    and to_regnamespace('auth') is null and not exists (
      select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p','v','m','f')
    )) as isolated \gset
select 1/(:'isolated'::boolean::int) as guarded;

create table public.direct_messages (
  id uuid primary key, sender_id uuid not null, recipient_id uuid not null, read_at timestamptz
);
grant update(read_at) on public.direct_messages to authenticated;
create table public.chat_photos (
  message_id uuid primary key references public.direct_messages(id) on delete cascade,
  author uuid not null, viewer uuid not null, jpeg text not null default 'fixture'
);
-- The second application adds activity photos without replacing private data.
\ir ../../supabase/chat-photos/conversation-limit.sql
create table public.event_chat_messages (
  id uuid primary key, author_id uuid not null, event_id uuid not null
);
create table public.event_chat_photos (
  message_id uuid primary key references public.event_chat_messages(id) on delete cascade,
  author_id uuid not null, request_id uuid not null default gen_random_uuid(), unique(author_id,request_id)
);
\ir ../../supabase/chat-photos/conversation-limit.sql

create function private.quota_ci_send(kind text,sender uuid,target uuid)
returns uuid language plpgsql as $send$
declare mid uuid := gen_random_uuid();
begin
  if kind='dm' then
    insert into public.direct_messages(id,sender_id,recipient_id) values(mid,sender,target);
    insert into public.chat_photos(message_id,author,viewer) values(mid,sender,target);
  elsif kind='event' then
    insert into public.event_chat_messages(id,author_id,event_id) values(mid,sender,target);
    insert into public.event_chat_photos(message_id,author_id) values(mid,sender);
  else
    raise exception 'Unexpected fixture type';
  end if;
  return mid;
end $send$;

begin;
do $test$
declare
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid();
  kind text; mid uuid;
begin
  if exists (select from pg_roles where rolname in ('anon','authenticated','service_role')
    and has_function_privilege(oid,'private.guard_retained_chat_photos()','EXECUTE')) then
    raise exception 'API role can execute quota function directly';
  end if;
  foreach kind in array array['dm','event'] loop
    -- Same UUID pairs across both paths exercise the separate namespaces.
    for i in 1..20 loop
      mid := private.quota_ci_send(kind,a,b);
    end loop;
    if kind='dm' then
      insert into public.chat_photos select * from public.chat_photos where message_id=mid
        on conflict(message_id) do nothing;
      update public.direct_messages set read_at=now() where id=mid;
    else
      insert into public.event_chat_photos select * from public.event_chat_photos where message_id=mid
        on conflict(message_id) do nothing;
    end if;
    begin
      perform private.quota_ci_send(kind,a,b);
      raise exception 'Accepted photo 21';
    exception when sqlstate 'P0001' then
      if sqlerrm<>'chat_photo_limit' then raise; end if;
    end;
    begin
      if kind='dm' then
        update public.chat_photos set viewer=c where message_id=mid;
      else
        update public.event_chat_photos set author_id=c where message_id=mid;
      end if;
      raise exception 'Allowed attachment reassignment';
    exception when insufficient_privilege then
      if sqlerrm<>'chat_photo_identity' then raise; end if;
    end;
    if kind='dm' then
      delete from public.direct_messages where id=mid;
    else
      delete from public.event_chat_messages where id=mid;
    end if;
    perform private.quota_ci_send(kind,a,b);
    perform private.quota_ci_send(kind,a,c);
    perform private.quota_ci_send(kind,b,a);
    perform private.quota_ci_send(kind,c,b);
  end loop;
  if (select count(*) from public.direct_messages)<>23 or (select count(*) from public.chat_photos)<>23
    or (select count(*) from public.event_chat_messages)<>23 or (select count(*) from public.event_chat_photos)<>23
    then raise exception 'Send left an orphan, duplicate or wrong count'; end if;
  -- A failed batch must not partially succeed. Both rows are attached to the
  -- same sender/target, which already has one retained photo in this scope.
  begin
    with batch as (
      insert into public.direct_messages(id,sender_id,recipient_id)
        select gen_random_uuid(),a,c from generate_series(1,20) returning id
    )
    insert into public.chat_photos(message_id,author,viewer) select id,a,c from batch;
    raise exception 'Accepted oversized batch';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'chat_photo_limit' then raise; end if;
  end;
  if (select count(*) from public.direct_messages)<>23 or (select count(*) from public.chat_photos)<>23
    then raise exception 'Partial batch write'; end if;
end $test$;
rollback;

begin isolation level repeatable read;
do $snapshot$
begin
  perform private.quota_ci_send('event',gen_random_uuid(),gen_random_uuid());
  raise exception 'Accepted stale isolation';
exception when feature_not_supported then
  if sqlerrm<>'Chat photo writes require read committed isolation' then raise; end if;
end $snapshot$;
rollback;

-- Leave 19 per path for the two-session test. All other fixture rows rolled back.
do $seed$
begin
  for i in 1..19 loop
    perform private.quota_ci_send('dm','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
    perform private.quota_ci_send('event','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
  end loop;
end $seed$;
\echo 'Photo limits, retries, deletion, separate conversations and rollback verified. Seeded 19 per path.'
