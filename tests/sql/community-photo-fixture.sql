-- Disposable fixture for the existing group-photo upload rule.
do $$ begin
  if current_database() <> 'zazimo_community_photo_ci' then raise exception 'Disposable database required'; end if;
end $$;
create role authenticated nologin;
create role anon nologin;
create schema storage;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name,'/'))[1:cardinality(string_to_array(name,'/'))-1]
$$;
grant usage on schema storage,auth,public to authenticated,anon;
grant execute on function auth.uid(),storage.foldername(text) to authenticated,anon;
create table public.community_groups(id uuid primary key,name text not null,owner_id uuid not null);
create table public.community_members(group_id uuid,user_id uuid,primary key(group_id,user_id));
alter table public.community_groups enable row level security;
alter table public.community_members enable row level security;
grant select on public.community_groups,public.community_members to authenticated;
create policy groups_read on public.community_groups for select to authenticated using(true);
create policy members_read on public.community_members for select to authenticated using(user_id=(select auth.uid()));
create table storage.objects(bucket_id text not null,name text not null,primary key(bucket_id,name));
alter table storage.objects enable row level security;
grant insert on storage.objects to authenticated,anon;
create policy community_photo_upload on storage.objects for insert to authenticated with check (
  bucket_id='community-photos'
  and (storage.foldername(name))[2]=(select auth.uid())::text
  and (
    exists(select 1 from public.community_groups g where g.id::text=(storage.foldername(g.name))[1] and g.owner_id=(select auth.uid()))
    or exists(select 1 from public.community_members m where m.group_id::text=(storage.foldername(objects.name))[1] and m.user_id=(select auth.uid()))
  )
);
-- Separate owner, member, nonmember; group owner deliberately has no member row.
insert into public.community_groups values
 ('10000000-0000-4000-8000-000000000001','Synthetic group','00000000-0000-4000-8000-000000000001'),
 ('10000000-0000-4000-8000-000000000002','Another group','00000000-0000-4000-8000-000000000003');
insert into public.community_members values ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
-- Confirm the old rule rejects the intended owner-only scenario.
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);
do $$ begin
  begin
    insert into storage.objects values ('community-photos','10000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001/before.jpg');
    raise exception 'Expected the original rule to reject this owner-only fixture';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
