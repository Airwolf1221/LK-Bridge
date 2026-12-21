/**
 * Performance review, finding 4: the once-only slimming of journals written before the slimming.
 * Every statement of a record in a revision used to store its own full copy of the record's guard
 * rows; now only the first statement's entry keeps them (its after-image the record's final one)
 * and the rest keep a hash. This pass puts existing journals into that shape, in batches of
 * revisions, inside the upgrade's transaction: for each record's group of entries it keeps the
 * first entry's rows with the last entry's after-image, and replaces every other entry's guard
 * with its hash. Nothing a revert or the overlap check reads changes: SideEffects.revert reads
 * exactly those kept rows, and the tests prove reverting a slimmed journal behaves as before.
 */
import { guardHasRows, guardHash, type StoredGuard } from './side-effects.js';
import type { Stmt } from './side-effects.js';
import type { Upgrade } from './upgrades.js';

/** Revisions per batch. */
const BATCH = 250;

export const SIDE_EFFECTS_SLIMMED: Upgrade = {
  name: 'side-effects-slim',
  words:
    "the side-effects journal slimmed: each record's guard rows kept once per revision, a hash otherwise",
  run(svc) {
    const counts = { revisions: 0, groups: 0, slimmed: 0, bytesSaved: 0, unreadable: 0 };
    const db = svc.db;
    const update = db.prepare('UPDATE side_effects SET do_stmt = ? WHERE revision_id = ? AND seq = ?');
    let after = 0;
    for (;;) {
      const batch = db
        .prepare<[number, number], { revision_id: number }>(
          'SELECT DISTINCT revision_id FROM side_effects WHERE revision_id > ? ORDER BY revision_id LIMIT ?',
        )
        .all(after, BATCH);
      if (!batch.length) break;
      after = batch.at(-1)!.revision_id;
      for (const { revision_id } of batch) {
        const rows = db
          .prepare<[number], { seq: number; do_stmt: string }>(
            'SELECT seq, do_stmt FROM side_effects WHERE revision_id = ? ORDER BY seq',
          )
          .all(revision_id);
        const groups = new Map<
          string,
          { seq: number; stored: Stmt & { guard?: StoredGuard }; raw: string }[]
        >();
        for (const row of rows) {
          let stored: Stmt & { guard?: StoredGuard };
          try {
            stored = JSON.parse(row.do_stmt) as Stmt & { guard?: StoredGuard };
          } catch {
            counts.unreadable++;
            continue;
          }
          if (!stored.guard || !guardHasRows(stored.guard)) continue;
          const key = JSON.stringify(stored.guard.query);
          const group = groups.get(key) ?? [];
          group.push({ seq: row.seq, stored, raw: row.do_stmt });
          groups.set(key, group);
        }
        let touched = false;
        for (const group of groups.values()) {
          if (group.length < 2) continue;
          counts.groups++;
          touched = true;
          const keeper = group[0]!;
          const last = group.at(-1)!;
          const keeperGuard = keeper.stored.guard;
          const lastGuard = last.stored.guard;
          if (keeperGuard && guardHasRows(keeperGuard) && lastGuard && guardHasRows(lastGuard))
            keeperGuard.after = lastGuard.after;
          const keptJson = JSON.stringify(keeper.stored);
          if (keptJson !== keeper.raw) {
            update.run(keptJson, revision_id, keeper.seq);
            counts.bytesSaved += keeper.raw.length - keptJson.length;
          }
          for (const entry of group.slice(1)) {
            const guard = entry.stored.guard;
            if (!guard || !guardHasRows(guard)) continue;
            entry.stored.guard = { query: guard.query, hash: guardHash(guard.before, guard.after) };
            const json = JSON.stringify(entry.stored);
            update.run(json, revision_id, entry.seq);
            counts.slimmed++;
            counts.bytesSaved += entry.raw.length - json.length;
          }
        }
        if (touched) counts.revisions++;
      }
    }
    return counts;
  },
};
