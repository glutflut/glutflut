-- The emblem of a find a permanent source carries (geo.finds.id; 0 none). No
-- reference: a find may go, its emblem then shows nothing.
ALTER TABLE game.keeps ADD COLUMN emblem bigint NOT NULL DEFAULT 0;
