-- Additive migration. Start with writes disabled. The key is provisioned separately.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';

do $check$
begin
  if to_regprocedure('extensions.hmac(bytea,bytea,text)') is null
    or to_regprocedure('private.account_is_suspended()') is null
    or to_regprocedure('private.visit_pair_allowed(uuid,uuid)') is null
    or not has_schema_privilege('authenticated','private','usage')
    or not has_function_privilege('authenticated','private.account_is_suspended()','execute')
    or not has_function_privilege('authenticated','private.visit_pair_allowed(uuid,uuid)','execute')
    or not exists (select 1 from pg_catalog.pg_trigger
      where tgrelid='public.event_chat_messages'::regclass and tgname='event_chat_rate'
      and tgfoid='private.guard_chat_rate()'::regprocedure and tgtype=7 and tgenabled in ('O','A'))
    or exists (select 1 from pg_catalog.pg_class where oid in ('public.events'::regclass,
      'public.event_participants'::regclass,'public.event_coordinators'::regclass,
      'public.event_chat_messages'::regclass) and not relrowsecurity)
    or (select count(*) from pg_catalog.pg_policy where polrelid='public.event_chat_messages'::regclass
      and 'authenticated'::regrole::oid=any(polroles)
      and ((polname='event_chat_read' and polcmd='r' and polpermissive)
       or (polname='event_chat_write' and polcmd='a' and polpermissive)
       or (polname in ('prevent_blocked_event_chat_insert','suspension_insert_guard')
           and polcmd='a' and not polpermissive)
       or (polname='event_chat_delete' and polcmd='d' and polpermissive)))<>5
    or exists (select 1 from pg_catalog.pg_proc where pronamespace='public'::regnamespace
      and proname='send_event_chat_photo') then
    raise exception 'Review chat schema, grants, rate trigger and policies before installation';
  end if;
end $check$;

create table private.event_chat_photo_writer (
  singleton boolean primary key default true check(singleton),
  signing_key bytea not null check(octet_length(signing_key)=32)
);
-- Keep only an opaque retry identifier after deletion. No message, image or caption.
create table private.event_chat_photo_retractions (
  retry_hash bytea primary key,
  expires_at timestamptz not null
);
create index event_chat_photo_retractions_expiry on private.event_chat_photo_retractions(expires_at);
revoke all on private.event_chat_photo_writer,private.event_chat_photo_retractions
  from public,anon,authenticated,service_role;
alter table private.event_chat_photo_writer enable row level security;
alter table private.event_chat_photo_retractions enable row level security;

create table public.event_chat_photos (
  message_id uuid primary key references public.event_chat_messages(id) on delete cascade,
  author_id uuid not null,
  request_id uuid not null,
  mime text not null check(mime in ('image/jpeg','image/png','image/webp')),
  image_base64 text not null check(octet_length(image_base64) between 16 and 2097152
                                  and octet_length(image_base64)%4=0),
  unique(author_id,request_id)
);
alter table public.event_chat_photos enable row level security;
revoke all on public.event_chat_photos from public,anon,authenticated,service_role;
grant select on public.event_chat_photos to authenticated,service_role;
create policy event_photo_reader on public.event_chat_photos for select to authenticated
  using ((select auth.uid()) is not null);
create policy event_photo_visible on public.event_chat_photos as restrictive for select to authenticated
  using (exists (select 1 from public.event_chat_messages m
     where m.id=message_id and m.author_id=event_chat_photos.author_id));
-- No API role may attach a file to a message directly.
create policy event_photo_no_insert on public.event_chat_photos as restrictive for insert to authenticated
  with check(false);
create policy event_photo_no_update on public.event_chat_photos as restrictive for update to authenticated
  using(false) with check(false);
create policy event_photo_no_delete on public.event_chat_photos as restrictive for delete to authenticated
  using(false);

create function private.event_chat_photo_deleted() returns trigger
language plpgsql security definer set search_path = '' as $deleted$
begin
  insert into private.event_chat_photo_retractions(retry_hash,expires_at)
  values(pg_catalog.sha256(pg_catalog.uuid_send(old.author_id)||pg_catalog.uuid_send(old.request_id)),
         clock_timestamp()+interval '24 hours')
  on conflict (retry_hash) do update set expires_at=excluded.expires_at;
  return old;
end $deleted$;
revoke all on function private.event_chat_photo_deleted() from public,anon,authenticated,service_role;
create trigger event_chat_photo_deleted after delete on public.event_chat_photos
  for each row execute function private.event_chat_photo_deleted();

-- This private function is the sole byte writer. Derive author, event and caption
-- from the actual parent. Never take a user ID, key or storage location from the request.
create function private.store_event_chat_photo(
  mid uuid, request_key uuid, content_type text, encoded text, expires bigint, mac text
) returns void language plpgsql security definer set search_path = '' as $store$
declare
  actor uuid := auth.uid();
  event_key uuid;
  caption text;
  secret bytea;
  payload text;
  now_sec bigint := floor(extract(epoch from clock_timestamp()))::bigint;
  retry bytea := pg_catalog.sha256(pg_catalog.uuid_send(actor)||pg_catalog.uuid_send(request_key));
