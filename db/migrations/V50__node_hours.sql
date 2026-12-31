-- Opening hours at natural sources (`[hours]`, hours.rs): when a place that
-- makes the source (restaurant, bar) is open, from OpenStreetMap. Filled by an
-- import; a junction without a row counts as always open.
CREATE TABLE geo.node_hours (
  node_id bigint PRIMARY KEY REFERENCES geo.nodes(id) ON DELETE CASCADE,
  -- 336 half hours of the week, Monday 0:00 local time first, bit 0 = lowest
  -- bit of byte 0; 1 = open.
  week bytea NOT NULL CHECK (octet_length(week) = 42)
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_app') THEN
    GRANT SELECT ON geo.node_hours TO elements_app;
  END IF;
END $$;
