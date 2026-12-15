-- Draft: verify in staging before applying to the existing policy.
-- Keep the existing authenticated owner/member scope and private bucket unchanged.
begin;
set local lock_timeout = '3s';
alter policy community_photo_upload on storage.objects
with check (
  objects.bucket_id = 'community-photos'
  and (storage.foldername(objects.name))[2] = (select auth.uid())::text
  and (
    exists (
      select 1 from public.community_groups g
      where g.id::text = (storage.foldername(objects.name))[1]
        and g.owner_id = (select auth.uid())
    )
    or exists (
      select 1 from public.community_members m
      where m.group_id::text = (storage.foldername(objects.name))[1]
        and m.user_id = (select auth.uid())
    )
  )
);
commit;
