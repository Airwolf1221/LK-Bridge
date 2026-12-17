/**
 * W5c.2 (ADR 0143): the findings table, fully migrated, stores a finding of every kind the code knows
 * (`FINDING_KINDS`) on every item kind (`FINDING_ITEM_KINDS`), and the rows that refer to findings
 * (`finding_revisions`, `same_event_distinct`) take them. A migration that rebuilds `findings` from an older
 * definition and drops a kind (as 0031 first did with W5b.2's `same_event`) fails here, not at a bridge's start.
 */
import { afterAll, expect, it } from 'vitest';
import { FINDING_ITEM_KINDS, FINDING_KINDS } from '../../src/wiki/checks/findings.js';
import { freshWiki, WIKI } from './helpers.js';

const svc = freshWiki();
afterAll(() => svc.close());

it('stores one finding of every kind the code knows, on every item kind', () => {
  const db = svc.db;
  const w = svc.wiki(WIKI);
  const ins = db.prepare(
    `INSERT INTO findings (uid, wiki_id, kind, key, item_kind, item_id, text, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, 1)`,
  );
  let n = 0;
  const refused: string[] = [];
  for (const kind of FINDING_KINDS)
    for (const item of FINDING_ITEM_KINDS) {
      n++;
      try {
        ins.run(
          `i_${String(n).padStart(16, '0')}`,
          w.id,
          kind,
          `${kind}:${item}`,
          item,
          `A ${kind} on a ${item}.`,
        );
      } catch (e) {
        refused.push(`${kind} on ${item}: ${(e as Error).message}`);
      }
    }
  expect(refused).toEqual([]);
  const stored = db
    .prepare<[], { kind: string; n: number }>(
      'SELECT kind, COUNT(*) AS n FROM findings GROUP BY kind ORDER BY kind',
    )
    .all();
  expect(stored).toEqual([...FINDING_KINDS].sort().map((kind) => ({ kind, n: FINDING_ITEM_KINDS.length })));
  // What refers to a finding still can, after every rebuild.
  const rev = svc.edit(WIKI, { author: 'owner', via: 'test' } as never, [
    { op: 'create_entity', type: 'place', name: 'Somewhere' },
  ]).revision;
  const id = db
    .prepare<[], { id: number }>("SELECT id FROM findings WHERE kind = 'same_event' LIMIT 1")
    .get()!.id;
  const revId = db.prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid = ?').get(rev)!.id;
  db.prepare('INSERT INTO finding_revisions (finding_id, revision_id) VALUES (?, ?)').run(id, revId);
  db.prepare(
    "INSERT INTO same_event_distinct (wiki_id, key, finding_id, reason, author, decided_at) VALUES (?, 'k', ?, 'different events: two', 'owner', 1)",
  ).run(w.id, id);
  expect(db.pragma('foreign_key_check')).toEqual([]);
});
