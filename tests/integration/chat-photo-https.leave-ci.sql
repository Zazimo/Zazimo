\if :{?zazimo_disposable_pair}
\else
  \echo 'Requires the isolated pair runner'
  select 1/0;
\endif
select 1/(:'HOST'='127.0.0.1' and :'zazimo_disposable_pair'='local-only')::int;
-- Disposable runner only. Never apply on hosted Supabase. Enrollment and coordinator assignments
-- stay administrator-only. Leaving removes just the caller's attendance row.
do $leave$
begin
  if coalesce(inet_server_addr()::text,'') !~ '^(127[.]|10[.]|172[.](1[6-9]|2[0-9]|3[01])[.]|192[.]168[.])' or
     current_database() not in ('postgres','zazimo_chat_staging_test') or
     current_user <> 'postgres' or exists (select from auth.users) or
     to_regclass('private.chat_staging_marker') is null then
    raise exception 'Missing isolated chat staging marker';
  end if;
  if (select scope from private.chat_staging_marker) is distinct from 'activity-chat-v1'
    or not exists(select from pg_class where oid='public.event_participants'::regclass
      and relrowsecurity)
    or exists(select from pg_policy where polrelid='public.event_participants'::regclass
      and polcmd in ('d','*') and polpermissive)
    or has_any_column_privilege('authenticated','public.event_participants','INSERT,UPDATE')
    or has_table_privilege('authenticated','public.event_participants','TRUNCATE') then
    raise exception 'Unexpected staging attendance schema or grants';
  end if;

  create policy leave_own_activity on public.event_participants for delete to authenticated
    using (user_id=(select auth.uid()));
  grant delete on public.event_participants to authenticated;
  notify pgrst,'reload schema';
end $leave$;
