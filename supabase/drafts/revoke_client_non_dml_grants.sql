-- Draft only. Review on an isolated project before applying.
-- Catalog audit 2026-12-16: anon and authenticated have these non-DML
-- table privileges on all three relations. RLS does not govern TRUNCATE.
-- Existing API DML/column grants and service-role permissions are untouched.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

revoke truncate, trigger, references
 on table public.direct_messages, public.event_comments, public.user_blocks
 from anon, authenticated;

-- Abort atomically if role inheritance or PUBLIC still grants these privileges.
do $verify$
declare
  rel regclass;
  client_role name;
  privilege_name text;
begin
  foreach rel in array array['public.direct_messages'::regclass,
                              'public.event_comments'::regclass,
                              'public.user_blocks'::regclass] loop
    foreach client_role in array array['anon'::name,'authenticated'::name] loop
      foreach privilege_name in array array['TRUNCATE','TRIGGER','REFERENCES'] loop
        if pg_catalog.has_table_privilege(client_role, rel, privilege_name) then
          raise exception 'Unexpected inherited table privilege: %, %, %',
            client_role, rel, privilege_name;
        end if;
      end loop;
    end loop;
  end loop;
end
$verify$;
commit;
