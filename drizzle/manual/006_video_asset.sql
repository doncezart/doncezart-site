-- doncezart additive schema migration (manual)
-- Uploaded videos: the original goes to R2 in chunks, then ffmpeg makes several
-- smaller qualities (HLS) from it in the background. One row per upload; artworks
-- and Discovery items point at it. Safe to run multiple times.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS video_asset (
	id            text PRIMARY KEY,
	status        text NOT NULL DEFAULT 'uploading', -- uploading | preparing | queued | processing | ready | failed
	filename      text NOT NULL,
	size_bytes    bigint NOT NULL,
	source_key    text NOT NULL,
	upload_id     text,
	width         integer,
	height        integer,
	duration      double precision,
	poster_url    text,
	preview_url   text,
	master_key    text,                              -- set once at least one set of qualities is playable
	renditions    jsonb NOT NULL DEFAULT '[]'::jsonb,
	progress      integer NOT NULL DEFAULT 0,
	error         text,
	attempts      integer NOT NULL DEFAULT 0,
	heartbeat_at  timestamptz NOT NULL DEFAULT now(),
	created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS video_asset_status_idx ON video_asset (status, created_at);

ALTER TABLE artwork ADD COLUMN IF NOT EXISTS video_asset_id text REFERENCES video_asset(id) ON DELETE SET NULL;
ALTER TABLE discovery_item ADD COLUMN IF NOT EXISTS video_asset_id text REFERENCES video_asset(id) ON DELETE SET NULL;

COMMIT;
