-- Exact Storage policy expressions observed in read-only production catalog on 2027-01-01.
-- Real local Storage tables and auth.uid(); group/post fixture is deliberately scoped, not full production parity.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('community-photos','community-photos',false,5242880,ARRAY['image/jpeg','image/png','image/webp']);
create policy community_photo_upload on storage.objects for insert to authenticated with check (
  bucket_id='community-photos'
  and (storage.foldername(name))[2]=(select auth.uid())::text
  and (
    exists(select 1 from public.community_groups g where g.id::text=(storage.foldername(g.name))[1] and g.owner_id=(select auth.uid()))
    or exists(select 1 from public.community_members m where m.group_id::text=(storage.foldername(objects.name))[1] and m.user_id=(select auth.uid()))
  )
);
create policy community_photo_read on storage.objects for select to authenticated using (
  bucket_id='community-photos' and exists(select 1 from public.community_posts p where p.photo_path=objects.name)
);
create policy community_photo_remove on storage.objects for delete to authenticated using (
  bucket_id='community-photos' and (storage.foldername(name))[2]=(select auth.uid())::text
);
