-- Ratings ("Wie ist es hier?") per focus place instead of per junction: persons
-- counted, stored from 3 on, leftovers pooled hour -> day -> week (analytics.rs).
-- analytics.perception stays as it is, no longer written.
CREATE TABLE analytics.rating (
    region text NOT NULL,
    place text NOT NULL,
    start timestamp with time zone NOT NULL,
    span_s integer NOT NULL CHECK (span_s = ANY (ARRAY[3600, 86400, 604800])),
    synthetic boolean DEFAULT false NOT NULL,
    category text NOT NULL,
    -- persons who chose the category; persons = all who rated in the span
    count integer NOT NULL CHECK (count > 0),
    persons integer NOT NULL CHECK (persons >= 3),
    PRIMARY KEY (region, place, start, span_s, synthetic, category)
);

-- Daily counters behind the public mood map (per cell of about 170 m, deleted
-- after 8 days) and the city's questions (cell 0). Not for elements_read.
CREATE TABLE analytics.mood_day (
    region text NOT NULL,
    day date NOT NULL,
    cell bigint NOT NULL,
    category text NOT NULL,
    synthetic boolean DEFAULT false NOT NULL,
    count integer NOT NULL CHECK (count > 0),
    PRIMARY KEY (region, day, cell, category, synthetic)
);

-- Distinct persons per street segment and hour (from k on): the exports are by
-- the hour, and persons of quarter hours don't add up.
CREATE TABLE analytics.dwell_persons (
    region text NOT NULL,
    edge_id bigint NOT NULL,
    hour_start timestamp with time zone NOT NULL,
    synthetic boolean DEFAULT false NOT NULL,
    persons integer NOT NULL CHECK (persons > 0),
    PRIMARY KEY (region, edge_id, hour_start, synthetic)
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON analytics.rating, analytics.mood_day, analytics.dwell_persons TO elements_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_read') THEN
    GRANT SELECT ON analytics.rating, analytics.dwell_persons TO elements_read;
    REVOKE ALL ON analytics.mood_day FROM elements_read;
  END IF;
END $$;
