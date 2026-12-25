import { afterEach, describe, expect, it } from 'vitest';
import { listBudgetSamples } from '../../src/maintenance/budget-samples.js';
import { PROJECT, maintenanceRig, sampleCount, type MaintenanceRig } from './helpers.js';

let m: MaintenanceRig | undefined;
afterEach(async () => {
  await m?.close();
  m = undefined;
});

const D = 24 * 3_600_000;

/**
 * v3 F2 (ADR 0049 decision 8): this file runs on the fake clock alone, with no real wait and no request to the mock
 * LegendKeeper (a socket round trip under load is what once made it fail). W7a.5 (ADR 0145): journal-prune,
 * proposal-expiry and proposal-prune went with the job engine and proposals; snapshot-prune and snapshot-verify with
 * the snapshot writer.
 */
const run = async (id: string) => (await m!.maintenance.commands.runNow('owner', id).done)!;

describe('budget-sampler', () => {
  it('LEFT-2 (#349) samples every five minutes by default, not every 10 seconds', async () => {
    m = await maintenanceRig();
    expect(m.maintenance.scheduler.get('budget-sampler')).toMatchObject({
      defaultSchedule: { kind: 'interval', everySeconds: 300 },
      scheduleText: 'Every 5 minutes',
    });
    await m.rig.h.clock.advance(299_000);
    expect(sampleCount(m.rig)).toBe(0);
    await m.rig.h.clock.advance(1_000);
    expect(sampleCount(m.rig)).toBe(1);
  });

  it('stores a budget sample per run, which the Request Budgets history reads, and writes nothing to LegendKeeper', async () => {
    m = await maintenanceRig();
    expect(sampleCount(m.rig)).toBe(0);
    await m.rig.h.clock.advance(900_000);
    expect(sampleCount(m.rig)).toBe(3);
    const samples = listBudgetSamples(m.rig.db, PROJECT, {});
    expect(samples.at(-1)!.at).toBe(m.rig.h.clock.now());
    expect(Object.keys(samples[0]!.tiers)).toContain('write-min');
    expect(m.rig.h.mock.calls).toEqual([]); // no LegendKeeper call at all
  });

  it('is on the run history', async () => {
    m = await maintenanceRig();
    await m.rig.h.clock.advance(900_000);
    expect(m.maintenance.scheduler.history('budget-sampler')).toHaveLength(3);
  });

  it('replaces the interim sampler: nothing else writes samples', async () => {
    m = await maintenanceRig();
    m.maintenance.commands.disable('owner', 'budget-sampler');
    await m.rig.h.clock.advance(1_200_000);
    expect(sampleCount(m.rig)).toBe(0);
  });
});

describe('sqlite-optimise', () => {
  it('runs PRAGMA optimize and a WAL checkpoint, and leaves the database sound', async () => {
    m = await maintenanceRig();
    const db = m.rig.db;
    db.exec('CREATE TABLE IF NOT EXISTS scratch_t (a INTEGER); INSERT INTO scratch_t VALUES (1), (2), (3);');
    const result = await run('sqlite-optimise');
    expect(result).toMatchObject({ outcome: 'succeeded' });
    expect(result.detail).toMatch(/^Optimised; checkpointed \d+ of \d+ log pages/);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.prepare('SELECT COUNT(*) AS n FROM scratch_t').get()).toEqual({ n: 3 });
    // The checkpoint really happened: the WAL is empty (or the database is not in WAL mode in this build).
    const wal = db.pragma('wal_checkpoint(PASSIVE)') as { log: number; checkpointed: number }[];
    expect(wal[0]!.log).toBe(wal[0]!.checkpointed);
  });

  it('is weekly, and records each run in its history (bridge-wide, v2 A1)', async () => {
    m = await maintenanceRig();
    expect(m.maintenance.scheduler.get('sqlite-optimise').scheduleText).toBe('Weekly');
    for (const id of ['budget-sampler', 'database-prune', 'connection-removal'])
      m.maintenance.commands.disable('owner', id);
    await m.rig.h.clock.advance(7 * D);
    const [last] = m.maintenance.scheduler.history('sqlite-optimise');
    expect(last).toMatchObject({
      outcome: 'succeeded',
      trigger: 'schedule',
      projectId: '*',
      engineJobId: null,
    });
  });
});

describe('placeholders', () => {
  it('none is left (v3 F3.5); W7a.2 and W7a.5 removed the LegendKeeper and engine jobs rather than stop them', async () => {
    m = await maintenanceRig();
    for (const id of [
      'assign-block-ids-sweep',
      'snapshot-full',
      'tree-sweep',
      'audit-run',
      'chronology-check',
      // W7a.5 (ADR 0145): with the job engine, proposals and the snapshot writer.
      'journal-prune',
      'proposal-expiry',
      'proposal-prune',
      'snapshot-prune',
      'snapshot-verify',
    ])
      expect(() => m!.maintenance.scheduler.get(id), id).toThrow(/No maintenance job/);
  });
});
