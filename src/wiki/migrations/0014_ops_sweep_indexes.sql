-- OPS (ADR 0123 amendment, 15 December): indexes for "the latest revision that changed an entity", which the nightly
-- sweep reads for every candidate entity (`wiki_sweep next`) and for the entity it records (`record`).
--
-- The existing indexes on facts, documents and blocks are partial (`WHERE deleted = 0`), but this question must count
-- deleted rows too (a retraction or a deleted passage is a change), so it could use none of them: each entity scanned the
-- whole facts and blocks tables, and `next` held the event loop for about 45 s on the live wiki. These are whole-table
-- indexes ending in `updated_rev`, so each MAX is an index seek.
--
-- Only indexes: every record is carried forward untouched, and nothing needs a re-import.

CREATE INDEX facts_subject_rev ON facts (subject_id, updated_rev);
CREATE INDEX documents_entity_rev ON documents (entity_id, updated_rev);
CREATE INDEX blocks_document_rev ON blocks (document_id, updated_rev);

-- The Wiki review page's open findings, newest first (`GET /api/admin/wiki/findings`): read in id order from this
-- index and stopped at the page, instead of reading and sorting every open finding's row. It took 2.1 s once on the live
-- wiki; the rebuilt Review page reloads it on every event.
CREATE INDEX findings_state_id ON findings (wiki_id, state, id);
