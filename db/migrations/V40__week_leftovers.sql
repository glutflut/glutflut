-- Leftovers below k in their day go on to the local week of their place
-- (analytics.rs, span 604800). Over a stop the open week buckets are saved
-- here (persons only as per-place hashes of a weekly pseudonym) and taken
-- back, deleted, at the next start. App role only: not for elements_read.
CREATE TABLE analytics.pending_week (
    region text PRIMARY KEY,
    saved_at timestamp with time zone NOT NULL,
    state jsonb NOT NULL
);

ALTER TABLE analytics.place_visits DROP CONSTRAINT place_visits_span_s_check;
ALTER TABLE analytics.place_visits ADD CONSTRAINT place_visits_span_s_check
    CHECK (span_s = ANY (ARRAY[3600, 86400, 604800]));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON analytics.pending_week TO elements_app;
  END IF;
END $$;
