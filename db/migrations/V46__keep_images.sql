-- Own images of permanent sources (`[keep] images`), seen by others once
-- approved. Tied to the source, not to a player: only its ticket hash, as in
-- game.keeps. Deleted with the source (keep.rs `write`) or when refused.
CREATE TABLE game.keep_images (
    region text NOT NULL,
    -- Ticket hash of the source (game.keeps.ticket).
    keep bytea NOT NULL,
    -- Random, new with every image sent: the address of the image.
    id bigint NOT NULL UNIQUE,
    approved boolean NOT NULL DEFAULT false,
    -- Reports since it was last checked; the first hides an image until then.
    reported int NOT NULL DEFAULT 0,
    -- Checked again after a report: further ones don't hide it.
    checked boolean NOT NULL DEFAULT false,
    image bytea NOT NULL,
    made timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (region, keep)
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'elements_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON game.keep_images TO elements_app;
  END IF;
END $$;
