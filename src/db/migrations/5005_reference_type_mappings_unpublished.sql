-- R4 A1-05 (ADR 0076 D4): a decision is published only when the published section states it: a new canonical value (a
-- mapping onto a value the owner typed, `target_new`) or a specialist type. Before R4, publishing also marked every plain
-- mapping onto an existing type, which the section does not state, so its Undo was refused for good
-- (`DECISION_PUBLISHED`) and a wrong mapping could never be withdrawn. Those marks are cleared here; a plain mapping
-- stays undoable until a fix applies it (`applied_count`). Publishing never marks one again.
UPDATE reference_type_decisions
   SET published_at = NULL
 WHERE action = 'map' AND target_new = 0 AND published_at IS NOT NULL;
