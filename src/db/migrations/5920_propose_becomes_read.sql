-- DASH-4 (issue #326): the `propose` scope has gone. It belonged to the proposals queue, removed with the job engine in
-- W7a.5 (ADR 0145), and only `write` may write now. The owner decided (24 December 2026) that a stored `propose`
-- becomes `read`, never `write`.
--
-- A connection's scope is its profile's: grants and tokens point at a profile (`profile_id`) and keep no scope of
-- their own (their `scope` columns are the OAuth scopes, `mcp` and `offline_access`). So the two places a policy scope
-- is kept are a profile's (`agent_profiles.scope`, removed profiles included) and the default for new connections
-- (`policy_settings` key `default_scope`, stored as JSON). Each one changed gets an audit_log row, by `system`, before
-- it changes. The CHECK list on `agent_profiles.scope` stays as it is; the code reads any value it doesn't know as
-- `read`.
INSERT INTO audit_log (at, actor, action, target, before, after)
  SELECT CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'system', 'profile.set_scope', id,
         json_object('scope', 'propose'), json_object('scope', 'read', 'via', 'migration 5920 (DASH-4)')
    FROM agent_profiles WHERE scope = 'propose' ORDER BY created_at, id;

UPDATE agent_profiles SET scope = 'read', updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
  WHERE scope = 'propose';

INSERT INTO audit_log (at, actor, action, target, before, after)
  SELECT CAST(strftime('%s', 'now') AS INTEGER) * 1000, 'system', 'policy.set_default_scope', 'default_scope',
         json_object('scope', 'propose'), json_object('scope', 'read', 'via', 'migration 5920 (DASH-4)')
    FROM policy_settings WHERE key = 'default_scope' AND value = '"propose"';

UPDATE policy_settings SET value = '"read"', updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
       updated_by = 'system'
  WHERE key = 'default_scope' AND value = '"propose"';

-- An INSERT … SELECT that found nothing still leaves audit_log an AUTOINCREMENT row at 0 in sqlite_sequence; with an
-- empty audit log (a new database) that row is taken out again, so nothing else changes.
DELETE FROM sqlite_sequence WHERE name = 'audit_log' AND seq = 0 AND NOT EXISTS (SELECT 1 FROM audit_log);
