-- Several maps per post (posts.rs), one per look (card.rs): the post's
-- pictures list "card" becomes {"map": <look>}; the card keeps only the frame.
UPDATE game.posts p SET
    pictures = CASE
        WHEN p.pictures IS NULL THEN jsonb_build_array(jsonb_build_object('map', coalesce(p.card ->> 'look', 'plan')))
        ELSE (SELECT jsonb_agg(CASE WHEN e = '"card"'::jsonb
                                    THEN jsonb_build_object('map', coalesce(p.card ->> 'look', 'plan'))
                                    ELSE e END ORDER BY i)
              FROM jsonb_array_elements(p.pictures) WITH ORDINALITY AS x(e, i))
    END,
    card = p.card - 'look'
WHERE p.card IS NOT NULL;

-- A draft's pictures in order: the JPEGs, own alt texts ('' for a map, its
-- alt comes from the texts), and the kind: a look or 'own'. Replaces image,
-- extra, extra_alt and card_at (left for now, dropped later).
ALTER TABLE game.post_runs
    ADD COLUMN pics bytea[],
    ADD COLUMN pic_alt text[],
    ADD COLUMN pic_kind text[];

UPDATE game.post_runs r SET pics = x.pics, pic_alt = x.alt, pic_kind = x.kind
FROM (
    SELECT id, array_agg(p ORDER BY o) AS pics, array_agg(a ORDER BY o) AS alt, array_agg(k ORDER BY o) AS kind
    FROM (
        SELECT r.id, e.p, coalesce(r.extra_alt[e.i], '') AS a, 'own' AS k,
               e.i + CASE WHEN r.image IS NOT NULL AND e.i > coalesce(r.card_at, 0) THEN 1 ELSE 0 END AS o
        FROM game.post_runs r, unnest(r.extra) WITH ORDINALITY AS e(p, i)
        UNION ALL
        SELECT r.id, r.image, '', coalesce(r.results -> 'card' ->> 'look', 'plan'), coalesce(r.card_at, 0) + 1
        FROM game.post_runs r WHERE r.image IS NOT NULL
    ) y
    GROUP BY id
) x
WHERE x.id = r.id;
