-- Draft helper for issue #53. NOT deployed. No table/function behavior is changed.
-- Rough 1 km grid, latitude-adjusted longitude; rejects invalid inputs.
-- This helper alone does NOT enforce privacy. Integration must happen inside
-- private.update_live_location before any raw coordinates are persisted.
create or replace function private.approximate_location_1km(
  p_lat double precision, p_lon double precision
) returns table(latitude double precision, longitude double precision)
language plpgsql immutable set search_path = ''
as $$
declare
  lat_step constant double precision := 1.0 / 111.32;
  lat_bucket double precision;
  lon_step double precision;
  lon_bucket double precision;
begin
  if p_lat is null or p_lon is null
     or not isfinite(p_lat) or not isfinite(p_lon)
     or p_lat < -90 or p_lat > 90 or p_lon < -180 or p_lon > 180
  then raise exception 'Invalid coordinates'; end if;
  lat_bucket := greatest(-90.0, least(90.0, round((p_lat / lat_step)::numeric)::double precision * lat_step));
  -- Avoid undefined longitude precision near the poles.
  lon_step := least(360.0, 1.0 / greatest(0.001, 111.32 * abs(cos(radians(lat_bucket)))));
  lon_bucket := round((p_lon / lon_step)::numeric)::double precision * lon_step;
  lon_bucket := mod(mod(lon_bucket + 180.0, 360.0) + 360.0, 360.0) - 180.0;
  return query select lat_bucket, lon_bucket;
end;
$$;

-- Read-only assertion-style test to run in a rollback-only test transaction
-- after the helper is installed in a disposable environment:
-- select * from private.approximate_location_1km(48.137154,11.576124);
-- select * from private.approximate_location_1km(89.999,179.999);
-- select * from private.approximate_location_1km(-89.999,-179.999);
-- select * from private.approximate_location_1km(0,180);
-- select * from private.approximate_location_1km(0,-180);
-- NOTE: The grid is deterministic and NOT anonymity protection by itself.
-- Add server-side mode, atomic opt-in/out and storage enforcement before merge.
