/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed JSON replies */
/**
 * R4 A5-05: a running or failed chronology check no longer hides the chronology from the audit, and a check a stop left
 * `running` is closed at start.
 *
 * - The audit reads the newest check that SUCCEEDED (src/audits/context.ts says so): during a check, or after one that
 *   failed, the chronology's findings stay open (they used to be marked gone, to reopen later "as new"), and the audit
 *   does not say the chronology was never checked. The Chronology page still shows the newest check with its state.
 * - A check left `running` by a stop is closed as failed when the bridge starts (ADR 0023: this process alone serves
 *   the database), so "Check now" is not refused with 409 CHECK_RUNNING after a restart.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Audits } from '../../src/audits/index.js';
import type { SnapshotSource } from '../../src/audits/reader.js';
import { systemClock } from '../../src/lk/index.js';
import type { Manifest } from '../../src/snapshots/manifest.js';
import { PROJECT as ADMIN_PROJECT, startAdminStack } from '../admin/helpers.js';
import { LkModel } from '../jobs/lk-model.js';
import { PROJECT } from '../tools/helpers.js';
import { chronologyWorld, type ChronologyWorld } from './world.js';

vi.setConfig({ testTimeout: 120_000 });

describe('the audit reads the newest check that succeeded', () => {
  let w: ChronologyWorld;
  let audits: Audits;
  const FOURTH = 'Fourth Arkonan Age';
  // As test/chronology/audits.test.ts: a full snapshot of the root and the chronology page, in memory.
  const manifest: Manifest = {
    format: 'lk-bridge-snapshot',
    version: 1,
    id: '20261127T003000Z-full-r4a505',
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

  const chron = () => w.stack.runtime.chronology;
  const open = () =>
    audits.list(PROJECT, { category: ['chronology'], state: 'open', limit: 100 }).findings.map((f) => f.code);
  const notChecked = () => audits.list(PROJECT, { code: ['chronology_not_checked'] }).findings;

  it('during a check and after a failed one, the last good check’s findings stay open', async () => {
    // A timeline event deleted in the LegendKeeper app: its row now has no event.
    await w.stack.runtime.engine.run(
      'deleteEvent',
      { path: { resourceId: 'chrono01', documentId: w.ages[FOURTH]!.timeline, eventId: 'efour005' } },
      { project: PROJECT, origin: { kind: 'test' } },
    );
    await chron().check(PROJECT, 'manual', 'P2');
    const good = chron().store.lastCheck(PROJECT)!;
    expect(good.state).toBe('succeeded');
    await audits.run(PROJECT, 'manual');
    expect(open()).toContain('chronology_row_without_event');

    // A check starts (it is running while the audit runs): the audit keeps the last good one.
    const running = chron().store.startCheck(PROJECT, 'manual');
    const during = await audits.run(PROJECT, 'manual');
    expect(during.state, during.summary).toBe('succeeded');
    expect(notChecked()).toEqual([]);
    expect(open()).toContain('chronology_row_without_event');

    // It fails: the audit still keeps the last good one, its findings named by that check.
    chron().store.finishCheck(PROJECT, running.id, {
      state: 'failed',
      requests: 1,
      summary: 'The check failed: LegendKeeper did not answer.',
      findings: [],
      ages: [],
      error: 'LegendKeeper did not answer',
    });
    await audits.run(PROJECT, 'manual');
    expect(notChecked()).toEqual([]);
    const row = audits
      .list(PROJECT, { code: ['chronology_row_without_event'], state: 'open' })
      .findings.find(() => true)!;
    expect(row.source).toMatchObject({ kind: 'chronology-check', checkId: good.id });
    // The Chronology page still shows the newest check with its state.
    expect(chron().store.lastCheck(PROJECT)).toMatchObject({ id: running.id, state: 'failed' });
  });
});

describe('a check a stop left running is closed at start', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lkb-r4a505-'));
  const dbPath = join(dir, 'bridge.db');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('after a restart, "Check now" is not refused as already running', async () => {
    const respond = new LkModel(() => systemClock.now()).respond;
    const before = await startAdminStack({ respond, dbPath });
    // A check the stop cut short (its row still says running).
    const cut = before.runtime.chronology.store.startCheck(ADMIN_PROJECT, 'after-edit');
    await before.close();

    const after = await startAdminStack({ respond, dbPath });
    try {
      const shown = await after.get('/api/admin/chronology/check');
      expect(shown.json).toMatchObject({
        running: false,
        last: { id: cut.id, state: 'failed', error: 'interrupted (the bridge stopped)' },
      });
      // "Check now" goes on to its real answer (this project's chronology is not confirmed), not CHECK_RUNNING.
      const now = await after.post('/api/admin/chronology/check', { confirm: true });
      expect(now.json.error?.code).toBe('CHRONOLOGY_NOT_CONFIGURED');
    } finally {
      await after.close();
    }
  });
});
