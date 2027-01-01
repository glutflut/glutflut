-- Campaigns of many regions (network.rs, admin page), beside each region's own
-- chapters: aimed like game.broadcasts, the same row with the same id on every
-- shard it concerns. `mode` each: every region races for itself towards its own
-- target; shared (one goal for all) is kept for later.
CREATE TABLE game.network_campaigns (
    id bigint PRIMARY KEY CHECK (id >= 1099511627776 AND id < 9007199254740992),
    scope text NOT NULL CHECK (scope IN ('all', 'shard', 'regions', 'tags')),
    regions text[] NOT NULL DEFAULT '{}',
    tags text[] NOT NULL DEFAULT '{}',
    mode text NOT NULL DEFAULT 'each' CHECK (mode IN ('each', 'shared')),
    names jsonb NOT NULL,
    story jsonb,
    goal text NOT NULL CHECK (goal IN ('claims', 'points')),
    -- Least target per side; a busy region gets more (its last two weeks).
    target integer NOT NULL CHECK (target > 0),
    starts timestamptz NOT NULL,
    ends timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (ends > starts),
    CHECK (scope <> 'regions' OR cardinality(regions) > 0),
    CHECK (scope <> 'tags' OR cardinality(tags) > 0)
);
CREATE INDEX network_campaigns_ends_idx ON game.network_campaigns (ends);

-- A region's race, from its start on: the target it got, totals per side.
CREATE TABLE game.network_progress (
    id bigint NOT NULL REFERENCES game.network_campaigns (id) ON DELETE CASCADE,
    region text NOT NULL,
    target integer NOT NULL CHECK (target > 0),
    fire bigint NOT NULL DEFAULT 0,
    water bigint NOT NULL DEFAULT 0,
    fire_at timestamptz,
    water_at timestamptz,
    PRIMARY KEY (id, region)
);

-- Regions whose editors don't take part.
CREATE TABLE game.network_out (
    id bigint NOT NULL REFERENCES game.network_campaigns (id) ON DELETE CASCADE,
    region text NOT NULL,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id, region)
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON game.network_campaigns, game.network_progress, game.network_out TO elements_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_read') THEN
    GRANT SELECT ON game.network_campaigns, game.network_progress, game.network_out TO elements_read;
  END IF;
END $$;
