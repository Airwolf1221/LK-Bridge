-- I1.2 (ADR 0096): sweeps that decide for themselves, legacy era dates, and the current-canon clean-up.
--
-- 1. The owner's decisions gain the Fix's lifecycle and a text-hash key. A Fix is `fixing` while its job runs, `fixed`
--    only once the job has finished and verified, and `fix_failed` (shown as open, with the error) when it failed. Each
--    decision also keeps `match_keys`: the normalised-text hashes of the passages it was taken on, so it survives the
--    passage moving or being re-ided and lapses only when the text really changes. SQLite cannot widen a CHECK, so the
--    table is rebuilt with every row kept.
CREATE TABLE inconsistency_decisions_new (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  item_key            TEXT NOT NULL,
  source              TEXT NOT NULL CHECK (source IN ('rule', 'agent')),
  decision            TEXT NOT NULL CHECK (decision IN ('intentional', 'dismissed', 'fixing', 'fixed', 'fix_failed')),
  subject             TEXT NOT NULL DEFAULT '',
  subject_key         TEXT NOT NULL DEFAULT '',
  summary             TEXT NOT NULL DEFAULT '',
  note                TEXT NOT NULL DEFAULT '',
  job_id              TEXT,
  proposal_id         TEXT,
  error               TEXT,
  match_keys          TEXT NOT NULL DEFAULT '[]',          -- JSON: `<kind>:<…>:h:<normalised text hash>` keys
  decided_at          INTEGER NOT NULL,
  decided_by          TEXT NOT NULL,
  PRIMARY KEY (project_id, item_key)
);
INSERT INTO inconsistency_decisions_new (project_id, item_key, source, decision, subject, subject_key, summary, note,
  job_id, decided_at, decided_by)
  SELECT project_id, item_key, source, decision, subject, subject_key, summary, note, job_id, decided_at, decided_by
  FROM inconsistency_decisions;
DROP TABLE inconsistency_decisions;
ALTER TABLE inconsistency_decisions_new RENAME TO inconsistency_decisions;
CREATE INDEX inconsistency_decisions_subject ON inconsistency_decisions (project_id, subject_key);

-- 2. Retired descriptions an agent declares (Part 4): who made it and on what basis (the pages and what changed).
ALTER TABLE retired_descriptions ADD COLUMN origin TEXT NOT NULL DEFAULT 'owner' CHECK (origin IN ('owner', 'agent'));
ALTER TABLE retired_descriptions ADD COLUMN principal_id TEXT;
ALTER TABLE retired_descriptions ADD COLUMN basis TEXT;               -- JSON: { pages: [ids], change: text }

-- 3. Reports with a kind and a decided side (Part 3). `basis`: newer | valid | canon_date | consensus | owner (NULL for
--    a question until the owner answers it). `answer`: the owner's answer to a question (JSON). `flipped`: the owner
--    swapped the decided side.
ALTER TABLE inconsistency_reports ADD COLUMN kind TEXT NOT NULL DEFAULT 'stale'
  CHECK (kind IN ('stale', 'authority_outdated', 'internal', 'unowned', 'question'));
ALTER TABLE inconsistency_reports ADD COLUMN basis TEXT;
ALTER TABLE inconsistency_reports ADD COLUMN question TEXT;
ALTER TABLE inconsistency_reports ADD COLUMN answer TEXT;
ALTER TABLE inconsistency_reports ADD COLUMN flipped INTEGER NOT NULL DEFAULT 0;

-- 4. Queue priority (Part 5): the digest of the subject's authority pages when it was checked, and the subjects put at
--    the front of the queue (by an agent's tool or the owner's control) until they are next checked.
ALTER TABLE inconsistency_sweep_checks ADD COLUMN authority_digest TEXT;
CREATE TABLE inconsistency_priorities (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  subject_key         TEXT NOT NULL,
  reason              TEXT NOT NULL DEFAULT '',
  requested_at        INTEGER NOT NULL,
  requested_by        TEXT NOT NULL,
  PRIMARY KEY (project_id, subject_key)
);

