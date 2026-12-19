-- Who took a permanent source (keep.rs): the level of the player of the other
-- side, 0 when unknown (a claim from another region); null: it went another
-- way. No player and no place. Told to the owner with the points, then gone.
ALTER TABLE game.keep_pot ADD COLUMN by_level smallint CHECK (by_level BETWEEN 0 AND 100);
