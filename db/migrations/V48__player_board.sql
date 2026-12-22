-- A player's published standing in a region (score.rs: others' points appear
-- late), so a restart doesn't empty the day's list. Only what the ranking
-- already showed: the local days and points, and the quarter of an hour the
-- whole side was published (the same for everyone of it).
ALTER TABLE game.player_region ADD COLUMN board jsonb;
