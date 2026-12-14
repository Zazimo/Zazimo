create function private.finalize_own_deletion(expected_user uuid,requested timestamptz,confirmation text)
returns text language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
begin
 if u is null or u is distinct from expected_user or confirmation is distinct from 'DELETE' or requested is null then return 'invalid'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('deletion-request:'||u::text,0));
 perform 1 from auth.users where id=u for update;
 if not found then return 'invalid'; end if;
 perform 1 from private.account_deletion_requests where user_id=u and requested_at=requested for update;
 if not found then return 'invalid'; end if;
 if not exists(select 1 from auth.sessions where user_id=u and id=sid and created_at>requested and created_at>now()-interval '5 minutes' and oauth_client_id is null and (not_after is null or not_after>now()))
 or not exists(select 1 from jsonb_array_elements(auth.jwt()->'amr') a where a->>'method'='password' and (a->>'timestamp')::bigint>=extract(epoch from now()-interval '5 minutes'))
 then return 'reauth'; end if;
 if exists(select 1 from private.platform_admins where user_id=u)
 or exists(select 1 from public.premium_entitlements where user_id=u and valid_until>now())
 or exists(select 1 from auth.mfa_factors where user_id=u and status='verified') then return 'review'; end if;
 if exists(select 1 from public.events where organizer_id=u) or exists(select 1 from public.community_groups where owner_id=u) then return 'ownership'; end if;
 if exists(select 1 from storage.objects where owner_id=u::text or owner=u or split_part(name,'/',1)=u::text) then return 'files'; end if;
 delete from auth.users where id=u;
 if not found then raise exception 'Deletion incomplete'; end if;
 return 'deleted';
end $$;
create function public.finalize_own_deletion(expected_user uuid,requested timestamptz,confirmation text) returns text language sql security invoker set search_path='' as $$select private.finalize_own_deletion(expected_user,requested,confirmation)$$;
revoke all on function private.finalize_own_deletion(uuid,timestamptz,text),public.finalize_own_deletion(uuid,timestamptz,text) from public,anon;
grant execute on function private.finalize_own_deletion(uuid,timestamptz,text),public.finalize_own_deletion(uuid,timestamptz,text) to authenticated;