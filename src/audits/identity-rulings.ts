/**
 * R4 B8: the owner's "Keeps its own identity" rulings (migration 5100). A page of a character's set may differ from the
 * character's identity page on purpose: Mehrana al-Khalid's two incarnations carry their own names. The owner rules
 * that the page keeps its own identity; `owner_identity_copy_drift` is then silent for it while both pages' copyable
 * identity rows are as they were when the ruling was made (`identityStateHash`, the check's own state). A change to
 * either lapses the ruling, and the check reports the page again. As F6c's "Keep it here" and F5a's "Keep this tag here".
 */
import { createHash } from 'node:crypto';
import type { Db } from '../db/open.js';
import { prepared } from '../db/statements.js';

export interface IdentityRuling {
  readonly projectId: string;
  readonly pageId: string;
  readonly pageName: string;
  readonly identityId: string;
  readonly stateHash: string;
  readonly reason: string;
  readonly by: string;
  readonly at: number;
}

/**
 * The state a ruling is tied to: the identity page, and both pages' values of the copyable identity rows (null: the row
 * is absent or ambiguous), in the fields' order. Computed by the check, so the check and the ruling always agree.
 */
export function identityStateHash(
  identityId: string,
  theirs: readonly (readonly [string, string | null])[],
  mine: readonly (readonly [string, string | null])[],
): string {
  return createHash('sha256').update(JSON.stringify({ identityId, theirs, mine })).digest('hex');
}

export class IdentityRulings {
  constructor(
    private readonly db: Db,
    private readonly now: () => number,
  ) {}

  /** The project's rulings: page id → the state hash each was made on. */
  hashes(projectId: string): Map<string, string> {
    const rows = prepared(
      this.db,
      'SELECT page_id, state_hash FROM identity_copy_rulings WHERE project_id = ?',
    ).all(projectId) as { page_id: string; state_hash: string }[];
    return new Map(rows.map((r) => [r.page_id, r.state_hash]));
  }

  get(projectId: string, pageId: string): IdentityRuling | null {
    const r = prepared(
      this.db,
      'SELECT * FROM identity_copy_rulings WHERE project_id = ? AND page_id = ?',
    ).get(projectId, pageId) as
      | {
          project_id: string;
          page_id: string;
          page_name: string;
          identity_id: string;
          state_hash: string;
          reason: string;
          by: string;
          at: number;
        }
      | undefined;
    return r
      ? {
          projectId: r.project_id,
          pageId: r.page_id,
          pageName: r.page_name,
          identityId: r.identity_id,
          stateHash: r.state_hash,
          reason: r.reason,
          by: r.by,
          at: r.at,
        }
      : null;
  }

  keep(
    projectId: string,
    by: string,
    r: { pageId: string; pageName: string; identityId: string; stateHash: string; reason: string },
  ): IdentityRuling {
    prepared(
      this.db,
      `INSERT INTO identity_copy_rulings (project_id, page_id, page_name, identity_id, state_hash, reason, by, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (project_id, page_id) DO UPDATE SET page_name = excluded.page_name,
         identity_id = excluded.identity_id, state_hash = excluded.state_hash, reason = excluded.reason,
         by = excluded.by, at = excluded.at`,
    ).run(
      projectId,
      r.pageId,
      r.pageName.slice(0, 500),
      r.identityId,
      r.stateHash,
      r.reason.slice(0, 1000),
      by,
      this.now(),
    );
    return this.get(projectId, r.pageId)!;
  }
}
