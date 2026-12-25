-- Notices of the operator for many regions (broadcasts.rs, admin page): like
-- game.notices, but aimed at all regions, one shard's, a list, or those with a
-- tag. The admin page writes the same row (same id) to every shard it concerns.
-- The id is random and large: the app remembers seen notices by number, so it
-- must match across shards and never meet an id of game.notices.
CREATE TABLE game.broadcasts (
    id bigint PRIMARY KEY CHECK (id >= 1099511627776 AND id < 9007199254740992),
    scope text NOT NULL CHECK (scope IN ('all', 'shard', 'regions', 'tags')),
    regions text[] NOT NULL DEFAULT '{}',
    tags text[] NOT NULL DEFAULT '{}',
    names jsonb NOT NULL,
    url text CHECK (url IS NULL OR url ~ '^https?://'),
    starts timestamptz NOT NULL,
    ends timestamptz NOT NULL,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (ends > starts),
    CHECK (scope <> 'regions' OR cardinality(regions) > 0),
    CHECK (scope <> 'tags' OR cardinality(tags) > 0)
);
CREATE INDEX broadcasts_ends_idx ON game.broadcasts (ends);

-- Tags of regions, set on the admin page. `indoor` is never stored: it follows
-- from the region's rule set.
CREATE TABLE ops.region_tags (
    region text NOT NULL,
    tag text NOT NULL CHECK (tag ~ '^[a-z0-9][a-z0-9-]{0,29}$' AND tag <> 'indoor'),
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (region, tag)
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON game.broadcasts, ops.region_tags TO elements_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_read') THEN
    GRANT SELECT ON game.broadcasts, ops.region_tags TO elements_read;
  END IF;
END $$;
