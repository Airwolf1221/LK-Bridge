/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * PERF-5 (issue #398): a revision's cost follows the records it changes, not the size of the wiki. On the live wiki one
 * revision of 1,577 event renames took 62 s, because each correction's loose ends asked SQLite for the facts of an entity
 * or naming it with one `subject_id IN (…) OR value_entity IN (…)`, which walks every live fact; deleting an entity did
 * the same with three columns. Here every statement the revisions below prepare (a dated event title undated, an event's
 * date corrected, a person's name corrected, an entity deleted) is put through `EXPLAIN QUERY PLAN`, and none may walk
 * the whole of `facts`. The timing itself is in the perf job (test/wiki/perf/perf5.perf.ts).
 */
import { describe, expect, it } from 'vitest';
import type { WikiService } from '../../src/wiki/service.js';
import { day, importTypedWiki, WIKI } from './helpers.js';
import { call, toolsOf } from './w5a-tools.js';

/** Every statement prepared while `run` runs. */
async function preparedDuring(w: WikiService, run: () => Promise<void>): Promise<Set<string>> {
  const seen = new Set<string>();
  const db = w.db as unknown as { prepare: (sql: string) => unknown };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    seen.add(sql);
    return prepare(sql);
  };
  try {
    await run();
  } finally {
    db.prepare = prepare;
  }
  return seen;
}

/** The plan lines of the statements that walk the whole of `facts` (an indexed walk of it included). */
function factScans(w: WikiService, statements: Iterable<string>): string[] {
  const out: string[] = [];
  for (const sql of statements) {
    if (!/^\s*(SELECT|WITH)\b/i.test(sql)) continue;
    let plan: { detail: string }[];
    try {
      const marks = (sql.match(/\?/g) ?? []).length;
      plan = w.db
        .prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...Array.from({ length: marks }, () => null));
    } catch {
      continue;
    }
    for (const p of plan)
      if (/^SCAN facts\b/.test(p.detail)) out.push(`${p.detail}: ${sql.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  return out;
}

describe('PERF-5: a revision never walks every fact', () => {
  it('PERF-5 corrections and deletions look facts up by index', async () => {
    const w = importTypedWiki();
    w.setPresent(WIKI, day(5410, 'jan', 1));
    const tools = toolsOf(w);
    const made = async (type: string, name: string, facts: unknown[] = []) => {
      const r = await call(tools, 'wiki_create', { type, name, facts });
      expect(r.isError, r.text).toBe(false);
      return Object.values(r.body.created as Record<string, string>)[0]!;
    };
    const person = await made('character', 'Imre Valcourt');
    const place = await made('place', 'Harrowmere');
    const mill = await made('place', 'Brackwater Mill');
    const ev = await made('event', 'Siege of Harrowmere', [
      { property: 'date', value: { date: '5A 900' } },
      { property: 'participant', value: { entity: person } },
      { property: 'place', value: { entity: place } },
    ]);
    // A title dated as the events the live pass met were (until FB-144 a rename demanded a date).
    w.db
      .prepare(
        `UPDATE facts SET start_date = (SELECT value_date FROM facts d WHERE d.subject_id = facts.subject_id AND d.property = 'date'),
            start_lo = (SELECT value_lo FROM facts d WHERE d.subject_id = facts.subject_id AND d.property = 'date'),
            start_hi = (SELECT value_hi FROM facts d WHERE d.subject_id = facts.subject_id AND d.property = 'date')
          WHERE subject_id = (SELECT id FROM entities WHERE uid = ?) AND property = 'name'`,
      )
      .run(ev);
    const dateOf = (uid: string) =>
      w.db
        .prepare<[string], { uid: string }>(
          "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'date' AND f.deleted = 0",
        )
        .get(uid)!.uid;
    const statements = await preparedDuring(w, async () => {
      for (const [tool, args] of [
        ['wiki_rename', { entity: ev, name: 'Siege of Harrowmere' }],
        ['wiki_set_facts', { entity: ev, facts: [{ fact: dateOf(ev), value: { date: '5A 850' } }] }],
        ['wiki_rename', { entity: person, name: 'Imre Valcour', correction: true }],
        ['wiki_delete', { entity: mill, reason: 'PERF-5: a test of the delete’s lookups' }],
      ] as const) {
        const r = await call(tools, tool, args);
        expect(r.isError, `${tool}: ${r.text}`).toBe(false);
      }
    });
    expect(statements.size).toBeGreaterThan(50);
    expect(factScans(w, statements)).toEqual([]);
    w.close();
  });
});
