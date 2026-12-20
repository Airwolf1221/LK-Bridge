/**
 * The applied revisions that reverted a revision (its id twice), oldest first: a revert names its target in `reverts`, or,
 * reverting several at once, in `revert_targets`. W5b.3 fix (ADR 0144, amendment 1): asked as a union of the two
 * lookups, each served by its index (`revisions_reverts`, migration 0028; `revert_targets_target`); written with `OR`
 * it walked every revision of the wiki with a subquery each, once per revision Review lists (about 0.7 s a page of 50
 * at 50,000 revisions).
 */
export const REVERTED_BY_SQL = `SELECT id,uid FROM revisions
  WHERE id IN (SELECT id FROM revisions WHERE reverts = ? UNION SELECT revision_id FROM revert_targets WHERE target_id = ?)
    AND state IN ('applied', 'verified') ORDER BY application_seq`;
