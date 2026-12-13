-- DRAFT ONLY: not deployed; test billing must never update production entitlements.
begin;
create schema if not exists private;
create table if not exists private.billing_test_customers (
 user_id uuid primary key references auth.users(id) on delete cascade,
 provider_customer_id text not null unique,
 created_at timestamptz not null default now()
);
create table if not exists private.billing_test_events (
 provider_event_id text primary key,
 event_type text not null,
 processed_at timestamptz not null default now()
);
create table if not exists private.billing_test_subscriptions (
 provider_subscription_id text primary key,
 user_id uuid not null references private.billing_test_customers(user_id) on delete cascade,
 plan text not null check (plan in ('monthly','yearly')),
 provider_status text not null,
 paid_until timestamptz,
 updated_at timestamptz not null default now()
);
alter table private.billing_test_customers enable row level security;
alter table private.billing_test_events enable row level security;
alter table private.billing_test_subscriptions enable row level security;
revoke all on private.billing_test_customers, private.billing_test_events, private.billing_test_subscriptions from public, anon, authenticated;
commit;
