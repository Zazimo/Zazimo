-- Run before install.sql. One row of booleans from PostgreSQL catalogs only.
-- No application tables or policy bodies are read. No app functions are called.
-- *_free means the name is available. *_review_ok flags are advisory because
-- the inspecting role can differ from the migration owner and policy names
-- alone cannot establish the effective scope of access.
with
ids as (
  select
    (select oid from pg_catalog.pg_roles where rolname='authenticated') as actor,
    (select oid from pg_catalog.pg_namespace where nspname='public') as api,
    (select oid from pg_catalog.pg_namespace where nspname='private') as priv,
    (select oid from pg_catalog.pg_namespace where nspname='auth') as auth,
    (select oid from pg_catalog.pg_namespace where nspname='extensions') as ext
),
-- Match overloads by argument OIDs. Missing schemas, roles and routines
-- yield failed checks instead of errors from a cast to a missing object.
routines as (
  select p.oid, p.pronamespace as ns, p.proname as name, p.prorettype as result,
         array(select a from pg_catalog.unnest(p.proargtypes) a) as args
  from pg_catalog.pg_proc p, ids
  where p.pronamespace in (auth,priv,ext)
    and p.prokind='f' and not p.proretset
    and p.proname in ('uid','account_is_suspended','visit_pair_allowed','guard_chat_rate','hmac')
),
hmac_fn as (
  select f.oid from routines f, ids
  where f.ns=ext and f.name='hmac' and f.result='bytea'::regtype
    and f.args=array['bytea'::regtype,'bytea'::regtype,'text'::regtype]::oid[]
),
event_tables as (
  select c.oid, c.relname, c.relrowsecurity, c.relowner, c.relforcerowsecurity
  from pg_catalog.pg_class c, ids
  where c.relnamespace=api and c.relkind in ('r','p')
    and c.relname in ('events','event_participants','event_coordinators','event_chat_messages')
),
messages as (select oid from event_tables where relname='event_chat_messages'),
needed(tbl,col,kind) as (values
  ('events','id','uuid'), ('events','organizer_id','uuid'),
  ('event_participants','event_id','uuid'), ('event_participants','user_id','uuid'),
  ('event_coordinators','event_id','uuid'), ('event_coordinators','user_id','uuid'),
  ('event_chat_messages','id','uuid'), ('event_chat_messages','event_id','uuid'),
  ('event_chat_messages','author_id','uuid'), ('event_chat_messages','body','text'),
  ('event_chat_messages','created_at','timestamptz')
),
cols as (
  select n.*, t.oid as rel, a.attnum, a.atttypid
  from needed n
  left join event_tables t on t.relname=n.tbl
  left join pg_catalog.pg_attribute a on a.attrelid=t.oid and a.attname=n.col
    and a.attnum>0 and not a.attisdropped
),
chat_policies as (
  select p.polname, p.polcmd, p.polpermissive, p.polroles
  from pg_catalog.pg_policy p join messages m on m.oid=p.polrelid
),
-- CREATE TABLE needs both the relation name and its companion row type.
taken as (
  select relnamespace as ns, relname as name from pg_catalog.pg_class, ids
    where relnamespace in (api,priv)
  union all
  select typnamespace, typname from pg_catalog.pg_type, ids where typnamespace in (api,priv)
),
checks as (
  select
    (select count(*)=3 from pg_catalog.pg_roles
      where rolname in ('anon','authenticated','service_role')) as roles_present,
    (api is not null and auth is not null and priv is not null and ext is not null) as schemas_present,
    (pg_catalog.has_schema_privilege(actor,api,'USAGE') and
     pg_catalog.has_schema_privilege(actor,priv,'USAGE') and
     pg_catalog.has_schema_privilege(actor,auth,'USAGE')) is true as authenticated_schema_usage,
    exists (select from hmac_fn) as hmac_signature,
    exists (select from pg_catalog.pg_extension e
      join pg_catalog.pg_depend d on d.refclassid='pg_catalog.pg_extension'::regclass
        and d.refobjid=e.oid and d.classid='pg_catalog.pg_proc'::regclass and d.deptype='e'
      join hmac_fn h on h.oid=d.objid
      where e.extname='pgcrypto' and e.extnamespace=ext) as pgcrypto_installed,
    (select count(*)=3 from routines r
      where pg_catalog.has_function_privilege(actor,r.oid,'EXECUTE')
        and ((ns=auth and name='uid' and args='{}' and result='uuid'::regtype)
          or (ns=priv and name='account_is_suspended' and args='{}' and result='bool'::regtype)
          or (ns=priv and name='visit_pair_allowed' and result='bool'::regtype
            and args=array['uuid'::regtype,'uuid'::regtype]::oid[]))) as auth_helpers,
    (select count(*)=4 from event_tables) as event_tables_present,
    (select bool_and((atttypid=kind::regtype) is true) from cols) as event_column_types,
    exists (select from cols c join pg_catalog.pg_index i on i.indrelid=c.rel
      where c.tbl='event_chat_messages' and c.col='id' and i.indkey[0]=c.attnum
        and i.indnkeyatts=1 and i.indisunique and i.indisvalid and i.indimmediate
        and i.indpred is null) as message_fk_target,
    (select count(*)=4 from event_tables where relrowsecurity) as event_rls_enabled,
    (select bool_and(pg_catalog.has_column_privilege(actor,rel,attnum,'SELECT') is true)
      from cols) as authenticated_reads,
    (select bool_and(pg_catalog.has_column_privilege(actor,rel,attnum,'INSERT') is true)
      from cols where tbl='event_chat_messages' and col in ('event_id','author_id','body'))
      as message_insert_grants,
    exists (select from messages where pg_catalog.has_table_privilege(actor,oid,'DELETE'))
      as message_delete_grant,
    (select count(*)=4 from event_tables t where exists (
      select from pg_catalog.pg_policy p where p.polrelid=t.oid and p.polpermissive
        and p.polcmd in ('r','*') and (0=any(p.polroles) or exists (
          select from pg_catalog.pg_roles gr where gr.oid=any(p.polroles)
            and pg_catalog.pg_has_role(actor,gr.oid,'USAGE')))
    )) as event_read_policies,
    (select count(*)=5 from chat_policies where actor=any(polroles)
      and ((polname='event_chat_read' and polcmd='r' and polpermissive)
        or (polname='event_chat_write' and polcmd='a' and polpermissive)
        or (polname in ('prevent_blocked_event_chat_insert','suspension_insert_guard')
          and polcmd='a' and not polpermissive)
        or (polname='event_chat_delete' and polcmd='d' and polpermissive))) as required_chat_policies,
    exists (select from pg_catalog.pg_trigger t
      join messages m on m.oid=t.tgrelid join routines r on r.oid=t.tgfoid
      where t.tgname='event_chat_rate' and t.tgtype=7 and t.tgenabled in ('O','A')
        and r.ns=priv and r.name='guard_chat_rate' and r.args='{}' and r.result='trigger'::regtype)
      as chat_rate_trigger,
    not exists (select from taken where ns=api and name='event_chat_photos') as photo_table_free,
    not exists (select from taken where ns=priv and name='event_chat_photo_writer') as writer_table_free,
    not exists (select from taken where ns=priv and name='event_chat_photo_retractions') as retractions_table_free,
    not exists (select from pg_catalog.pg_class where relnamespace=priv
      and relname='event_chat_photo_retractions_expiry') as expiry_index_free,
    not exists (select from pg_catalog.pg_proc where pronamespace=api
      and proname='send_event_chat_photo') as public_rpc_free,
    not exists (select from pg_catalog.pg_proc where pronamespace=priv
      and proname in ('store_event_chat_photo','event_chat_photo_deleted')) as private_functions_free
  from ids
)
select (roles_present and schemas_present and authenticated_schema_usage and hmac_signature
    and pgcrypto_installed and auth_helpers and event_tables_present and event_column_types
    and message_fk_target and event_rls_enabled and authenticated_reads and message_insert_grants
    and message_delete_grant and event_read_policies and required_chat_policies and chat_rate_trigger
    and photo_table_free and writer_table_free and retractions_table_free and expiry_index_free
    and public_rpc_free and private_functions_free) as ready_to_install,
  checks.*,
  (pg_catalog.has_schema_privilege(api,'CREATE') and pg_catalog.has_schema_privilege(priv,'CREATE')
    and pg_catalog.has_schema_privilege(ext,'USAGE')
    and exists (select from hmac_fn where pg_catalog.has_function_privilege(oid,'EXECUTE'))
    and exists (select from cols where tbl='event_chat_messages' and col='id'
      and pg_catalog.has_column_privilege(rel,attnum,'REFERENCES'))) is true as installer_privileges_review_ok,
  (exists (select from messages) and not exists (select from pg_catalog.pg_attribute a join messages m on m.oid=a.attrelid
    where a.attnum>0 and not a.attisdropped and a.attnotnull and not a.atthasdef
      and a.attidentity='' and a.attgenerated='' and a.attname not in ('event_id','author_id','body')))
    as message_defaults_review_ok,
  -- The optional authenticated-only suspension guard restricts UPDATE.
  -- It cannot broaden any of the five required chat policies.
  (required_chat_policies and (select count(*)=5 from chat_policies where not (
    polname='suspension_update_guard' and polcmd='w' and not polpermissive
    and cardinality(polroles)=1 and actor=any(polroles)))) as policy_scope_review_ok,
  exists (select from pg_catalog.pg_roles where oid=actor and not rolbypassrls and not rolsuper
    and not exists (select from event_tables where relowner=actor and not relforcerowsecurity))
    as authenticated_rls_review_ok
from checks, ids;
