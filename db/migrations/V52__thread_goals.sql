-- Threads as goals (campaign.rs): 'thread' the longest a side spins (m),
-- 'threadtime' minutes in which its longest has at least `thread_m`.
ALTER TABLE game.chapters ADD COLUMN thread_m integer CHECK (thread_m > 0);
ALTER TABLE game.chapters DROP CONSTRAINT chapters_goal_check;
ALTER TABLE game.chapters ADD CONSTRAINT chapters_goal_check
    CHECK (goal IN ('claims', 'fronts', 'finds', 'points', 'area', 'hold', 'moods', 'thread', 'threadtime')
           AND (goal <> 'threadtime' OR thread_m IS NOT NULL));
ALTER TABLE game.network_campaigns ADD COLUMN thread_m integer CHECK (thread_m > 0);
ALTER TABLE game.network_campaigns DROP CONSTRAINT network_campaigns_goal_check;
ALTER TABLE game.network_campaigns ADD CONSTRAINT network_campaigns_goal_check
    CHECK (goal IN ('claims', 'points', 'thread', 'threadtime')
           AND (goal <> 'threadtime' OR thread_m IS NOT NULL));
