-- Draft only; apply on isolated staging after review.
-- A BEFORE INSERT trigger fires even for ON CONFLICT DO NOTHING. A successful
-- no-op can therefore consume a free like without creating a like row.
-- AFTER INSERT still executes in the same transaction, but only for inserted rows.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
-- Hold the writer/trigger-DDL lock before inspecting the trigger catalog.
-- Fail immediately on a busy table instead of checking a stale trigger then
-- waiting to replace it. The lock is held until this migration commits.
lock table public.profile_photo_likes in share row exclusive mode nowait;
do $migration$
declare
  current_trigger record;
begin
  select tgtype,tgfoid,tgenabled,tgqual,tgnargs into current_trigger
  from pg_catalog.pg_trigger
  where tgrelid='public.profile_photo_likes'::regclass
    and tgname='photo_like_quota' and not tgisinternal;
  if not found or current_trigger.tgfoid <> 'private.guard_photo_like_quota()'::regprocedure
    or current_trigger.tgenabled <> 'O' or current_trigger.tgtype not in (7,5)
    or current_trigger.tgqual is not null or current_trigger.tgnargs<>0 then
    raise exception 'Unexpected photo-like quota trigger; review current schema';
  end if;
  -- UPSERT updates must not become an alternative write path. The current
  -- client can insert/delete its likes but has no UPDATE column grants.
  if pg_catalog.has_any_column_privilege('authenticated','public.profile_photo_likes','UPDATE')
     or pg_catalog.has_any_column_privilege('anon','public.profile_photo_likes','UPDATE') then
    raise exception 'Unexpected client UPDATE privilege; review like permissions';
  end if;
  -- A quota cannot be authoritative if the app can suppress ordinary
  -- triggers, mutate its private ledger or grant itself Premium. Include
  -- non-inherited membership: SET ROLE can reach grants missed by a direct
  -- has_table_privilege('authenticated', ...) check. Fail closed on drift;
  -- this migration deliberately does not repair unrelated role grants.
  if pg_catalog.current_setting('session_replication_role') not in ('origin','local')
     or exists (
       select 1
       from pg_catalog.pg_roles a cross join pg_catalog.pg_roles p
       where a.rolname in ('anon','authenticated')
         and pg_catalog.pg_has_role(a.oid,p.oid,'MEMBER')
         and (
           p.rolsuper or p.rolbypassrls or p.rolcreaterole
           or pg_catalog.has_parameter_privilege(p.oid,'session_replication_role','SET')
           or exists (
             select 1 from pg_catalog.pg_class c
             where c.oid in ('public.profile_photo_likes'::regclass,
               'private.photo_like_log'::regclass,'public.premium_entitlements'::regclass)
               and c.relowner=p.oid
           )
           or pg_catalog.has_table_privilege(p.oid,'public.profile_photo_likes','UPDATE,TRUNCATE,TRIGGER')
           or pg_catalog.has_any_column_privilege(p.oid,'public.profile_photo_likes','UPDATE')
           or pg_catalog.has_table_privilege(p.oid,'private.photo_like_log','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
           or pg_catalog.has_any_column_privilege(p.oid,'private.photo_like_log','INSERT,UPDATE')
           or pg_catalog.has_table_privilege(p.oid,'public.premium_entitlements','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
           or pg_catalog.has_any_column_privilege(p.oid,'public.premium_entitlements','INSERT,UPDATE')
         )
     ) then
    raise exception 'Unexpected photo-like quota authority; review app role grants';
  end if;
  -- Do not overwrite an independently changed guard. Accept only the inspected
  -- original body or this exact candidate (ignoring formatting whitespace).
  if not exists (
    select 1 from pg_catalog.pg_proc p where p.oid=current_trigger.tgfoid
      and p.prosecdef
      and pg_catalog.regexp_replace(p.prosrc,'[[:space:]]','','g') in (
        pg_catalog.regexp_replace($original$
 declare uid uuid:=auth.uid();
 begin
  if uid is null or new.user_id<>uid then raise exception 'Invalid user'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('photo-like:'||uid::text,0));
  if not exists(select 1 from public.premium_entitlements e where e.user_id=uid and e.valid_until>now())
     and (select count(*) from private.photo_like_log l where l.user_id=uid and l.created_at>now()-interval '24 hours')>=5 then
    raise exception 'Free: daily photo like limit reached';
  end if;
  insert into private.photo_like_log(user_id) values(uid);
  return new;
 end
$original$,'[[:space:]]','','g'),
        pg_catalog.regexp_replace($candidate$
 declare uid uuid:=auth.uid();
 begin
  if uid is null or new.user_id<>uid then raise exception 'Invalid user'; end if;
  if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
    raise exception 'Photo like quota requires read committed isolation';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('photo-like:'||uid::text,0));
  if not exists(select 1 from public.premium_entitlements e where e.user_id=uid and e.valid_until>now())
     and (select count(*) from private.photo_like_log l where l.user_id=uid and l.created_at>now()-interval '24 hours')>=5 then
    raise exception 'Free: daily photo like limit reached';
  end if;
  insert into private.photo_like_log(user_id) values(uid);
  return new;
 end
$candidate$,'[[:space:]]','','g'),
        pg_catalog.regexp_replace($timed_candidate$
 declare uid uuid:=auth.uid(); decision_at timestamptz;
 begin
  if uid is null or new.user_id<>uid then raise exception 'Invalid user'; end if;
  if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
    raise exception 'Photo like quota requires read committed isolation';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('photo-like:'||uid::text,0));
  decision_at := pg_catalog.clock_timestamp();
  if not exists(select 1 from public.premium_entitlements e where e.user_id=uid and e.valid_until>decision_at)
     and (select count(*) from private.photo_like_log l where l.user_id=uid and l.created_at>decision_at-interval '24 hours')>=5 then
    raise exception 'Free: daily photo like limit reached';
  end if;
  insert into private.photo_like_log(user_id,created_at) values(uid,decision_at);
  return new;
 end
$timed_candidate$,'[[:space:]]','','g'))
  ) then raise exception 'Unexpected photo-like quota function; review current schema'; end if;
  if current_trigger.tgtype=7 then
    execute 'create or replace trigger photo_like_quota after insert on public.profile_photo_likes for each row execute function private.guard_photo_like_quota()';
  end if;
end
$migration$;
-- Advisory locks serialize decisions but cannot refresh an older transaction
-- snapshot. Match the unified-contact candidate and fail closed for real writes
-- under unsupported isolation. AFTER INSERT conflict no-ops still do not charge.
-- Use a single actual decision timestamp after the owner lock for entitlement,
-- rolling-window count and ledger insertion, not transaction start time.
create or replace function private.guard_photo_like_quota()
 returns trigger language plpgsql security definer set search_path to ''
as $function$
 declare uid uuid:=auth.uid(); decision_at timestamptz;
 begin
  if uid is null or new.user_id<>uid then raise exception 'Invalid user'; end if;
  if pg_catalog.current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
    raise exception 'Photo like quota requires read committed isolation';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('photo-like:'||uid::text,0));
  decision_at := pg_catalog.clock_timestamp();
  if not exists(select 1 from public.premium_entitlements e where e.user_id=uid and e.valid_until>decision_at)
     and (select count(*) from private.photo_like_log l where l.user_id=uid and l.created_at>decision_at-interval '24 hours')>=5 then
    raise exception 'Free: daily photo like limit reached';
  end if;
  insert into private.photo_like_log(user_id,created_at) values(uid,decision_at);
  return new;
 end
$function$;
revoke all on function private.guard_photo_like_quota() from public,anon,authenticated;
commit;
