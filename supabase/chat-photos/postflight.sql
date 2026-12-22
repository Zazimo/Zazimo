-- After install.sql, run as the migration owner. Only the existence of the
-- singleton is queried. No signing material, messages or images are selected.
-- Expect f|t|t immediately after installation or pause and t|t|t after key
-- provisioning, followed by all true diagnostics. Any SQL error fails the check.
-- Catalog checks cannot establish key agreement, policy bodies or API readiness.
with ids as (
  select 'authenticated'::regrole::oid as actor,
         'public.event_chat_messages'::regclass::oid as messages,
         'public.event_chat_photos'::regclass::oid as photos,
         'private.event_chat_photo_writer'::regclass::oid as writer,
         'private.event_chat_photo_retractions'::regclass::oid as retractions,
         'public.send_event_chat_photo(uuid,uuid,text,text,text,bigint,text)'::regprocedure::oid as send_fn,
         'private.store_event_chat_photo(uuid,uuid,text,text,bigint,text)'::regprocedure::oid as store_fn,
         'private.event_chat_photo_deleted()'::regprocedure::oid as delete_fn
),
-- Effective permissions include inherited and PUBLIC grants. A column grant
-- can permit a write even when the table grant itself has been revoked.
api_roles as (
  select unnest(array['anon'::regrole::oid, 'authenticated'::regrole::oid,
                      'service_role'::regrole::oid]) as role_id
),
checks as (
  select
    not pg_catalog.row_security_active(writer) as can_inspect_writer,
    (select count(*)=2 from pg_catalog.pg_class c join pg_catalog.pg_roles r on r.oid=actor
      where c.oid in (photos,messages) and c.relrowsecurity and not r.rolbypassrls
        and not r.rolsuper and (c.relowner<>actor or c.relforcerowsecurity)) as read_rls,
    exists (select from pg_catalog.pg_constraint k
      join pg_catalog.pg_attribute f on f.attrelid=photos and f.attname='message_id'
      join pg_catalog.pg_attribute m on m.attrelid=messages and m.attname='id'
      where k.conrelid=photos and k.confrelid=messages and k.contype='f'
        and k.convalidated and k.confdeltype='c' and k.conkey=array[f.attnum]
        and k.confkey=array[m.attnum] and exists (select from pg_catalog.pg_constraint pk
          where pk.conrelid=photos and pk.contype='p' and pk.conkey=k.conkey)) as parent_cascade,
    has_schema_privilege(actor,'public','USAGE') and
    (select bool_and(has_column_privilege(actor,messages,col,'SELECT'))
      from unnest(array['id','event_id','author_id','body','created_at']) as cols(col)) and
    exists (select from pg_catalog.pg_policy p where p.polrelid=messages
      and p.polname='event_chat_read' and p.polcmd='r' and p.polpermissive
      and actor=any(p.polroles)) as parent_reader,
    (select count(*)=5 and bool_and(cardinality(p.polroles)=1 and actor=any(p.polroles) and (
        (p.polname='event_photo_reader' and p.polcmd='r' and p.polpermissive) or
        (p.polname='event_photo_visible' and p.polcmd='r' and not p.polpermissive and
          exists (select from pg_catalog.pg_depend d where d.classid='pg_policy'::regclass
            and d.objid=p.oid and d.refclassid='pg_class'::regclass and d.refobjid=messages)) or
        (p.polname='event_photo_no_insert' and p.polcmd='a' and not p.polpermissive) or
        (p.polname='event_photo_no_update' and p.polcmd='w' and not p.polpermissive) or
        (p.polname='event_photo_no_delete' and p.polcmd='d' and not p.polpermissive)))
      from pg_catalog.pg_policy p where p.polrelid=photos) as photo_policies,
    (select bool_and(
        case when role_id='anon'::regrole then not has_any_column_privilege(role_id,photos,'SELECT')
          else has_table_privilege(role_id,photos,'SELECT') end
        and not has_any_column_privilege(role_id,photos,'INSERT,UPDATE,REFERENCES')
        and not has_table_privilege(role_id,photos,'DELETE,TRUNCATE,TRIGGER'))
      from api_roles) as photo_read_only,
    (select count(*)=2 from pg_catalog.pg_class
      where oid in (writer,retractions) and relrowsecurity) and
    (select bool_and(not has_any_column_privilege(role_id,rel,'SELECT,INSERT,UPDATE,REFERENCES')
        and not has_table_privilege(role_id,rel,'DELETE,TRUNCATE,TRIGGER'))
      from api_roles cross join unnest(array[writer,retractions]) as objects(rel)) as private_tables_locked,
    (select count(*)=1 from pg_catalog.pg_proc where pronamespace='public'::regnamespace
      and proname='send_event_chat_photo') and
    (select count(*)=3 from pg_catalog.pg_proc p where not p.proretset and p.prokind='f' and (
        (p.oid=send_fn and not p.prosecdef and p.prorettype='jsonb'::regtype and
          p.proargnames=array['p_event_id','p_request_id','p_body','p_mime','p_photo','p_expires','p_mac']) or
        (p.oid=store_fn and p.prosecdef and p.prorettype='void'::regtype) or
        (p.oid=delete_fn and p.prosecdef and p.prorettype='trigger'::regtype))) as rpc_shape,
    has_schema_privilege(actor,'private','USAGE') and
    (select bool_and(has_function_privilege(role_id,send_fn,'EXECUTE')=(role_id=actor)
        and has_function_privilege(role_id,store_fn,'EXECUTE')=(role_id=actor)
        and not has_function_privilege(role_id,delete_fn,'EXECUTE'))
      from api_roles) as function_access,
    exists (select from pg_catalog.pg_trigger where tgrelid=photos and tgfoid=delete_fn
      and tgname='event_chat_photo_deleted' and tgtype=9 and tgenabled in ('O','A')) as deletion_trigger,
    (select count(*)=2 and bool_and(t.tgenabled in ('O','A') and p.prosecdef and p.provolatile='v'
        and not exists(select from api_roles where has_function_privilege(role_id,p.oid,'EXECUTE')))
      from pg_catalog.pg_trigger t join pg_catalog.pg_proc p on p.oid=t.tgfoid
      where t.tgrelid=photos and p.oid=to_regprocedure('private.guard_retained_chat_photos()')
        and ((t.tgname='retained_photo_limit' and t.tgtype=5)
          or (t.tgname='retained_photo_identity' and t.tgtype=17))) as photo_quota_triggers,
    exists (select from pg_catalog.pg_trigger where tgrelid=messages and tgtype=7
      and tgname='event_chat_rate' and tgfoid='private.guard_chat_rate()'::regprocedure
      and tgenabled in ('O','A')) as rate_trigger
  from ids
)
select case when can_inspect_writer then exists (
    select 1 from private.event_chat_photo_writer where singleton
  ) end as signer_provisioned,
  (read_rls and parent_cascade and parent_reader and photo_policies and photo_read_only)
    is true as reader_schema_ok,
  (can_inspect_writer and private_tables_locked and rpc_shape and function_access
    and deletion_trigger and rate_trigger and photo_quota_triggers) is true as writer_schema_ok,
  checks.*
from checks;
