/**
 * W5a.3 (ADR 0139): the last LegendKeeper sweeps stop. In primary nothing reads LegendKeeper on a schedule any more: the
 * repository and asset tree sweeps and checks and the template list refresh join the jobs frozen since W4b.2 and OPS4.
 * A frozen job never fires on its schedule (no skip recorded each time it would have); its view says "stopped:
 * LegendKeeper is frozen (primary)", enabled or paused; run by hand it records the skip. The bridge's own jobs go on,
 * and the backups and their off-site copy are systemd timers outside the scheduler (deploy/), untouched.
 *
 * The scheduler runs on the policy rig's fake clock and mock LegendKeeper; nothing live is touched.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { MaintenanceJobDef } from '../../src/maintenance/index.js';
import { wikiAndLegendKeeper } from '../../src/mcp/tools/bridge.js';
import {
  FROZEN_JOBS,
  FROZEN_JOB_REASON,
  FROZEN_JOB_STOPPED,
  LK_JOBS_STOPPED_NOTE,
  LK_KEEPS,
  LK_STOPS,
  LK_SWEEP_JOBS,
  STOPPED_AFTER_SWITCH_OVER,
} from '../../src/wiki/freeze.js';
import { maintenanceRig, type MaintenanceRig } from '../maintenance/helpers.js';

let m: MaintenanceRig | undefined;
afterEach(async () => {
  await m?.close();
  m = undefined;
});

const H = 3_600_000;
const D = 24 * H;
const SWEEPS = ['tree-sweep', 'tree-check', 'asset-refresh', 'asset-check', 'templates-refresh'];

/** A job that counts its runs: one standing in for a LegendKeeper job, one for the bridge's own. */
function probe(id: string, usesLk: boolean) {
  const calls: number[] = [];
  const def: MaintenanceJobDef = {
    id,
    name: id,
    description: 'test job',
    defaultSchedule: { kind: 'interval', everySeconds: 3600 },
    defaultEnabled: true,
    implemented: true,
    writes: false,
    usesLk,
    record: 'always',
    scope: 'bridge',
    run: (ctx) => {
      calls.push(ctx.now);
      return { summary: 'ran' };
    },
  };
  return { def, calls };
}

const primary = (extra: MaintenanceJobDef[] = [], frozen: ReadonlySet<string> = FROZEN_JOBS) =>
  maintenanceRig({
    extraJobs: extra,
    frozen: { jobs: frozen, reason: FROZEN_JOB_REASON, stopped: FROZEN_JOB_STOPPED },
  });

describe('the jobs stopped in primary', () => {
  it('are the tree and asset sweeps and checks and the template refresh, beside those stopped before', () => {
    expect(LK_SWEEP_JOBS.map((j) => j.id)).toEqual(SWEEPS);
    for (const id of [
      ...SWEEPS,
      'automation-run',
      'assign-block-ids-sweep',
      'audit-run',
      'chronology-check',
      'link-sweep',
      'snapshot-full',
    ])
      expect(FROZEN_JOBS.has(id), id).toBe(true);
    // The bridge's own upkeep, the snapshots' prune and verify (disk only) and the budget sampler (no request) go on.
    for (const id of [
      'budget-sampler',
      'journal-prune',
      'proposal-expiry',
      'proposal-prune',
      'connection-removal',
      'sqlite-optimise',
      'snapshot-prune',
      'snapshot-verify',
      'database-prune',
    ])
      expect(FROZEN_JOBS.has(id), id).toBe(false);
    // Their runs before W5a.3 were expected: the switch-over check does not count them as automation left running.
    for (const id of [...SWEEPS, 'snapshot-full']) expect(STOPPED_AFTER_SWITCH_OVER.has(id), id).toBe(true);
    expect(STOPPED_AFTER_SWITCH_OVER.has('audit-run')).toBe(false);
    expect(FROZEN_JOB_STOPPED).toBe('stopped: LegendKeeper is frozen (primary)');
    expect(LK_STOPS.join(' ')).toMatch(/tree sweeps and checks, and the template list refresh/);
    expect(LK_KEEPS.join(' ')).toMatch(
      /backups and their off-site copy, the wiki’s own jobs and the nightly wiki sweep/,
    );
    expect(LK_KEEPS.join(' ')).not.toMatch(/tree sweeps/);
  });

  it('every job that reads LegendKeeper on a schedule is stopped, and none else', async () => {
    m = await primary();
    const usesLk = m.maintenance.scheduler
      .list()
      .filter((j) => FROZEN_JOBS.has(j.id))
      .map((j) => j.id);
    // Every built-in job declared usesLk is frozen (the source says which do).
    const src = ['src/maintenance/jobs.ts', 'src/maintenance/asset-jobs.ts']
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    const lkJobs = [...src.matchAll(/id: '([a-z-]+)',[\s\S]*?usesLk: (true|false)/g)]
      .filter((x) => x[2] === 'true')
      .map((x) => x[1]!);
    expect(lkJobs.length).toBeGreaterThanOrEqual(10);
    for (const id of lkJobs) expect(usesLk, id).toContain(id);
  });
});

