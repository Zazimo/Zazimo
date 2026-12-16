-- Draft only; apply on isolated staging after review.
-- A BEFORE INSERT trigger fires even for ON CONFLICT DO NOTHING. A successful
-- no-op can therefore consume a free like without creating a like row.
-- AFTER INSERT still executes in the same transaction, but only for inserted rows.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';
do $migration$
declare
  current_trigger record;
begin
  select tgtype,tgfoid,tgenabled into current_trigger
  from pg_catalog.pg_trigger
  where tgrelid='public.profile_photo_likes'::regclass
    and tgname='photo_like_quota' and not tgisinternal;
  if not found or current_trigger.tgfoid <> 'private.guard_photo_like_quota()'::regprocedure
    or current_trigger.tgenabled <> 'O' or current_trigger.tgtype not in (7,5) then
    raise exception 'Unexpected photo-like quota trigger; review current schema';
  end if;
  -- UPSERT updates must not become an alternative write path. The current
  -- client can insert/delete its likes but has no UPDATE column grants.
  if pg_catalog.has_any_column_privilege('authenticated','public.profile_photo_likes','UPDATE')
     or pg_catalog.has_any_column_privilege('anon','public.profile_photo_likes','UPDATE') then
    raise exception 'Unexpected client UPDATE privilege; review like permissions';
  end if;
  if current_trigger.tgtype=7 then
    execute 'create or replace trigger photo_like_quota after insert on public.profile_photo_likes for each row execute function private.guard_photo_like_quota()';
  end if;
end
$migration$;
commit;
