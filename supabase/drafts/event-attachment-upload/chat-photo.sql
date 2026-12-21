-- Disposable psql overlay after event-chat-photo-fixture.sql and photo-gate.sql.
-- Never apply to a hosted project. The short-lived local gateway performs the
-- full image decode and metadata removal before invoking this RPC as the user.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
select pg_catalog.set_config('zazimo.local_gate_digest', :'photo_gate_digest', true) as digest \gset
do $guard$
begin
  if current_setting('zazimo.local_gate_digest') !~ '^[0-9a-f]{64}$'
    or to_regclass('public.local_event_chat_blocks') is null
    or to_regclass('public.local_event_chat_suspensions') is null
    or to_regclass('public.event_coordinators') is null
    or to_regprocedure('local_event_chat_private.can_write(uuid)') is null
    or not exists (select 1 from pg_catalog.pg_policy where polrelid='storage.objects'::regclass
      and polname='event_attachment_photo_gateway' and not polpermissive)
    or not exists (select 1 from pg_catalog.pg_class where oid='public.event_chat_messages'::regclass
      and relrowsecurity) then
    raise exception 'Disposable chat fixture, photo gate and RLS required';
  end if;
end $guard$;

-- Keep payloads out of normal message polling and bind their lifetime to the
-- parent. No changes to the existing message table, rate checks or grants.
create table public.event_chat_photos (
  message_id uuid primary key references public.event_chat_messages(id) on delete cascade,
  author_id uuid not null,
  request_id uuid not null,
  mime text not null check (mime in ('image/jpeg','image/png','image/webp')),
  image_base64 text not null,
  unique(author_id,request_id),
  -- Canonical unwrapped base64. 2,097,152 characters encode at most 1.5 MiB.
  check (case when octet_length(image_base64) between 16 and 2097152
               and octet_length(image_base64)%4=0
         then image_base64=replace(encode(decode(image_base64,'base64'),'base64'),chr(10),'')
         else false end),
  check (case mime
    when 'image/jpeg' then left(image_base64,4)='/9j/'
    when 'image/png' then substr(decode(left(image_base64,12),'base64'),1,8)=decode('89504e470d0a1a0a','hex')
    when 'image/webp' then substr(decode(left(image_base64,16),'base64'),1,4)=decode('52494646','hex')
      and substr(decode(left(image_base64,16),'base64'),9,4)=decode('57454250','hex')
    else false end)
);
alter table public.event_chat_photos enable row level security;
revoke all on public.event_chat_photos from public, anon, authenticated;
grant select, insert on public.event_chat_photos to authenticated;
grant select on public.event_chat_photos to service_role;

-- The existing message SELECT policy is authoritative, including blocks.
-- Use a separate restrictive guard so a broad permissive policy cannot
-- replace either visibility or the authenticated server proof.
create policy chat_photo_access on public.event_chat_photos for select to authenticated
  using ((select auth.uid()) is not null);
create policy chat_photo_author on public.event_chat_photos for insert to authenticated
  with check (author_id=(select auth.uid()));
create policy chat_photo_visible on public.event_chat_photos as restrictive for select to authenticated
using (exists (
  select 1 from public.event_chat_messages m
  where m.id=event_chat_photos.message_id and m.author_id=event_chat_photos.author_id
));
create policy chat_photo_verified on public.event_chat_photos as restrictive for insert to authenticated
with check (
  author_id=(select auth.uid())
  and exists (select 1 from public.event_chat_messages m
    where m.id=event_chat_photos.message_id and m.author_id=(select auth.uid())
      and local_event_chat_private.can_write(m.event_id))
  and pg_catalog.sha256(pg_catalog.convert_to(
    nullif(pg_catalog.current_setting('request.headers',true),'')::jsonb->>'x-zazimo-photo-gate',
    'UTF8'))=pg_catalog.decode(:'photo_gate_digest','hex')
);
create policy chat_photo_immutable on public.event_chat_photos as restrictive for update to authenticated
  using (false) with check (false);
create policy chat_photo_parent_delete_only on public.event_chat_photos as restrictive for delete to authenticated
  using (false);

-- Compile the validated digest as a quoted literal just as the RLS
-- predicate does. No function-local custom parameter or elevated role.
select pg_catalog.format($ddl$
create function public.send_event_chat_photo(
  p_event_id uuid, p_request_id uuid, p_body text, p_mime text, p_photo text
) returns jsonb language plpgsql volatile security invoker
set search_path = ''
as $send$
declare
  actor uuid := auth.uid();
  caption text := coalesce(nullif(btrim(p_body),''),'📷');
  mid uuid;
  same_payload boolean;
begin
  -- Check even the replay path before looking up an existing receipt.
  if actor is null or pg_catalog.sha256(pg_catalog.convert_to(
       nullif(pg_catalog.current_setting('request.headers',true),'')::jsonb->>'x-zazimo-photo-gate',
       'UTF8')) is distinct from pg_catalog.decode(%L,'hex') then
    raise exception 'Authenticated photo gateway required' using errcode='42501';
  end if;
  if p_event_id is null or p_request_id is null or char_length(caption)>500
     or p_mime is null or p_photo is null or octet_length(p_photo) not between 16 and 2097152 then
    raise exception 'Invalid photo message' using errcode='22023';
  end if;

  -- Serialize retries from the same user. The unique constraint is the
  -- final backstop. Any insert failure rolls back the parent in this RPC.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':'||p_request_id::text,0));
  -- A user can still read earlier messages while suspended. Recheck write
  -- permission after waiting, even for an exact retry of a prior request.
  if local_event_chat_private.can_write(p_event_id) is not true then
    raise exception 'Chat publication denied' using errcode='42501';
  end if;
  select m.id, (m.event_id=p_event_id and m.body=caption and f.mime=p_mime and f.image_base64=p_photo)
    into mid,same_payload
    from public.event_chat_photos f join public.event_chat_messages m on m.id=f.message_id
    where f.author_id=actor and f.request_id=p_request_id;
  if found then
    if same_payload is not true then
      raise exception 'Request already used for a different message' using errcode='23505';
    end if;
  else
    insert into public.event_chat_messages(event_id,author_id,body) values(p_event_id,actor,caption)
      returning id into mid;
    insert into public.event_chat_photos(message_id,author_id,request_id,mime,image_base64)
      values(mid,actor,p_request_id,p_mime,p_photo);
  end if;
  return jsonb_build_object('id',mid,'event_id',p_event_id,'author_id',actor);
end $send$;
$ddl$, :'photo_gate_digest') \gexec
revoke all on function public.send_event_chat_photo(uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.send_event_chat_photo(uuid,uuid,text,text,text) to authenticated;
notify pgrst, 'reload schema';
commit;