describe('the scheduler in primary', () => {
  it('never fires a stopped job on its schedule, records no skip for it, and runs the others', async () => {
    const lk = probe('probe-lk', true);
    const own = probe('probe-own', false);
    m = await primary([lk.def, own.def], new Set([...FROZEN_JOBS, 'probe-lk']));
    const s = m.maintenance.scheduler;
    s.setEnabled('budget-sampler', false); // every 10 s: not what this test is about
    const clock = m.rig.h.clock;
    const before = m.rig.h.mock.calls.length;
    await clock.advance(D + H);
    expect(lk.calls).toEqual([]);
    expect(own.calls.length).toBeGreaterThanOrEqual(24);
    for (const id of [...SWEEPS, 'probe-lk']) {
      expect(s.history(id, 10), id).toEqual([]);
      expect(s.get(id), id).toMatchObject({ stopped: FROZEN_JOB_STOPPED, nextRunAt: null });
    }
    // The bridge's own nightly upkeep ran; no request reached LegendKeeper.
    expect(s.history('database-prune', 10).length).toBeGreaterThan(0);
    expect(s.history('journal-prune', 10).length).toBeGreaterThan(0);
    expect(s.get('probe-own').stopped).toBeUndefined();
    expect(s.get('database-prune').stopped).toBeUndefined();
    expect(m.rig.h.mock.calls.length).toBe(before);
  });

  it('a paused job that is also stopped says it is stopped; run by hand it records the skip', async () => {
    m = await primary();
    const s = m.maintenance.scheduler;
    s.setEnabled('tree-sweep', false);
    expect(s.get('tree-sweep')).toMatchObject({
      enabled: false,
      stopped: FROZEN_JOB_STOPPED,
      nextRunAt: null,
    });
    expect(s.get('tree-check')).toMatchObject({
      enabled: true,
      stopped: FROZEN_JOB_STOPPED,
      nextRunAt: null,
    });
    const { done } = s.runNow('tree-check');
    expect(JSON.stringify(await done)).toContain(FROZEN_JOB_REASON);
    expect(s.history('tree-check', 5)[0]).toMatchObject({ outcome: 'skipped' });
  });

  it('outside primary nothing is stopped: the sweeps keep their schedule', async () => {
    m = await maintenanceRig();
    const s = m.maintenance.scheduler;
    for (const id of SWEEPS) {
      expect(s.get(id).stopped, id).toBeUndefined();
      expect(s.get(id).nextRunAt, id).not.toBeNull();
    }
  });
});

describe('bridge_info in primary', () => {
  it('lists the LegendKeeper jobs stopped, and why', () => {
    const r = wikiAndLegendKeeper(
      { wikiState: () => ({ enabled: true, mode: 'primary', primarySince: null }) as never },
      'write',
    ) as { legendKeeper: { stoppedJobs: { jobs: string[]; why: string; note: string } } };
    expect(r.legendKeeper.stoppedJobs.jobs).toEqual(
      expect.arrayContaining([...SWEEPS, 'snapshot-full', 'audit-run']),
    );
    expect(r.legendKeeper.stoppedJobs.why).toBe(FROZEN_JOB_STOPPED);
    expect(r.legendKeeper.stoppedJobs.note).toBe(LK_JOBS_STOPPED_NOTE);
    expect(LK_JOBS_STOPPED_NOTE).toMatch(/repository tree sweep/);
    expect(LK_JOBS_STOPPED_NOTE).toMatch(
      /backups, their off-site copy, the wiki’s own jobs and the nightly wiki sweep go on/,
    );
    const shadow = wikiAndLegendKeeper(
      { wikiState: () => ({ enabled: true, mode: 'shadow', primarySince: null }) as never },
      'write',
    ) as { legendKeeper: Record<string, unknown> };
    expect(shadow.legendKeeper.stoppedJobs).toBeUndefined();
  });
});
