-- Draft only. Requires schema-draft.sql. No production entitlement writes.
begin;
create or replace function private.reconcile_test_subscription(
 p_event_id text,p_event_type text,p_customer_id text,p_subscription_id text,
 p_plan text,p_status text,p_paid_until timestamptz,p_snapshot_at timestamptz
) returns boolean language plpgsql security invoker set search_path='' as $$
declare v_user uuid; v_existing_user uuid;
begin
 if p_event_id is null or p_event_id not like 'evt_%' or p_subscription_id is null or p_subscription_id not like 'sub_%'
 or p_plan is null or p_plan not in ('monthly','yearly') or p_status is null or p_snapshot_at is null then
 raise exception 'Invalid test billing snapshot'; end if;
 select user_id into strict v_user from private.billing_test_customers where provider_customer_id=p_customer_id;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('billing-test:'||p_subscription_id,0));
 select user_id into v_existing_user from private.billing_test_subscriptions where provider_subscription_id=p_subscription_id;
 if v_existing_user is not null and v_existing_user<>v_user then raise exception 'Subscription ownership mismatch'; end if;
 insert into private.billing_test_events(provider_event_id,event_type) values(p_event_id,p_event_type) on conflict do nothing;
 if not found then return false; end if;
 insert into private.billing_test_subscriptions(provider_subscription_id,user_id,plan,provider_status,paid_until,updated_at)
 values(p_subscription_id,v_user,p_plan,p_status,p_paid_until,p_snapshot_at)
 on conflict(provider_subscription_id) do update set plan=excluded.plan,provider_status=excluded.provider_status,paid_until=excluded.paid_until,updated_at=excluded.updated_at
 where private.billing_test_subscriptions.updated_at<excluded.updated_at;
 return true;
end $$;
revoke all on function private.reconcile_test_subscription(text,text,text,text,text,text,timestamptz,timestamptz) from public,anon,authenticated;
commit;
-- Trusted caller must fetch authoritative test subscription state, validate paid period and serialize reconciliation; snapshot time alone is not a provider revision.
