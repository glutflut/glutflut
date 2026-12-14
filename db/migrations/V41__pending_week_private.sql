-- analytics' default privileges give elements_read (dashboard) SELECT on new
-- tables; the saved week buckets are for the app only.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_read') THEN
    REVOKE ALL ON analytics.pending_week FROM elements_read;
  END IF;
END $$;
