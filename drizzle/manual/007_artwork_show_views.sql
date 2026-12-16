-- doncezart additive schema migration (manual)
-- Per-video switch for the YouTube view count shown on My Work. On by default.
-- Safe to run multiple times.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE artwork ADD COLUMN IF NOT EXISTS show_views boolean NOT NULL DEFAULT true;

COMMIT;
