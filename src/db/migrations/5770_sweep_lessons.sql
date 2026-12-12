-- I1.4 (ADR 0103): lessons from the first full sweep and clean-up runs.
--
-- 1. A retired description gets two fields where it had one `replacement`: `replacement_term`, a drop-in that can
--    stand where the old term stood ("Mehrana al-Azraq", "Qishen"), the only text a Fix substitutes; and
--    `explanation`, what replaced it, for people and agents (never pasted into prose). Every existing replacement
--    becomes the explanation (a value over the old 300-character dashboard limit included: it can be edited, disabled
--    and removed again); it is also the replacement term only where it reads as a short name-like phrase (at most four
--    words, no sentence punctuation, at most 80 characters). The old column is kept as written, for history.
ALTER TABLE retired_descriptions ADD COLUMN replacement_term TEXT NOT NULL DEFAULT '';
ALTER TABLE retired_descriptions ADD COLUMN explanation TEXT NOT NULL DEFAULT '';
UPDATE retired_descriptions SET explanation = trim(replacement);
UPDATE retired_descriptions SET replacement_term = trim(replacement)
  WHERE trim(replacement) <> ''
    AND length(trim(replacement)) <= 80
    AND length(trim(replacement)) - length(replace(trim(replacement), ' ', '')) <= 3
    AND instr(replacement, '.') = 0 AND instr(replacement, ',') = 0 AND instr(replacement, ';') = 0
    AND instr(replacement, ':') = 0 AND instr(replacement, '!') = 0 AND instr(replacement, '?') = 0
    AND instr(replacement, '…') = 0 AND instr(replacement, '(') = 0 AND instr(replacement, ')') = 0
    AND instr(replacement, char(10)) = 0;

-- 2. "Fixed" means every losing passage is corrected. A report with several losing passages that a single Fix closed
--    before I1.3 (no correction rows, its decision a Fix of one passage) is open again: its rows are made at the next
--    settle, the passage that was written reads "changed" (its words are no longer on the page) and the rest await
--    their corrections. A report closed by its rows, or under the owner's "Something else", is left as it is.
DELETE FROM inconsistency_decisions
  WHERE decision = 'fixed'
    AND item_key IN (
      SELECT 'ir:' || r.id FROM inconsistency_reports r
      WHERE r.state = 'fixed'
        AND (SELECT COUNT(*) FROM json_each(r.passages) p WHERE json_extract(p.value, '$.role') = 'stale') > 1
        AND NOT EXISTS (SELECT 1 FROM inconsistency_corrections c
                        WHERE c.project_id = r.project_id AND c.item_key = 'ir:' || r.id)
        AND (r.answer IS NULL OR json_extract(r.answer, '$.kind') IS NOT 'other')
    );
UPDATE inconsistency_reports SET state = 'open'
  WHERE state = 'fixed'
    AND (SELECT COUNT(*) FROM json_each(passages) p WHERE json_extract(p.value, '$.role') = 'stale') > 1
    AND NOT EXISTS (SELECT 1 FROM inconsistency_corrections c
                    WHERE c.project_id = inconsistency_reports.project_id
                      AND c.item_key = 'ir:' || inconsistency_reports.id)
    AND NOT EXISTS (SELECT 1 FROM inconsistency_decisions d
                    WHERE d.project_id = inconsistency_reports.project_id
                      AND d.item_key = 'ir:' || inconsistency_reports.id)
    AND (answer IS NULL OR json_extract(answer, '$.kind') IS NOT 'other');

-- 3. Readable questions and proposals: a question's background (`context`, at most 300 characters) beside its one
--    sentence; a clean-up proposal's summary, question and context, and the removed material as readable blocks
--    (headings, paragraphs and lists as the page has them).
ALTER TABLE inconsistency_reports ADD COLUMN context TEXT NOT NULL DEFAULT '';
ALTER TABLE cleanup_proposals ADD COLUMN summary TEXT NOT NULL DEFAULT '';
ALTER TABLE cleanup_proposals ADD COLUMN question TEXT NOT NULL DEFAULT '';
ALTER TABLE cleanup_proposals ADD COLUMN context TEXT NOT NULL DEFAULT '';
ALTER TABLE cleanup_proposals ADD COLUMN removed_blocks TEXT;          -- JSON: the removed material as readable blocks
