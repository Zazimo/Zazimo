-- Only in the isolated PostgreSQL fixture, after base cover and race tests.
do $$ begin
  if current_database()<>'zazimo_cover_ci' then raise exception 'Disposable database required'; end if;
end $$;
create table auth.users(id uuid primary key);
insert into auth.users values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002');
-- Synthetic broad policy demonstrates that the restrictive gateway guard wins,
-- without changing unrelated bucket behavior.
create policy fixture_broad_upload on storage.objects for insert to authenticated with check(true);
