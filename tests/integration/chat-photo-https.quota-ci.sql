-- Disposable PostgreSQL only. No Supabase credentials, sessions or image data.
\set ON_ERROR_STOP on
select (current_database()='zazimo_conversation_test' and :'HOST'='127.0.0.1'
    and current_user='postgres' and to_regnamespace('private') is null
    and to_regnamespace('auth') is null and not exists (
      select from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p','v','m','f')
    )) as isolated \gset
select 1/(:'isolated'::boolean::int) as guarded;

create schema auth;
create function auth.uid() returns uuid language sql stable set search_path = '' as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
grant usage on schema auth to authenticated;
create table public.direct_messages (
  id uuid primary key, sender_id uuid not null, recipient_id uuid not null, read_at timestamptz,
  body text not null default '📷 fixture'
);
alter table public.direct_messages enable row level security;
grant insert,select,delete on public.direct_messages to authenticated;
grant update(read_at) on public.direct_messages to authenticated;
create policy own_messages on public.direct_messages to authenticated
  using (sender_id=auth.uid()) with check (sender_id=auth.uid());
\ir ../../supabase/migrations/20261214181000_private_chat_photos.sql
alter table public.chat_photos alter column jpeg set default '/9j/AAAAAAAAAAAA';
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

create function private.quota_ci_denied(kind text,sender uuid,target uuid)
returns void language plpgsql as $deny$
begin
  perform private.quota_ci_send(kind,sender,target);
  raise exception 'Accepted an over-limit photo for %',kind;
exception when sqlstate 'P0001' then
  if sqlerrm<>'chat_photo_limit' then raise; end if;
end $deny$;

-- A dedicated chat server can have no billing table at all.
begin;
do $missing$
declare sender uuid:=gen_random_uuid(); target uuid:=gen_random_uuid(); kind text;
begin
  foreach kind in array array['dm','event'] loop
    for i in 1..5 loop perform private.quota_ci_send(kind,sender,target); end loop;
    perform private.quota_ci_denied(kind,sender,target);
  end loop;
end $missing$;
rollback;

create table public.premium_entitlements (user_id uuid primary key, valid_until timestamptz not null);
alter table public.premium_entitlements enable row level security;
revoke all on public.premium_entitlements from public,anon,authenticated;
grant select on public.premium_entitlements to authenticated;
create policy entitlement_own on public.premium_entitlements for select to authenticated
  using (user_id=auth.uid());

-- The actual direct-message RPC must roll the entire send back on the sixth
-- photo. Premium on the recipient or a client claim cannot change the cap.
begin;
insert into public.premium_entitlements values('00000000-0000-4000-8000-000000000002',now()+interval '1 day');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
set local request.jwt.claims = '{"is_premium":true,"user_metadata":{"premium":true}}';
do $api$
declare recipient uuid:='00000000-0000-4000-8000-000000000002'; mid uuid; img text:='/9j/AAAAAAAAAAAA';
begin
  for i in 1..5 loop
    mid:=gen_random_uuid();
    perform public.send_chat_photo(mid,recipient,'📷 test',img);
  end loop;
  begin
    perform public.send_chat_photo(gen_random_uuid(),recipient,'📷 excess',img);
    raise exception 'Free RPC accepted photo 6';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'chat_photo_limit' then raise; end if;
  end;
  if (select count(*) from public.direct_messages)<>5 or (select count(*) from public.chat_photos)<>5
    then raise exception 'Free RPC failed to roll back the caption'; end if;
  delete from public.direct_messages where id=mid;
  perform public.send_chat_photo(gen_random_uuid(),recipient,'📷 replacement',img);
end $api$;
rollback;

begin;
do $tiers$
declare
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid();
  kind text; ids uuid[];
begin
  foreach kind in array array['dm','event'] loop
    ids:='{}';
    for i in 1..5 loop ids:=array_append(ids,private.quota_ci_send(kind,a,b)); end loop;
    perform private.quota_ci_denied(kind,a,b);
    perform private.quota_ci_send(kind,a,c);
    perform private.quota_ci_send(kind,c,b);
    insert into public.premium_entitlements values(a,clock_timestamp()-interval '1 second');
    perform private.quota_ci_denied(kind,a,b);
    update public.premium_entitlements set valid_until=clock_timestamp()+interval '1 day' where user_id=a;
    for i in 6..20 loop ids:=array_append(ids,private.quota_ci_send(kind,a,b)); end loop;
    perform private.quota_ci_denied(kind,a,b);
    delete from public.premium_entitlements where user_id=a;
    perform private.quota_ci_denied(kind,a,b);
    if kind='dm' then
      if (select count(*) from public.chat_photos where message_id=any(ids))<>20
        then raise exception 'Downgrade removed private photos'; end if;
      delete from public.direct_messages where id=any(ids[6:20]);
    else
      if (select count(*) from public.event_chat_photos where message_id=any(ids))<>20
        then raise exception 'Downgrade removed event photos'; end if;
      delete from public.event_chat_messages where id=any(ids[6:20]);
    end if;
    perform private.quota_ci_denied(kind,a,b);
    if kind='dm' then delete from public.direct_messages where id=ids[5];
    else delete from public.event_chat_messages where id=ids[5]; end if;
    perform private.quota_ci_send(kind,a,b);
    perform private.quota_ci_denied(kind,a,b);
  end loop;
  -- Expiration inside an open transaction must use wall-clock time.
  insert into public.premium_entitlements values(a,clock_timestamp());
  if private.chat_photo_limit_for(a)<>5 then raise exception 'Expired entitlement accepted'; end if;
  update public.premium_entitlements set valid_until=clock_timestamp()+interval '1 day' where user_id=a;
  grant update(valid_until) on public.premium_entitlements to authenticated;
  if private.chat_photo_limit_for(a)<>5 then raise exception 'Client-editable entitlement trusted'; end if;
end $tiers$;
rollback;

begin;
do $test$
declare
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid();
  kind text; mid uuid;
begin
  if exists (select from pg_roles where rolname in ('anon','authenticated','service_role')
    and (has_function_privilege(oid,'private.guard_retained_chat_photos()','EXECUTE')
      or has_function_privilege(oid,'private.chat_photo_limit_for(uuid)','EXECUTE'))) then
    raise exception 'API role can execute quota function directly';
  end if;
  insert into public.premium_entitlements values (a,clock_timestamp()+interval '1 day');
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

-- Leave 19 Premium and 4 Free per path for the two-session test.
do $seed$
begin
  insert into public.premium_entitlements values ('00000000-0000-4000-8000-000000000001',clock_timestamp()+interval '1 day');
  for i in 1..19 loop
    perform private.quota_ci_send('dm','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
    perform private.quota_ci_send('event','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
  end loop;
  for i in 1..4 loop
    perform private.quota_ci_send('dm','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002');
    perform private.quota_ci_send('event','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002');
  end loop;
end $seed$;
\echo 'Free 5, Premium 20, deletion, downgrade, untrusted entitlements and RPC rollback verified.'
