\set ON_ERROR_STOP on
-- A mistaken second application must abort without altering the installed schema.
select public.assert_waitlist_test(to_regprocedure('public.event_waitlist_action(uuid,text)') is not null,'candidate remains installed');
select public.assert_waitlist_test((select count(*) from pg_trigger where tgrelid='public.event_participants'::regclass and not tgisinternal and tgname in ('enforce_event_participant_capacity','trg_event_capacity','validate_event_join_trigger'))=3,'legacy attendance triggers preserved');
select public.assert_waitlist_test((select count(*) from pg_trigger where tgrelid='public.events'::regclass and not tgisinternal and tgname in ('prevent_event_capacity_below_attendance','trg_capacity_update','protect_coordinator_event_identity'))=3,'legacy event triggers preserved');
select public.assert_waitlist_test(not exists(select 1 from public.events e where capacity < (select count(*) from public.event_participants p where p.event_id=e.id)),'capacity preserved after repeated migration rejection');
