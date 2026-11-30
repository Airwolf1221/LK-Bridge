-- Gemini and deleting a profile (ADR 0008 amendment 1, ADR 0081 amendment 6).
--
-- 1. A profile kind `gemini` (the consumer Gemini app's custom MCP apps). The kind column's CHECK cannot be changed in
--    place, so the table is rebuilt.
-- 2. A soft delete: `deleted_at` hides a profile from every list and picker, but the row stays, so the revoked and
--    removed connections, the journal, the audit log and the review queue keep the profile's id and label. The label is
--    unique among live profiles only (a partial unique index), so a deleted profile's label can be made again: the
--    default personal-access-token profile, `claude-code`, is recreated on demand.
--
-- Grants and personal access tokens point at agent_profiles (profile_id REFERENCES agent_profiles, no ON DELETE action,
-- so dropping the table can cascade into nothing). Consent codes (auth_codes.profile_id) and history (the journal, jobs,
-- proposals, the review queue and the tombstones) hold its ids and labels with no foreign key.
--
-- SQLite's usual rebuild turns foreign_keys OFF first, but that pragma does nothing inside a transaction and the runner
-- runs every migration in one. The same guarantee comes from `defer_foreign_keys`: the table's rows are copied to a
-- plain table, the old table dropped (the children's references are counted as violations, to be settled at commit),
-- the new table created under its final name and the rows put back (each one settles its children's references), and
-- the copy dropped. The runner then runs `foreign_key_check` and rolls the whole migration back on any dangling
-- reference. test/unit/migration-5300.test.ts checks every row of every table before and after, and the rollback.
-- hint: the rebuild of agent_profiles keeps every row; a dangling profile_id on a grant or token would roll it back.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE agent_profiles_copy AS SELECT * FROM agent_profiles;
DROP TABLE agent_profiles;

CREATE TABLE agent_profiles (
  id                   TEXT PRIMARY KEY,
  label                TEXT NOT NULL COLLATE NOCASE,
  kind                 TEXT NOT NULL CHECK (kind IN ('claude', 'chatgpt', 'gemini', 'claude-code', 'other')),
  scope                TEXT NOT NULL CHECK (scope IN ('read', 'propose', 'write')),
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  show_low_level_tools INTEGER NOT NULL DEFAULT 0 CHECK (show_low_level_tools IN (0, 1)),
  -- Unix milliseconds the owner deleted the profile; NULL while it is live.
  deleted_at           INTEGER
);

INSERT INTO agent_profiles (id, label, kind, scope, created_at, updated_at, show_low_level_tools, deleted_at)
  SELECT id, label, kind, scope, created_at, updated_at, show_low_level_tools, NULL FROM agent_profiles_copy;
DROP TABLE agent_profiles_copy;

CREATE UNIQUE INDEX agent_profiles_live_label ON agent_profiles (label COLLATE NOCASE) WHERE deleted_at IS NULL;
