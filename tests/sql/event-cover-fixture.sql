-- This fixture approximates only the relevant Supabase schemas and JWT context.
-- It is intentionally incompatible with production and must run in a disposable database.
do $$ begin
  if current_database() <> 'zazimo_cover_ci' then
    raise exception 'Dedicated disposable event cover test database required';
  end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema storage;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
-- Match the signed-claim interface used by the cover member restriction.
create function auth.jwt() returns jsonb language sql stable as $jwt$
  select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)
$jwt$;
grant execute on function auth.jwt() to anon,authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name,'/'))[1:cardinality(string_to_array(name,'/'))-1]
$$;
grant usage on schema auth,storage,public to anon,authenticated;
grant execute on function auth.uid(),storage.foldername(text) to anon,authenticated;

create table public.events(id uuid primary key,organizer_id uuid not null,group_id uuid);
alter table public.events enable row level security;
grant select on public.events to authenticated;
create policy visible_events on public.events for select to authenticated using(true);
-- Simulate the production restrictive blocked-pair event visibility rule.
create policy hide_blocked_pair on public.events as restrictive for select to authenticated using (
  not (auth.uid()='00000000-0000-4000-8000-000000000003'::uuid
       and organizer_id='00000000-0000-4000-8000-000000000001'::uuid)
);
create table storage.buckets(id text primary key,name text not null,public boolean not null,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(
  id bigint generated always as identity primary key,
  bucket_id text not null references storage.buckets(id),
  name text not null,
  created_at timestamptz not null default now(),
  unique(bucket_id,name)
);
alter table storage.objects enable row level security;
grant select,insert,update,delete on storage.objects to authenticated,anon;
grant usage,select on all sequences in schema storage to authenticated,anon;
insert into public.events values
  ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001',null),
  ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002',null);
-- Existing unrelated private bucket must stay unchanged.
insert into storage.buckets values ('event-attachments','event-attachments',false,12345,array['application/pdf']);
