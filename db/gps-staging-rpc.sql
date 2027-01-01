-- Existing reviewed public interfaces, stop and purge as of 2026-12-23.
-- Never expose an unversioned raw-coordinate writer while bootstrapping.
-- The precision draft replaces the disabled private signature in this transaction.
create function private.update_live_location(share uuid,lat double precision,lon double precision,accuracy double precision default null)
returns boolean language sql security definer set search_path='' as $$select false$$;
revoke all on function private.update_live_location(uuid,double precision,double precision,double precision)
 from public,anon,authenticated;

CREATE FUNCTION private.purge_expired_live_locations()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare removed integer;
begin
 delete from public.live_location_shares
 where expires_at <= now() or stopped_at is not null;
 get diagnostics removed = row_count;
 return removed;
end $function$;

CREATE FUNCTION private.stop_live_location(share uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 update public.live_location_shares set stopped_at=now(),latitude=null,longitude=null,accuracy_m=null
 where id=share and sender_id=auth.uid() and stopped_at is null;
 return found;
end $function$;

CREATE FUNCTION public.my_active_live_locations()
 RETURNS TABLE(share_id uuid, recipient_id uuid, expires_at timestamp with time zone, updated_at timestamp with time zone)
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select * from private.my_active_live_locations()
$function$;

CREATE FUNCTION public.read_live_location(share uuid)
 RETURNS TABLE(latitude double precision, longitude double precision, accuracy_m double precision, updated_at timestamp with time zone, expires_at timestamp with time zone)
 LANGUAGE sql
 SET search_path TO ''
AS $function$select * from private.read_live_location(share)$function$;

CREATE FUNCTION public.start_live_location(target uuid, duration_minutes integer)
 RETURNS uuid
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.start_live_location(target,duration_minutes)$function$;

CREATE FUNCTION public.stop_live_location(share uuid)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.stop_live_location(share)$function$;

CREATE FUNCTION public.update_live_location(share uuid, lat double precision, lon double precision, accuracy double precision DEFAULT NULL::double precision)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.update_live_location(share,lat,lon,accuracy)$function$;

revoke all on function private.purge_expired_live_locations(),
 private.start_live_location(uuid,integer),private.my_active_live_locations(),
 private.read_live_location(uuid),private.stop_live_location(uuid),
 public.start_live_location(uuid,integer),public.my_active_live_locations(),
 public.read_live_location(uuid),public.stop_live_location(uuid),
 public.update_live_location(uuid,double precision,double precision,double precision)
 from public,anon,authenticated;
grant execute on function
 private.start_live_location(uuid,integer),private.my_active_live_locations(),
 private.read_live_location(uuid),private.stop_live_location(uuid),
 public.start_live_location(uuid,integer),public.my_active_live_locations(),
 public.read_live_location(uuid),public.stop_live_location(uuid),
 public.update_live_location(uuid,double precision,double precision,double precision)
 to authenticated;
