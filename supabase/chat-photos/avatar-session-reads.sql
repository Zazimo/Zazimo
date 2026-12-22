-- Install once on a private avatars bucket after the authenticated reader ships.
-- Restrict existing SELECT policies without granting any new permissions.
-- File selection, deletion and owner library queries must keep working.
create policy avatars_session_access on storage.objects as restrictive
for select to authenticated
using (
  bucket_id is distinct from 'avatars' or (
    (select auth.uid()) is not null
    and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true'
    and not (select storage.allow_any_operation(array['object.sign','object.sign_many']))
    and (
      starts_with(objects.name, (select auth.uid())::text || '/')
      or exists (
        select from public.profiles p
        where p.avatar_path = objects.name and starts_with(objects.name, p.id::text || '/')
      )
    )
  )
);
