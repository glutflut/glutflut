-- Since when a permanent source carries its find's emblem (the city's date;
-- NULL: unknown, as for those from before).
ALTER TABLE game.keeps ADD COLUMN emblem_day date;
