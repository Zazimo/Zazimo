-- Draft #53. Apply only in an isolated test database or as part of the reviewed
-- precision migration. Deterministic roughly 1 km cells are NOT anonymity.
create or replace function private.approximate_location_1km(
  p_lat double precision, p_lon double precision
) returns table(latitude double precision, longitude double precision)
language plpgsql immutable set search_path = '' as $$
declare
  -- 20,038 meridional cells cover 180 degrees; use cell centers.
  lat_cells constant integer := 20038;
  band integer;
  center_lat double precision;
  lon_cells integer;
  lon_normal double precision;
  lon_index integer;
begin
  -- PostgreSQL sorts NaN above infinity; the bounds reject NaN and +/- infinity.
  if p_lat is null or p_lon is null
     or p_lat not between -90 and 90 or p_lon not between -180 and 180
  then raise exception 'Invalid coordinates'; end if;
  band := least(lat_cells-1, floor((p_lat+90)*lat_cells/180.0)::integer);
  center_lat := -90.0 + (band+0.5)*180.0/lat_cells;
  -- Equal-width longitude cells per latitude band. Canonicalize the dateline.
  lon_cells := greatest(1, round(40075.0*cos(radians(center_lat)))::integer);
  lon_normal := case when p_lon=180 then -180 else p_lon end;
  lon_index := least(lon_cells-1, floor((lon_normal+180)*lon_cells/360.0)::integer);
  -- At the exact poles longitude has no physical meaning.
  if abs(p_lat)=90 then lon_index := 0; end if;
  return query select center_lat,
    (-180.0 + (lon_index+0.5)*360.0/lon_cells)::double precision;
end $$;
revoke all on function private.approximate_location_1km(double precision,double precision) from public,anon,authenticated;
