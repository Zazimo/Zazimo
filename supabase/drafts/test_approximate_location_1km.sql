-- Issue #53: non-destructive verification for approximate_location_1km.
-- Run ONLY in a disposable database after loading the helper draft.
-- This file does not enable location sharing or modify real user records.
begin;
do $tests$
declare
  a record;
  b record;
  n integer;
begin
  select * into a from private.approximate_location_1km(48.137154, 11.576124);
  if a.latitude not between -90 and 90 or a.longitude not between -180 and 180 then
    raise exception 'Grid output outside coordinate bounds';
  end if;
  if abs(a.latitude-48.137154)>0.01 or abs(a.longitude-11.576124)>0.02 then
    raise exception 'Grid output unexpectedly far from input';
  end if;
  select * into b from private.approximate_location_1km(48.137154, 11.576124);
  if a.latitude is distinct from b.latitude or a.longitude is distinct from b.longitude then
    raise exception 'Grid output not deterministic';
  end if;
  for n in 1..4 loop
    case n
      when 1 then select * into a from private.approximate_location_1km(89.999,179.999);
      when 2 then select * into a from private.approximate_location_1km(-89.999,-179.999);
      when 3 then select * into a from private.approximate_location_1km(0,180);
      when 4 then select * into a from private.approximate_location_1km(0,-180);
    end case;
    if a.latitude not between -90 and 90 or a.longitude not between -180 and 180 then
      raise exception 'Edge case % outside coordinate bounds',n;
    end if;
  end loop;
  begin
    perform * from private.approximate_location_1km(91,0);
    raise exception 'Invalid latitude accepted';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'Invalid coordinates' then raise; end if;
  end;
  begin
    perform * from private.approximate_location_1km(0,181);
    raise exception 'Invalid longitude accepted';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'Invalid coordinates' then raise; end if;
  end;
  raise notice 'Approximate location helper smoke tests passed';
end;
$tests$;
rollback;

-- Still required before release:
-- authenticated role/permission tests; approximate-only persistence;
-- precise opt-in and atomic opt-out; blocked/expired/revoked access;
-- concurrent GPS updates; restart and cleanup cron.
