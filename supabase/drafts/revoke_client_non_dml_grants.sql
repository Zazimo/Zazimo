-- Draft only. Review on an isolated project before applying.
-- Catalog audit 2026-12-16: anon and authenticated have these non-DML
-- table privileges on all three relations. RLS does not govern TRUNCATE.
-- PostgreSQL 17 also grants MAINTAIN; older versions have no such privilege.
-- Existing API DML/column grants and service-role permissions are untouched.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

-- REVOKE of a table privilege also revokes corresponding explicit
-- column grants from those grantees. Preserve column ACLs by refusing
-- direct client REFERENCES column grants before the table REVOKE.
-- Bound table locks; a reviewed deployment window must exclude other
-- privileged ACL/role administration.
lock table public.user_blocks, public.direct_messages, public.event_comments
 in share row exclusive mode nowait;
do $column_preflight$
begin
  if exists (
    select 1 from pg_catalog.pg_attribute a
    cross join lateral pg_catalog.aclexplode(a.attacl) acl
    where a.attrelid in ('public.direct_messages'::regclass,
                         'public.event_comments'::regclass,
                         'public.user_blocks'::regclass)
      and a.attnum>0 and not a.attisdropped
      and acl.grantee in ('anon'::regrole::oid,'authenticated'::regrole::oid)
      and acl.privilege_type='REFERENCES'
  ) then
    raise exception 'Unexpected column REFERENCES privilege: explicit client grant';
  end if;
end $column_preflight$;

revoke truncate, trigger, references
 on table public.direct_messages, public.event_comments, public.user_blocks
 from anon, authenticated;

-- Abort atomically if role inheritance or PUBLIC still grants these privileges.
do $verify$
declare
  rel regclass;
  client_role name;
  privilege_name text;
  checked_privileges text[] := array['TRUNCATE','TRIGGER','REFERENCES'];
begin
  if current_setting('server_version_num')::integer >= 170000 then
    execute 'revoke maintain on table public.direct_messages, public.event_comments, public.user_blocks from anon, authenticated';
    checked_privileges := array_append(checked_privileges, 'MAINTAIN');
  end if;
  foreach rel in array array['public.direct_messages'::regclass,
                              'public.event_comments'::regclass,
                              'public.user_blocks'::regclass] loop
    foreach client_role in array array['anon'::name,'authenticated'::name] loop
      foreach privilege_name in array checked_privileges loop
        if pg_catalog.has_table_privilege(client_role, rel, privilege_name) then
          raise exception 'Unexpected inherited table privilege: %, %, %',
            client_role, rel, privilege_name;
        end if;
      end loop;
      -- Even after direct table revocation, inherited or PUBLIC column
      -- grants may leave effective REFERENCES; refuse rather than modify
      -- unrelated role or column ACLs.
      if pg_catalog.has_any_column_privilege(client_role, rel, 'REFERENCES') then
        raise exception 'Unexpected column REFERENCES privilege: %, %',
          client_role, rel;
      end if;
    end loop;
  end loop;
end
$verify$;
commit;
