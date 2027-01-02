-- Days with XP in this campaign before `day`: Rückenwind for the first ones
-- (`[progression] newcomer_days`). Until now only "any XP before today" was
-- known: those count as one day, level 3 and up as past it.
ALTER TABLE game.players ADD COLUMN xp_days smallint NOT NULL DEFAULT 0 CHECK (xp_days >= 0);
UPDATE game.players SET xp_days = CASE WHEN xp_prev >= 600 THEN 100 ELSE 1 END WHERE xp_prev > 0;
