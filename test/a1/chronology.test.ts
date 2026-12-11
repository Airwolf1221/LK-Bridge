/**
 * A1 (ADR 0101): a chronology finding's button runs the chronology check (the Chronology page's own “Run the check
 * now”) and reports: the re-check says it started, and the finding is updated when the check ends. Real stack, the
 * chronology world (a confirmed chronology on the mock LegendKeeper).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Audits } from '../../src/audits/index.js';
import type { SnapshotSource } from '../../src/audits/reader.js';
import type { Manifest } from '../../src/snapshots/manifest.js';
import { PROJECT } from '../tools/helpers.js';
import { chronologyWorld, type ChronologyWorld } from '../chronology/world.js';

vi.setConfig({ testTimeout: 120_000 });

let w: ChronologyWorld;
let audits: Audits;
const FOURTH = 'Fourth Arkonan Age';

/**
 * A full snapshot of just the root and the chronology page, in memory: this world's tables are large, and what this test
 * is about is the fold-in, not the snapshot (the audits' own tests take real ones). Everything else is the real stack.
 */
const manifest: Manifest = {
  format: 'lk-bridge-snapshot',
  version: 1,
  id: '20261113T003000Z-full-chrono1',
  project: { id: PROJECT, name: 'test' },
  kind: 'full',
  takenAt: new Date().toISOString(),
  startedAt: new Date().toISOString(),
  rootId: 'airepo01',
  complete: true,
  trigger: {},
  pages: [
    { id: 'airepo01', parentId: null, rank: null, name: 'AI REPOSITORY', kind: 'root' },
    { id: 'chrono01', parentId: 'airepo01', rank: 'a', name: '[BSRC] Universal Chronology', kind: 'bsrc' },
  ],
  library: null,
  counts: {
    pages: 2,
    pieces: 0,
    reads: 0,
    downloads: 0,
    newObjects: 0,
    newBytes: 0,
    logicalBytes: 0,
    missing: 0,
  },
};
const source: SnapshotSource = {
  fulls: () => [{ id: manifest.id, takenAt: Date.parse(manifest.takenAt) }],
  changesAfter: () => [],
  manifest: () => Promise.resolve(manifest),
  piece: () => Promise.resolve(null),
};

beforeAll(async () => {
  w = await chronologyWorld();
  const rt = w.stack.runtime;
  audits = new Audits({
    db: w.stack.db,
    snapshots: rt.snapshots,
    registry: rt.registry,
    chronology: rt.chronology,
    tree: rt.tree,
    engine: rt.engine,
    projectSettings: () => ({}),
    audit: (actor, action, target, before, after) =>
      rt.policy.store.audit(actor, action, target, before, after),
    now: () => Date.now(),
    source: () => source,
  });
});
afterAll(async () => w.close());

const rt = () => w.stack.runtime;

describe('A1: chronology findings run the chronology check', () => {
  it('“never checked”: the button is the check; it starts the chronology check, and the finding goes once it has run', async () => {
    expect((await audits.run(PROJECT, 'manual')).state).toBe('succeeded');
    const f = audits.list(PROJECT, { code: ['chronology_not_checked'] }).findings[0]!;
    expect(audits.recheckOf(PROJECT, f)).toMatchObject({
      mode: 'check',
      reason: expect.stringMatching(/the button runs it now/) as unknown,
    });
    const spy = vi.spyOn(rt().chronology, 'check');
    const r = await audits.recheck('owner', PROJECT, f.id);
    expect(r).toMatchObject({ status: 'started', mode: 'check', check: 'the chronology check' });
    expect(r.message).toMatch(/same as “Run the check now” on the Chronology page/);
    expect(spy).toHaveBeenCalledWith(PROJECT, 'recheck', 'P2');
    spy.mockRestore();
    await audits.settled();
    expect(rt().chronology.store.lastCheck(PROJECT)).toMatchObject({ state: 'succeeded' });
    expect(audits.store.get(PROJECT, f.id)).toMatchObject({ state: 'gone' });
  });

  it('a chronology check finding: the check runs again and the finding stays while the timeline still disagrees', async () => {
    await rt().engine.run(
      'deleteEvent',
      { path: { resourceId: 'chrono01', documentId: w.ages[FOURTH]!.timeline, eventId: 'efour005' } },
      { project: PROJECT, origin: { kind: 'test' } },
    );
    await rt().chronology.check(PROJECT, 'manual', 'P2');
    await audits.run(PROJECT, 'manual');
    const f = audits
      .list(PROJECT, { code: ['chronology_row_without_event'], limit: 10 })
      .findings.find((x) => x.state === 'open')!;
    expect(audits.recheckOf(PROJECT, f).mode).toBe('check');
    const checks = rt().chronology.store.lastCheck(PROJECT)!.id;
    expect(await audits.recheck('owner', PROJECT, f.id)).toMatchObject({ status: 'started' });
    await audits.settled();
    expect(rt().chronology.store.lastCheck(PROJECT)!.id).toBeGreaterThan(checks);
    expect(audits.store.get(PROJECT, f.id)).toMatchObject({
      state: 'open',
      source: { kind: 'chronology-check' },
    });
    const log = w.stack.db
      .prepare("SELECT after FROM audit_log WHERE action = 'audits.recheck' ORDER BY id DESC LIMIT 1")
      .get() as { after: string };
    expect(JSON.parse(log.after)).toMatchObject({ finding: f.id, mode: 'check', result: 'still present' });
  });
});
