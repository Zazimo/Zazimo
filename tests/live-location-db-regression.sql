-- Run as database administrator after migration 20261213071900.
-- No auth users, profiles, or shares are created. Synthetic JWT subject is local to transaction.
begin;
do $$ begin if exists(select 1 from auth.users where id in ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')) or exists(select 1 from public.profiles where id in ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002')) or exists(select 1 from public.live_location_shares where id='00000000-0000-4000-8000-000000000003') then raise exception 'Fixture collision'; end if; end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$ declare d integer; expected text; begin
 foreach d in array array[null::integer,-1,0,14,16,59,61,239,241,479,481,719,721,1439,1441,2147483647,15,60,240,480,720,1440] loop
 expected:=case when d in (15,60,240,480,720,1440) then 'Recipient unavailable' else 'Invalid duration' end;
 begin perform public.start_live_location('00000000-0000-4000-8000-000000000002',d); raise exception 'Unexpected success'; exception when others then if sqlerrm<>expected then raise exception 'Duration %, expected %, got %',d,expected,sqlerrm; end if; end;
 end loop;
 if exists(select 1 from public.read_live_location('00000000-0000-4000-8000-000000000003')) then raise exception 'Unexpected GPS read'; end if;
 if public.stop_live_location('00000000-0000-4000-8000-000000000003') is distinct from false then raise exception 'Unexpected revoke'; end if;
 if public.update_live_location('00000000-0000-4000-8000-000000000003',0,0,1) is distinct from false then raise exception 'Unexpected update'; end if;
 if exists(select 1 from public.my_active_live_locations()) then raise exception 'Unexpected recovery'; end if;
end $$;
reset role;
do $$ begin if has_function_privilege('anon','public.start_live_location(uuid,integer)','EXECUTE') or has_function_privilege('anon','public.read_live_location(uuid)','EXECUTE') or has_function_privilege('anon','public.stop_live_location(uuid)','EXECUTE') or has_function_privilege('anon','public.update_live_location(uuid,double precision,double precision,double precision)','EXECUTE') or has_function_privilege('anon','public.my_active_live_locations()','EXECUTE') then raise exception 'Unexpected anonymous privilege'; end if; end $$;
select '22 duration checks, 4 nonexistent-share checks, 5 anonymous privilege checks passed' as result;
rollback;
