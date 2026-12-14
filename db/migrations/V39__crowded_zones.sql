-- Crowded zones (the city marks them in the editor) and the push half of the
-- steering experiment: per crowded zone and hotspot slot, who left it and who
-- came in, with or without an active random hotspot nearby (hotspot.rs).
ALTER TABLE geo.zones ADD COLUMN crowded boolean NOT NULL DEFAULT false;

CREATE TABLE analytics.crowd_visits (
    region text NOT NULL,
    zone_id text NOT NULL,
    slot_start timestamp with time zone NOT NULL,
    synthetic boolean NOT NULL DEFAULT false,
    exposed boolean NOT NULL,
    inside integer NOT NULL CHECK (inside >= 0),
    left_zone integer NOT NULL CHECK (left_zone >= 0),
    nearby integer NOT NULL CHECK (nearby >= 0),
    entered integer NOT NULL CHECK (entered >= 0),
    PRIMARY KEY (region, zone_id, slot_start, synthetic)
);

CREATE INDEX crowd_visits_slot_idx ON analytics.crowd_visits (region, slot_start);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON analytics.crowd_visits TO elements_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_read') THEN
    GRANT SELECT ON analytics.crowd_visits TO elements_read;
  END IF;
END $$;
