import type { Db } from '../db/open.js';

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

/** Group a page query without exposing the grouping column in the API. */
export function byParent<T extends { parent: number }>(rows: T[]) {
  const groups = new Map<number, Omit<T, 'parent'>[]>();
  for (const { parent, ...value } of rows) {
    const group = groups.get(parent);
    if (group) group.push(value);
    else groups.set(parent, [value]);
  }
  return groups;
}

/** Same indexed union as REVERTED_BY_SQL, shared by Review and answer evidence. */
export function pageReverts(db: Db, ids: number[]) {
  return byParent(
    db
      .prepare<[string], { parent: number; uid: string; id: number }>(
        `
 WITH page AS (SELECT value id FROM json_each(?)),
 links AS (SELECT reverts target,id FROM revisions WHERE reverts IN (SELECT id FROM page)
 UNION SELECT target_id,revision_id FROM revert_targets WHERE target_id IN (SELECT id FROM page))
 SELECT l.target parent,r.uid,r.id FROM links l JOIN revisions r ON r.id=l.id
 WHERE r.state IN ('applied','verified') ORDER BY r.application_seq`,
      )
      .all(JSON.stringify(ids)),
  );
}
