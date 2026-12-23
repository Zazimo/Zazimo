-- Read-only release evidence for #39, #15 and #55 (PostgreSQL 16/17).
-- Inspect catalogs only. Effective grants include PUBLIC and inherited rights.
-- Also inspect alternate member roles, even when their rights are not inherited.
-- The disposable fixture has no Auth user or profile tables. Check those only
-- where present. These checks do not replace the RLS and HTTP behavior tests.
WITH clients AS (
  SELECT oid, rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon','authenticated')
), reachable AS (
  SELECT c.rolname AS client, c.oid = r.oid AS direct, r.oid AS actor,
         r.rolsuper OR r.rolcreaterole OR r.rolbypassrls OR
         pg_catalog.has_parameter_privilege(r.oid,'session_replication_role','SET') AS elevated
  FROM clients c JOIN pg_catalog.pg_roles r ON pg_catalog.pg_has_role(c.oid,r.oid,'MEMBER')
), targets(relation) AS (
  VALUES ('public.direct_messages'), ('public.event_comments'), ('public.user_blocks'),
         ('public.friendships'), ('private.new_contact_log'), ('private.friend_request_log'),
         ('public.premium_entitlements'), ('private.account_suspensions'),
         ('auth.users'), ('public.profiles')
), rights AS (
  SELECT t.relation, c.oid AS relid, r.client, r.actor, r.direct,
         c.relkind='r' AND c.relrowsecurity AS rls,
         c.relowner=r.actor AS owns,
         pg_catalog.has_table_privilege(r.actor,c.oid,'SELECT') AS reads,
         pg_catalog.has_table_privilege(r.actor,c.oid,'DELETE') AS removes,
         pg_catalog.has_any_column_privilege(r.actor,c.oid,'SELECT') AS reads_any,
         pg_catalog.has_any_column_privilege(r.actor,c.oid,'INSERT') AS adds_any,
         pg_catalog.has_any_column_privilege(r.actor,c.oid,'UPDATE') AS edits_any,
         pg_catalog.has_table_privilege(r.actor,c.oid,'TRIGGER,TRUNCATE,REFERENCES')
           OR pg_catalog.has_any_column_privilege(r.actor,c.oid,'REFERENCES')
           OR CASE WHEN pg_catalog.current_setting('server_version_num')::integer >= 170000
                   THEN pg_catalog.has_table_privilege(r.actor,c.oid,'MAINTAIN')
                   ELSE false END AS auxiliary
  FROM targets t CROSS JOIN reachable r
  LEFT JOIN pg_catalog.pg_class c ON c.oid=pg_catalog.to_regclass(t.relation)
), dm_columns AS (
  SELECT a.attname,
         pg_catalog.has_column_privilege(r.actor,r.relid,a.attnum,'INSERT') AS can_insert,
         pg_catalog.has_column_privilege(r.actor,r.relid,a.attnum,'UPDATE') AS can_update
  FROM rights r JOIN pg_catalog.pg_attribute a ON a.attrelid=r.relid
  WHERE r.relation='public.direct_messages' AND r.direct AND r.client='authenticated'
    AND a.attnum>0 AND NOT a.attisdropped
), helpers(signature) AS (
  VALUES ('private.record_established_contact(uuid,uuid)'), ('private.guard_new_contacts()'),
         ('private.charge_inserted_contacts()'), ('private.guard_friend_request_rate()'),
         ('private.guard_pending_friend_insert()'), ('private.guard_accepted_friend_contact()')
), checks(check_name, passed) AS (
  SELECT 'client_roles', (SELECT count(*)=2 FROM clients) AND NOT EXISTS (
    SELECT 1 FROM reachable WHERE elevated)
  UNION ALL
  SELECT 'non_dml_' || relation, bool_and(relid IS NOT NULL AND NOT owns AND NOT auxiliary)
  FROM rights WHERE relation IN ('public.direct_messages','public.event_comments','public.user_blocks')
  GROUP BY relation
  UNION ALL
  SELECT 'event_comments_read', bool_and(reads) FROM rights
  WHERE relation='public.event_comments' AND direct AND client='authenticated'
  UNION ALL
  SELECT 'blocks_owner_dml', bool_and(rls AND NOT edits_any AND
    CASE WHEN client='anon' THEN NOT (reads_any OR adds_any OR removes)
         WHEN direct THEN reads AND removes AND
           (SELECT count(*)=2 FROM pg_catalog.pg_attribute a
            WHERE a.attrelid=r.relid AND a.attnum>0 AND NOT a.attisdropped
              AND a.attname IN ('blocker_id','blocked_id')
              AND pg_catalog.has_column_privilege(r.actor,r.relid,a.attnum,'INSERT'))
         ELSE true END)
  FROM rights r WHERE relation='public.user_blocks'
  UNION ALL
  SELECT 'dm_read_delete', bool_and(rls AND reads AND removes) FROM rights
  WHERE relation='public.direct_messages' AND direct AND client='authenticated'
  UNION ALL
  SELECT 'dm_no_anon_or_alternate_role_dml', bool_and(NOT (reads_any OR adds_any OR edits_any OR removes))
  FROM rights WHERE relation='public.direct_messages' AND (client='anon' OR NOT direct)
  UNION ALL
  SELECT 'dm_insert_only_message_fields',
    count(*) FILTER (WHERE attname IN ('id','sender_id','recipient_id','body','created_at','read_at'))=6
    AND bool_and(can_insert=(attname IN ('id','sender_id','recipient_id','body')))
  FROM dm_columns
  UNION ALL
  SELECT 'dm_update_only_read_at', count(*) FILTER (WHERE attname='read_at')=1
    AND bool_and(can_update=(attname='read_at')) FROM dm_columns
  UNION ALL
  SELECT 'friendship_client_boundary', bool_and(rls AND NOT owns AND
    NOT pg_catalog.has_table_privilege(actor,relid,'TRIGGER,TRUNCATE') AND
    CASE WHEN client='anon' THEN NOT (reads_any OR adds_any OR edits_any OR removes)
         WHEN direct THEN reads AND removes AND
           (SELECT count(*)=3 FROM pg_catalog.pg_attribute a
            WHERE a.attrelid=r.relid AND a.attnum>0 AND NOT a.attisdropped
              AND ((a.attname IN ('requester_id','recipient_id')
                    AND pg_catalog.has_column_privilege(r.actor,r.relid,a.attnum,'INSERT'))
                OR (a.attname='status'
                    AND pg_catalog.has_column_privilege(r.actor,r.relid,a.attnum,'UPDATE'))))
         ELSE true END)
  FROM rights r WHERE relation='public.friendships'
  UNION ALL
  SELECT 'private_ledgers', bool_and(relid IS NOT NULL AND rls AND NOT owns
    AND NOT (reads_any OR adds_any OR edits_any OR removes OR auxiliary))
  FROM rights WHERE relation IN ('private.new_contact_log','private.friend_request_log')
  UNION ALL
  SELECT 'server_owned_entitlements_and_suspensions', bool_and(relid IS NOT NULL AND rls AND NOT owns
    AND NOT (adds_any OR edits_any OR removes OR pg_catalog.has_table_privilege(actor,relid,'TRIGGER,TRUNCATE')))
  FROM rights WHERE relation IN ('public.premium_entitlements','private.account_suspensions')
  UNION ALL
  SELECT 'quota_helpers_private', bool_and(p.oid IS NOT NULL AND p.prosecdef
    AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=""']
    AND p.proowner<>r.actor AND NOT pg_catalog.has_function_privilege(r.actor,p.oid,'EXECUTE'))
  FROM helpers h CROSS JOIN reachable r
  LEFT JOIN pg_catalog.pg_proc p ON p.oid=pg_catalog.to_regprocedure(h.signature)
  UNION ALL
  SELECT 'auth_users_private', bool_and(NOT owns AND NOT (reads_any OR adds_any OR edits_any OR removes OR auxiliary))
  FROM rights WHERE relation='auth.users' AND relid IS NOT NULL HAVING count(*)>0
  UNION ALL
  SELECT 'profiles_rls', bool_and(rls AND NOT owns)
  FROM rights WHERE relation='public.profiles' AND relid IS NOT NULL HAVING count(*)>0
)
SELECT check_name, coalesce(passed,false) AS passed FROM checks ORDER BY check_name;
