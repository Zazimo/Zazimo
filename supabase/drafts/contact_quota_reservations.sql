-- Issue #55: RETIRED, NEVER INSTALL.
-- The approved rule counts first DM or accepted friendship, not initiation.
-- The experimental reservation design is preserved in Git history at
-- 95e7856e3bce502dc48aebc05a7a9982899e9b10 (this same path).
-- Keep this fail-closed tombstone so old deployment instructions cannot
-- accidentally create the incompatible reservation schema.
-- Use unified_contact_on_accept.sql only after its release gates are met.
DO $retired$
BEGIN
  RAISE EXCEPTION 'Superseded contact reservation draft: installation prohibited'
    USING ERRCODE = '0A000';
END $retired$;
