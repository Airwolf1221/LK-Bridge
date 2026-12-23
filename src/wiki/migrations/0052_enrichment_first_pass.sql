-- PERF-2 (ADR 0160, amendment of 23 December 2026): the queue knows why a revision waits in it.
-- A revision's first time through, as it is applied, waits as its id negated. An enrichment run's revision then queues
-- only its own page (and the ends of the edges it changed that the reference and link triggers do not mark).
-- Every other way in (enrichment_run_used, enrichment_answer, a fix cited by resolve, a sweep naming it) still inserts
-- the plain id, unchanged: the revision was reclassified, so its whole circle is recomputed and the checks it raised as
-- an ordinary edit go away. A plain id waiting beside its negated one always wins, so a revision reclassified while
-- still waiting is never left narrow. Rows waiting now keep the old behaviour (a plain id is the whole circle).
DROP TRIGGER enrichment_applied;
CREATE TRIGGER enrichment_applied AFTER UPDATE OF application_seq ON revisions
WHEN NEW.application_seq IS NOT NULL AND OLD.application_seq IS NULL BEGIN
  INSERT OR IGNORE INTO enrichment_pending VALUES (-NEW.id);
END;
