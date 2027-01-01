\set ON_ERROR_STOP on
-- All mutations below run in the disposable database, never on a hosted project.
create function public.assert_waitlist_test(ok boolean, description text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',description;end if;end $$;
grant execute on function public.assert_waitlist_test(boolean,text) to authenticated;
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000001','join')->>'position'='1','first member queues');
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000001','join')->>'position'='1','retry is idempotent');
do $$ begin
 begin perform * from private.event_waitlist;raise exception 'queue SELECT leaked';exception when insufficient_privilege then null;end;
 begin perform * from private.event_waitlist_promotions;raise exception 'promotion SELECT leaked';exception when insufficient_privilege then null;end;
 begin perform private.promote_event_waitlist('10000000-0000-4000-8000-000000000001');raise exception 'private promote leaked';exception when insufficient_privilege then null;end;
 begin insert into private.event_waitlist_promoting values(txid_current(),'10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');raise exception 'promotion guard writable';exception when insufficient_privilege then null;end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000001','join')->>'position'='2','second queues behind first');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000001','status')->>'state'='full','nonqueued user has no position');
do $$ begin
 begin insert into public.event_participants(event_id,user_id) values('10000000-0000-4000-8000-000000000001',auth.uid());raise exception 'direct join bypassed queue';exception when check_violation then null;end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
delete from public.event_participants where event_id='10000000-0000-4000-8000-000000000001' and user_id=auth.uid();
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000001','status')->>'state'='joined','first gets seat');
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000001','leave')->>'state'='joined','queue leave cannot cancel promoted attendance');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000001','status')->>'position'='1','second remains queued');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
delete from public.event_participants where event_id='10000000-0000-4000-8000-000000000001' and user_id=auth.uid();
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000001','status')->>'state'='joined','second gets seat after first leaves');

-- Queue leave, owner removal and increased capacity.
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000002','join')->>'state'='waiting','waitlist B');
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000002','leave')->>'state'='full','voluntary leave');
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000003','join')->>'position'='1','capacity queue');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
update public.events set capacity=2 where id='10000000-0000-4000-8000-000000000003';
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000003','status')->>'state'='joined','expansion promotes');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000003','join')->>'position'='1','next waits');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
delete from public.event_participants where event_id='10000000-0000-4000-8000-000000000003' and user_id='00000000-0000-4000-8000-000000000002';
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000003','status')->>'state'='joined','owner removal promotes');
-- Old direct join still works on a vacant activity.
insert into public.event_participants(event_id,user_id) values('10000000-0000-4000-8000-000000000005',auth.uid());
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000005','status')->>'state'='joined','vacant direct join retained');

-- A blocked candidate cannot be promoted. Its private receipt is unavailable.
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000004','join')->>'position'='1','blocked-candidate initial queue');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000005',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000004','join')->>'position'='2','eligible next queues');
reset role;
insert into public.user_blocks values('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000004');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
delete from public.event_participants where event_id='10000000-0000-4000-8000-000000000004' and user_id=auth.uid();
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000004','status')->>'state'='unavailable','blocked state hidden');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000005',true);
select public.assert_waitlist_test(public.event_waitlist_action('10000000-0000-4000-8000-000000000004','status')->>'state'='joined','eligible next promoted');
reset role;
select public.assert_waitlist_test((select count(*) from private.event_waitlist_promotions where event_id='10000000-0000-4000-8000-000000000001')=2,'exactly two promotion receipts');
select public.assert_waitlist_test((select count(*) from private.event_waitlist_promotions where event_id='10000000-0000-4000-8000-000000000004')=1,'no blocked promotion receipt');
select public.assert_waitlist_test(not exists(select 1 from private.event_waitlist_promoting),'no leaked promotion guard');
select public.assert_waitlist_test(not exists(select 1 from public.events e where e.capacity<(select count(*) from public.event_participants p where p.event_id=e.id)),'all capacity invariants');
select public.assert_waitlist_test(not has_function_privilege('anon','public.event_waitlist_action(uuid,text)','EXECUTE'),'anonymous RPC denied');
rollback;
