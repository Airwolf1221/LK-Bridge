-- I1 (ADR 0094): inconsistencies: retired descriptions, agents' reports and sweeps, and the owner's decisions.
--
-- 1. Retired descriptions: the owner declares, on the dashboard, that a subject's description is retired (its terms,
--    "blonde", "blue-violet", and optionally what replaced them), naming the authority pages that say so. The nightly
--    audit then reports every sentence governed by the subject that still uses a term (`retired_description`). Kept in
--    the bridge's database rather than on the authority page's sidebar (ADR 0094 decision 1): no LegendKeeper write, no
--    pack change, editable at once, audited.
CREATE TABLE retired_descriptions (
  id                  TEXT PRIMARY KEY,                   -- rd_…
  project_id          TEXT NOT NULL REFERENCES projects (id),
  subject             TEXT NOT NULL,                      -- the subject's name as the owner wrote it
  identity_page_id    TEXT,                               -- the character's identity page, when the subject is one
  authority_page_ids  TEXT NOT NULL,                      -- JSON: the pages that say the description is retired
  terms               TEXT NOT NULL,                      -- JSON: the retired terms
  replacement         TEXT NOT NULL DEFAULT '',           -- what replaced them (shown with each finding)
  aliases             TEXT NOT NULL DEFAULT '[]',         -- JSON: more names claimed for the subject on every page
  note                TEXT NOT NULL DEFAULT '',
  active              INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at          INTEGER NOT NULL,
  created_by          TEXT NOT NULL,
  updated_at          INTEGER NOT NULL,
  updated_by          TEXT NOT NULL
);
CREATE INDEX retired_descriptions_project ON retired_descriptions (project_id, active);

-- 2. Agents' reports: one inconsistency an agent found in free prose, with its passages (from the full-text index), the
--    authority page, what conflicts, a suggested correction and its reasoning. Deduplicated by `dedupe_key` (the subject,
--    the passages and the conflict's aspect): a report matching an open, intentional or dismissed one is refused.
CREATE TABLE inconsistency_reports (
  id                  TEXT PRIMARY KEY,                   -- ir_…
  project_id          TEXT NOT NULL REFERENCES projects (id),
  subject             TEXT NOT NULL,
  subject_key         TEXT NOT NULL,                      -- page:<identity page id>, or name:<name key>
  aspect              TEXT NOT NULL,                      -- what is described ("hair colour")
  conflict            TEXT NOT NULL,
  reasoning           TEXT NOT NULL,
  authority_page_id   TEXT NOT NULL,
  passages            TEXT NOT NULL,                      -- JSON: each passage with its role and suggested correction
  dedupe_key          TEXT NOT NULL,
  state               TEXT NOT NULL CHECK (state IN ('open', 'intentional', 'dismissed', 'fixed')),
  principal_id        TEXT NOT NULL,
  principal_label     TEXT NOT NULL,
  run                 TEXT NOT NULL,                      -- the sweep run it came from (the per-run cap counts these)
  created_at          INTEGER NOT NULL
);
CREATE INDEX inconsistency_reports_project ON inconsistency_reports (project_id, state, subject_key);
CREATE INDEX inconsistency_reports_dedupe ON inconsistency_reports (project_id, dedupe_key);
CREATE INDEX inconsistency_reports_run ON inconsistency_reports (project_id, principal_id, run);

-- 3. The owner's decisions on every item of the Inconsistencies pane, whatever its source: a consistency finding (cf:…),
--    a retired-description finding (rd:…) or an agent's report (ir:…). Intentional and dismissed items are never
--    reported again; agents read them.
CREATE TABLE inconsistency_decisions (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  item_key            TEXT NOT NULL,
  source              TEXT NOT NULL CHECK (source IN ('rule', 'agent')),
  decision            TEXT NOT NULL CHECK (decision IN ('intentional', 'dismissed', 'fixed')),
  subject             TEXT NOT NULL DEFAULT '',
  subject_key         TEXT NOT NULL DEFAULT '',
  summary             TEXT NOT NULL DEFAULT '',           -- what the item said, kept for agents to read
  note                TEXT NOT NULL DEFAULT '',
  job_id              TEXT,                               -- the Fix's job
  decided_at          INTEGER NOT NULL,
  decided_by          TEXT NOT NULL,
  PRIMARY KEY (project_id, item_key)
);
CREATE INDEX inconsistency_decisions_subject ON inconsistency_decisions (project_id, subject_key);

-- 4. Sweeps: when each subject was last checked by an agent, and the digest of its passages then. A subject is due
--    again when the digest of its passages now differs (a page changed, a mention came or went).
CREATE TABLE inconsistency_sweep_checks (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  subject_key         TEXT NOT NULL,
  digest              TEXT NOT NULL,
  checked_at          INTEGER NOT NULL,
  principal_id        TEXT NOT NULL,
  principal_label     TEXT NOT NULL,
  run                 TEXT NOT NULL,
  PRIMARY KEY (project_id, subject_key)
);
