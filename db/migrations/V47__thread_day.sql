-- Longest thread ([thread]) per region, local day and side, for the side's usual
-- length. No players in it. `day`: days since 1970-01-01 in the region's time.
CREATE TABLE game.thread_day (
    region text NOT NULL,
    day integer NOT NULL,
    fire_m real NOT NULL,
    water_m real NOT NULL,
    PRIMARY KEY (region, day)
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON game.thread_day TO elements_app;
  END IF;
END $$;
