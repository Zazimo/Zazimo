-- Optional JPEG gateway for the static web client. The signing key stays in
-- PostgreSQL. Only the server-side service role can request a short-lived
-- receipt. Submission still requires the member's own JWT and all chat rules.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
do $pre$
begin
  if not has_schema_privilege('service_role','private','usage')
    or to_regprocedure('public.my_event_chat_photo_quota(uuid)') is null
    or to_regprocedure('public.send_event_chat_photo(uuid,uuid,text,text,text,bigint,text)') is null
    or exists(select from private.event_chat_photo_writer)
    or exists(select from pg_proc where pronamespace='public'::regnamespace and proname='authorize_event_chat_jpeg') then
    raise exception 'A paused signed chat installation with quota checks is required';
  end if;
end $pre$;

create function private.authorize_event_chat_jpeg(
  p_actor uuid,p_event_id uuid,p_request_id uuid,p_body text,p_photo text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $authorize$
declare
  caption text:=coalesce(nullif(btrim(p_body),''),'📷');
  expires bigint:=floor(extract(epoch from clock_timestamp()))::bigint+60;
  payload text; proof text;
begin
  if current_setting('role',true) is distinct from 'service_role' then
    raise exception 'Server role required' using errcode='42501';
  end if;
  if p_actor is null or p_event_id is null or p_request_id is null
    or char_length(caption)>500 or p_photo is null or octet_length(p_photo) not between 16 and 682668
    or octet_length(p_photo)%4<>0 or not starts_with(p_photo,'/9j/')
    or octet_length(decode(p_photo,'base64'))>512000 then
    raise exception 'Invalid photo request' using errcode='22023';
  end if;
  payload:=concat_ws(chr(10),'zazimo-chat-v1',p_actor::text,p_event_id::text,p_request_id::text,
    expires::text,encode(pg_catalog.sha256(convert_to(caption,'UTF8')),'hex'),'image/jpeg',
    encode(pg_catalog.sha256(convert_to(p_photo,'UTF8')),'hex'));
  select encode(extensions.hmac(convert_to(payload,'UTF8'),w.signing_key,'sha256'),'hex')
    into proof from private.event_chat_photo_writer w where w.singleton for share;
  if proof is null then raise exception 'Photo publication disabled' using errcode='42501'; end if;
  return jsonb_build_object('expires',expires,'mac',proof);
end $authorize$;
revoke all on function private.authorize_event_chat_jpeg(uuid,uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function private.authorize_event_chat_jpeg(uuid,uuid,uuid,text,text) to service_role;

create function public.authorize_event_chat_jpeg(
  p_actor uuid,p_event_id uuid,p_request_id uuid,p_body text,p_photo text
) returns jsonb language sql volatile security invoker set search_path = '' as $rpc$
  select private.authorize_event_chat_jpeg(p_actor,p_event_id,p_request_id,p_body,p_photo)
$rpc$;
revoke all on function public.authorize_event_chat_jpeg(uuid,uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.authorize_event_chat_jpeg(uuid,uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
