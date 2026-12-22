-- Only the fresh CLI stack owned by chat-photo-https.pair.sh. The bucket
-- and all test files are created through the local Storage API.
\set ON_ERROR_STOP on
select 1/(:'HOST'='127.0.0.1' and :'PORT'='54322'
  and :'zazimo_disposable_pair'='local-only' and current_database()='postgres'
  and current_user='postgres')::int;
begin;
do $guard$
begin
  if coalesce(inet_server_addr()::text,'') !~ '^(127[.]|10[.]|172[.](1[6-9]|2[0-9]|3[01])[.]|192[.]168[.])'
    or (select scope from private.chat_staging_marker) is distinct from 'activity-chat-v1'
    or exists(select from auth.users) or exists(select from storage.buckets)
    or exists(select from storage.objects) then
    raise exception 'An empty disposable Supabase pair stack is required';
  end if;
end $guard$;

-- Reproduce the baseline private bucket policies. The account can select
-- its own current avatar with the same profile upsert as the web app.
create policy avatars_current on storage.objects for select to authenticated
  using (bucket_id='avatars' and exists (
    select from public.profiles p where p.avatar_path=objects.name));
create policy avatars_upload on storage.objects for insert to authenticated
  with check (bucket_id='avatars' and split_part(name,'/',1)=(select auth.uid())::text);
create policy avatars_update on storage.objects for update to authenticated
  using (bucket_id='avatars' and split_part(name,'/',1)=(select auth.uid())::text)
  with check (bucket_id='avatars' and split_part(name,'/',1)=(select auth.uid())::text);
create policy avatars_delete on storage.objects for delete to authenticated
  using (bucket_id='avatars' and split_part(name,'/',1)=(select auth.uid())::text);
grant insert(id,avatar_path),update(id,avatar_path) on public.profiles to authenticated;
create policy avatar_profile_insert on public.profiles for insert to authenticated
  with check (id=(select auth.uid()) and starts_with(avatar_path,id::text || '/'));
create policy avatar_profile_update on public.profiles for update to authenticated
  using (id=(select auth.uid()))
  with check (id=(select auth.uid()) and starts_with(avatar_path,id::text || '/'));
commit;
-- No billing in this disposable database. Only the test administrator may
-- grant an entitlement, and each user may read only their own row.
create table public.premium_entitlements(user_id uuid primary key,valid_until timestamptz not null);
alter table public.premium_entitlements enable row level security;
revoke all on public.premium_entitlements from public,anon,authenticated;
grant select on public.premium_entitlements to authenticated;
create policy entitlement_own on public.premium_entitlements for select to authenticated
  using (user_id=(select auth.uid()));
\ir ../../supabase/chat-photos/profile-photo-limit.sql
\ir ../../supabase/chat-photos/profile-visibility.sql
\ir ../../supabase/chat-photos/avatar-session-reads.sql