-- 5. Legacy era dates (Part 6): one row per legacy-era expression in a passage of an Authoritative page, as the last
--    scan found it, with its classification, its conversion, the canon check and the owner's decision. Keyed by the
--    passage's normalised text and the expression, so a decision is remembered per passage and date.
CREATE TABLE legacy_dates (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  key                 TEXT NOT NULL,                       -- ld_… (text hash + expression)
  page_id             TEXT NOT NULL,
  page_name           TEXT NOT NULL,
  document_id         TEXT,
  block_id            TEXT,
  field               TEXT,
  section             TEXT,
  passage_id          TEXT NOT NULL,
  text                TEXT NOT NULL,                       -- the passage as the scan read it
  expression          TEXT NOT NULL,                       -- "1E 300", "Highsun 3rd, 1E 160", "3E 48–49"
  kind                TEXT NOT NULL CHECK (kind IN ('provenance', 'claim')),
  heuristic_kind      TEXT NOT NULL CHECK (heuristic_kind IN ('provenance', 'claim')),
  reclassified        TEXT,                                -- JSON: { kind, reason, by, at } (an agent's reclassification)
  conversion          TEXT NOT NULL,                       -- JSON: the converted date, or why there is none
  canon               TEXT NOT NULL,                       -- JSON: the canon check (match, bound, mismatch, none)
  suggestion          TEXT,                                -- the date to write (NULL: nothing to suggest)
  corrected           TEXT,                                -- the passage with the suggestion in place (the pre-filled Fix)
  state               TEXT NOT NULL CHECK (state IN ('open', 'gone', 'fixing', 'accepted', 'rejected', 'fix_failed')),
  job_id              TEXT,
  error               TEXT,
  decided_at          INTEGER,
  decided_by          TEXT,
  first_seen_at       INTEGER NOT NULL,
  last_seen_at        INTEGER NOT NULL,
  PRIMARY KEY (project_id, key)
);
CREATE INDEX legacy_dates_state ON legacy_dates (project_id, state, kind);
CREATE INDEX legacy_dates_page ON legacy_dates (project_id, page_id);

-- 6. The current-canon clean-up (Part 8). The detection's findings per page (replaced at each scan), a page's total, the
--    proposals awaiting the owner, the owner's rejections (by text hash: never proposed again), and the small edits
--    agents made directly (each a job, on the Review page with Revert).
CREATE TABLE cleanup_findings (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  key                 TEXT NOT NULL,                       -- cf… hash of page, kind and normalised text
  page_id             TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('section', 'sentence', 'clause', 'legacy_date')),
  document_id         TEXT,
  block_id            TEXT,
  block_ids           TEXT NOT NULL DEFAULT '[]',          -- JSON: a section's heading and the blocks under it
  heading             TEXT,                                -- a section's heading (its path)
  section             TEXT,
  text                TEXT NOT NULL,                       -- the sentence or clause, or the section's text
  phrase              TEXT,                                -- the pattern that matched
  words               INTEGER NOT NULL,
  score               REAL NOT NULL,
  text_hash           TEXT NOT NULL,
  scanned_at          INTEGER NOT NULL,
  PRIMARY KEY (project_id, key)
);
CREATE INDEX cleanup_findings_page ON cleanup_findings (project_id, page_id);
CREATE TABLE cleanup_pages (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  page_id             TEXT NOT NULL,
  page_name           TEXT NOT NULL,
  total               REAL NOT NULL,
  findings            INTEGER NOT NULL,
  sections            INTEGER NOT NULL,
  scanned_at          INTEGER NOT NULL,
  PRIMARY KEY (project_id, page_id)
);
CREATE INDEX cleanup_pages_total ON cleanup_pages (project_id, total DESC);
CREATE TABLE cleanup_proposals (
  id                  TEXT PRIMARY KEY,                    -- cp_…
  project_id          TEXT NOT NULL REFERENCES projects (id),
  page_id             TEXT NOT NULL,
  page_name           TEXT NOT NULL,
  document_id         TEXT NOT NULL,
  edits               TEXT NOT NULL,                       -- JSON: the edits as proposed
  accounting          TEXT NOT NULL,                       -- JSON: the unique-content check and the agent's accounting
  flags               TEXT NOT NULL DEFAULT '[]',          -- JSON: why it is a proposal ("section", "moved", "no archive copy"…)
  headings            TEXT NOT NULL DEFAULT '[]',          -- JSON: the headings it removes (bulk accept by pattern)
  removed_text        TEXT NOT NULL,
  added_text          TEXT NOT NULL DEFAULT '',
  text_hash           TEXT NOT NULL,                       -- of the removed text (a rejection is remembered by it)
  reason              TEXT NOT NULL DEFAULT '',
  state               TEXT NOT NULL CHECK (state IN ('open', 'applying', 'applied', 'rejected', 'failed', 'superseded')),
  job_id              TEXT,
  error               TEXT,
  principal_id        TEXT NOT NULL,
  principal_label     TEXT NOT NULL,
  run                 TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  decided_at          INTEGER,
  decided_by          TEXT
);
CREATE INDEX cleanup_proposals_state ON cleanup_proposals (project_id, state, created_at);
CREATE INDEX cleanup_proposals_run ON cleanup_proposals (project_id, principal_id, run);
CREATE TABLE cleanup_rejections (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  text_hash           TEXT NOT NULL,
  proposal_id         TEXT NOT NULL,
  note                TEXT NOT NULL DEFAULT '',
  rejected_at         INTEGER NOT NULL,
  PRIMARY KEY (project_id, text_hash)
);
CREATE TABLE cleanup_edits (
  id                  TEXT PRIMARY KEY,                    -- ce_…
  project_id          TEXT NOT NULL REFERENCES projects (id),
  page_id             TEXT NOT NULL,
  page_name           TEXT NOT NULL,
  removed_text        TEXT NOT NULL,
  words               INTEGER NOT NULL,
  job_id              TEXT,
  state               TEXT NOT NULL CHECK (state IN ('running', 'done', 'failed')),
  error               TEXT,
  principal_id        TEXT NOT NULL,
  principal_label     TEXT NOT NULL,
  run                 TEXT NOT NULL,
  created_at          INTEGER NOT NULL
);
CREATE INDEX cleanup_edits_run ON cleanup_edits (project_id, principal_id, run);
CREATE INDEX cleanup_edits_created ON cleanup_edits (project_id, created_at);

-- 7. Small per-project values of the scans (when the legacy-date and clean-up scans last ran).
CREATE TABLE inconsistency_meta (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  key                 TEXT NOT NULL,
  value               TEXT NOT NULL,
  PRIMARY KEY (project_id, key)
);

-- 8. The stored digests of I1.1 (migration 5720) get their scheme and their authority pages' own digest. I1.2 changes
-- how some digests are made (part 1: a placeholder is never a name), so a digest is trusted only under the scheme it was
-- made by: every row stored before this migration is scheme 1 and is worked out again (by the background precompute, or
-- by the queue there and then), never served. `authority_digest` feeds the queue's "its authority pages changed".
ALTER TABLE inconsistency_subject_digests ADD COLUMN scheme INTEGER NOT NULL DEFAULT 1;
ALTER TABLE inconsistency_subject_digests ADD COLUMN authority_digest TEXT;
