-- Disposable group journey fixture; catalog-informed core grants and membership RLS.
-- Not a production migration or a full reproduction of quota/suspension/Storage rules.
create table public.community_groups(
 id uuid primary key default gen_random_uuid(),owner_id uuid not null references public.profiles(id),
 name text not null,description text not null default '',city text not null default '',
 created_at timestamptz not null default now(),latitude double precision,longitude double precision
);
create table public.community_members(
 group_id uuid not null references public.community_groups(id) on delete cascade,
 user_id uuid not null references public.profiles(id),primary key(group_id,user_id)
);
create table public.community_posts(
 id uuid primary key default gen_random_uuid(),group_id uuid not null references public.community_groups(id) on delete cascade,
 author_id uuid not null references public.profiles(id),body text not null,
 created_at timestamptz not null default now(),photo_path text
);
alter table public.community_groups enable row level security;
alter table public.community_members enable row level security;
alter table public.community_posts enable row level security;
grant select on public.community_groups to authenticated;
grant insert(owner_id,name,description,city) on public.community_groups to authenticated;
grant select,insert,delete on public.community_members to authenticated;
grant select on public.community_posts to authenticated;
grant insert(author_id,body,group_id,photo_path) on public.community_posts to authenticated;
create policy group_read on public.community_groups for select to authenticated using(true);
create policy group_create on public.community_groups for insert to authenticated with check(owner_id=(select auth.uid()));
create policy member_read on public.community_members for select to authenticated using(user_id=(select auth.uid()));
create policy owner_member_read on public.community_members for select to authenticated using(
 exists(select 1 from public.community_groups g where g.id=group_id and g.owner_id=(select auth.uid())));
create policy member_join on public.community_members for insert to authenticated with check(user_id=(select auth.uid()));
create policy member_leave on public.community_members for delete to authenticated using(user_id=(select auth.uid()));
create policy member_block_guard on public.community_members as restrictive for insert to authenticated with check(
 exists(select 1 from public.community_groups g where g.id=group_id and private.visit_pair_allowed((select auth.uid()),g.owner_id)));
create policy post_read on public.community_posts for select to authenticated using(
 exists(select 1 from public.community_groups g where g.id=group_id and g.owner_id=(select auth.uid())) or
 exists(select 1 from public.community_members m where m.group_id=community_posts.group_id and m.user_id=(select auth.uid())));
create policy post_block_read on public.community_posts as restrictive for select to authenticated using(private.visit_pair_allowed((select auth.uid()),author_id));
create policy post_write on public.community_posts for insert to authenticated with check(
 author_id=(select auth.uid()) and
 (exists(select 1 from public.community_groups g where g.id=group_id and g.owner_id=(select auth.uid())) or
 exists(select 1 from public.community_members m where m.group_id=community_posts.group_id and m.user_id=(select auth.uid()))));
create policy post_block_write on public.community_posts as restrictive for insert to authenticated with check(
 exists(select 1 from public.community_groups g where g.id=group_id and private.visit_pair_allowed((select auth.uid()),g.owner_id)));
