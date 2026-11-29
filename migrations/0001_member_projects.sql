-- Owner-applied migration. Back up D1 before running against production.
-- The Worker does not apply this migration automatically.
CREATE TABLE IF NOT EXISTS catalog_omissions (member_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS profile_updates (
  seq INTEGER PRIMARY KEY, member_id TEXT NOT NULL, request_id TEXT NOT NULL,
  day TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(member_id, request_id)
);
ALTER TABLE profile_updates ADD COLUMN kind TEXT NOT NULL DEFAULT 'legacy' CHECK (kind IN ('legacy', 'project'));
ALTER TABLE profile_updates ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE profile_updates ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1));
CREATE INDEX IF NOT EXISTS profile_update_feed ON profile_updates(member_id, kind, deleted, seq);
CREATE TABLE member_projects (
  member_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  links TEXT NOT NULL DEFAULT '[]',
  revision INTEGER NOT NULL DEFAULT 1
);
