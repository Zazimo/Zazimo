-- Issue #55: read-only assertion for the retired reservation experiment.
-- Does not remove legacy objects. If detected, stop and review separately.
DO $retired_absent$
BEGIN
  IF pg_catalog.to_regclass('private.pending_contact_reservations') IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'private' AND p.proname IN (
        'reserve_outbound_friend_contact',
        'record_pending_friend_reservation',
        'release_accepted_friend_reservation',
        'release_rejected_friend_reservation'
      )
    )
  THEN
    RAISE EXCEPTION 'Superseded contact reservation objects detected';
  END IF;
END $retired_absent$;
