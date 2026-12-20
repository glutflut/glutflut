-- How a permanent source looks (kit of form, colour, sign: shared `looks`;
-- 0 the usual one). For show only.
ALTER TABLE game.keeps ADD COLUMN look smallint NOT NULL DEFAULT 0 CHECK (look >= 0);
