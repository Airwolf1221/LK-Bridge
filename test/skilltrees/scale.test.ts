/**
 * T1 (ADR 0091): the Skill Tree Builder at the size it must handle, about 3,000 nodes and 4,000 links. What the
 * dashboard waits on after each change, the autosave (parse, store, history) and its check (every engine rule,
 * reachability, totals), and the cheapest path to a far node, measured on the bridge. The bounds are generous, so a
 * slow CI machine passes; drawing the same tree is measured in a browser (test/e2e/skill-tree.spec.ts).
 */
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { checkDraft, pathsTo } from '../../src/skilltrees/check.js';
import { exportDraft, importDocument } from '../../src/skilltrees/exchange.js';
import { SkillTreeStore } from '../../src/skilltrees/store.js';
import { sampleTree } from './sample.js';

const time = <T>(fn: () => T): [T, number] => {
  const t0 = performance.now();
  const out = fn();
  return [out, performance.now() - t0];
};

describe('a tree of about 3,000 nodes and 4,000 links', () => {
  it('saves, checks, finds the cheapest path and round-trips well inside the autosave interval', () => {
    const draft = sampleTree({ clusters: 60, dense: true });
    expect(draft.nodes.length).toBeGreaterThanOrEqual(3000);
    expect(draft.edges.length).toBeGreaterThanOrEqual(4000);
    const db = openDatabase(':memory:');
    runMigrations(db);
    const store = new SkillTreeStore(
      db,
      () => 1_000_000,
      () => ({ historyIntervalMs: 0, historyMax: 50, maxElements: 20_000 }),
    );
    const { id } = store.create('proj', { graphId: 'combat-sample', kind: 'combat' }, 'owner');

    // Warm up once (the first run compiles), then measure.
    store.save('proj', id, 1, draft, 'owner');
    const [saved, saveMs] = time(() => store.save('proj', id, 2, draft, 'owner'));
    const [check, checkMs] = time(() => checkDraft(draft));
    const [loaded, loadMs] = time(() => store.get('proj', id));
    const far = draft.nodes.find((n) => n.nodeId === 'mnd-g59-m4')!.nodeId;
    const [paths, pathMs] = time(() => pathsTo(draft, far));
    const [doc, exportMs] = time(() => exportDraft(draft, 0));
    const [back, importMs] = time(() => importDocument(JSON.parse(JSON.stringify(doc))));

    expect(saved.check.counts.errors).toBe(0);
    expect(check.totals.nodes).toBe(draft.nodes.length);
    expect(loaded.draft.nodes).toHaveLength(draft.nodes.length);
    expect(paths[0]!.rootId).toBe('mnd-entry');
    expect(back.edges).toHaveLength(draft.edges.length);
    console.log(
      `Skill tree at scale (${draft.nodes.length} nodes, ${draft.edges.length} links): save ${saveMs.toFixed(0)} ms, ` +
        `check ${checkMs.toFixed(0)} ms, load ${loadMs.toFixed(0)} ms, cheapest path ${pathMs.toFixed(0)} ms, ` +
        `export ${exportMs.toFixed(0)} ms, import ${importMs.toFixed(0)} ms`,
    );
    expect(saveMs).toBeLessThan(2000);
    expect(checkMs).toBeLessThan(1500);
    expect(pathMs).toBeLessThan(1500);
    db.close();
  });
});