begin
  if actor is null or request_key is null or expires is null or expires not between now_sec and now_sec+90
     or mac is null or mac !~ '^[0-9a-f]{64}$' or content_type is null
     or content_type not in ('image/png','image/jpeg','image/webp')
     or encoded is null or octet_length(encoded) not between 16 and 2097152 then
    raise exception 'Photo authorization required' using errcode='42501';
  end if;
  select m.event_id,m.body into event_key,caption from public.event_chat_messages m
   where m.id=mid and m.author_id=actor;
  if not found or caption is null or char_length(caption)>500 then
    raise exception 'Invalid photo parent' using errcode='42501';
  end if;
  select signing_key into secret from private.event_chat_photo_writer where singleton for share;
  if secret is null then raise exception 'Photo publication disabled' using errcode='42501'; end if;
  payload := concat_ws(chr(10),'zazimo-chat-v1',actor::text,event_key::text,request_key::text,
    expires::text,encode(pg_catalog.sha256(convert_to(caption,'UTF8')),'hex'),content_type,
    encode(pg_catalog.sha256(convert_to(encoded,'UTF8')),'hex'));
  if extensions.hmac(convert_to(payload,'UTF8'),secret,'sha256') is distinct from decode(mac,'hex') then
    raise exception 'Photo authorization required' using errcode='42501';
  end if;
  delete from private.event_chat_photo_retractions where retry_hash in
    (select retry_hash from private.event_chat_photo_retractions where expires_at<=now()
     order by expires_at limit 128 for update skip locked);
  if exists(select 1 from private.event_chat_photo_retractions where retry_hash=retry and expires_at>now()) then
    raise exception 'Message already removed' using errcode='42501';
  end if;
  insert into public.event_chat_photos(message_id,author_id,request_id,mime,image_base64)
  values(mid,actor,request_key,content_type,encoded)
  on conflict (message_id) do nothing;
  if not found and not exists(select 1 from public.event_chat_photos f
     where f.message_id=mid and f.author_id=actor and f.request_id=request_key
       and f.mime=content_type and f.image_base64=encoded) then
    raise exception 'Receipt conflict' using errcode='23505';
  end if;
end $store$;
revoke all on function private.store_event_chat_photo(uuid,uuid,text,text,bigint,text) from public,anon,authenticated,service_role;
grant execute on function private.store_event_chat_photo(uuid,uuid,text,text,bigint,text) to authenticated;

-- Insert the message as the caller, preserving the existing policies and rate trigger.
-- Failure at any step rolls the entire statement back, including a new parent.
create function public.send_event_chat_photo(
  p_event_id uuid,p_request_id uuid,p_body text,p_mime text,p_photo text,p_expires bigint,p_mac text
) returns jsonb language plpgsql security invoker set search_path = '' as $rpc$
declare
  actor uuid := auth.uid();
  caption text := coalesce(nullif(btrim(p_body),''),'📷');
  mid uuid;
  matches boolean;
begin
  if actor is null or p_event_id is null or p_request_id is null or char_length(caption)>500
    or p_photo is null or octet_length(p_photo) not between 16 and 2097152 then
    raise exception 'Invalid photo message' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':'||p_request_id::text,0));
  if private.account_is_suspended() is not false or not exists (
    select 1 from public.events e where e.id=p_event_id and private.visit_pair_allowed(actor,e.organizer_id)
      and (e.organizer_id=actor
        or exists(select 1 from public.event_participants p where p.event_id=e.id and p.user_id=actor)
        or exists(select 1 from public.event_coordinators c where c.event_id=e.id and c.user_id=actor))
  ) then raise exception 'Chat publication denied' using errcode='42501'; end if;
  select m.id,(m.event_id=p_event_id and m.body=caption and f.mime=p_mime and f.image_base64=p_photo)
    into mid,matches from public.event_chat_photos f join public.event_chat_messages m on m.id=f.message_id
    where f.author_id=actor and f.request_id=p_request_id;
  if found then
    if matches is not true then raise exception 'Receipt conflict' using errcode='23505'; end if;
  else
    insert into public.event_chat_messages(event_id,author_id,body) values(p_event_id,actor,caption)
      returning id into mid;
  end if;
  perform private.store_event_chat_photo(mid,p_request_id,p_mime,p_photo,p_expires,p_mac);
  return jsonb_build_object('id',mid,'event_id',p_event_id,'author_id',actor);
end $rpc$;
revoke all on function public.send_event_chat_photo(uuid,uuid,text,text,text,bigint,text)
  from public,anon,authenticated,service_role;
grant execute on function public.send_event_chat_photo(uuid,uuid,text,text,text,bigint,text) to authenticated;
notify pgrst,'reload schema';
commit;
