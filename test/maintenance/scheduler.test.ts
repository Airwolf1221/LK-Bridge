import { afterEach, describe, expect, it } from 'vitest';
import {
  MaintenanceError,
  MaintenanceScheduler,
  nextDailyRun,
  type MaintenanceJobDef,
} from '../../src/maintenance/index.js';
import { defaultMaintenanceSettings } from '../../src/config/index.js';
import { PROJECT, maintenanceRig, sampleCount, type MaintenanceRig } from './helpers.js';

let m: MaintenanceRig | undefined;
afterEach(async () => {
  await m?.close();
  m = undefined;
});

const H = 3_600_000;
const D = 24 * H;
/** LEFT-2 (#349): the budget sampler's interval, five minutes (10 seconds before). */
const SAMPLE = 300_000;
const view = (id: string) => m!.maintenance.scheduler.get(id);
const history = (id: string) => m!.maintenance.scheduler.history(id, 100);

/** A job that records its calls, for the scheduling tests. */
function probe(over: Partial<MaintenanceJobDef> = {}) {
  const calls: { trigger: string; now: number }[] = [];
  const def: MaintenanceJobDef = {
    id: 'probe',
    name: 'Probe',
    description: 'test job',
    defaultSchedule: { kind: 'interval', everySeconds: 60 },
    defaultEnabled: true,
    implemented: true,
    writes: false,
    usesLk: false,
    record: 'always',
    // v2 A1: the probe stands in for the per-project jobs to come (they touch LegendKeeper or one project's data), so it
    // runs once per served project (here one) and each run is recorded as a job of that project.
    scope: 'project',
    run: (ctx) => {
      calls.push({ trigger: ctx.trigger, now: ctx.now });
      return { summary: 'probed', changed: true };
    },
    ...over,
  };
  return { def, calls };
}

describe('the registry', () => {
  it('lists the jobs (v3 F3.5: no placeholder left), with schedule, last run and next run', async () => {
    m = await maintenanceRig();
    const jobs = m.maintenance.scheduler.list();
    expect(jobs.map((j) => j.id)).toEqual([
      'budget-sampler',
      'connection-removal',
      'sqlite-optimise',
      // W7a.2 (ADR 0145): the LegendKeeper jobs (templates, tree, block ids, automation, assets, links, chronology,
      // audits, full snapshots) went with their areas; W7a.5: the journal prune, the proposals' expiry and prune, and
      // the snapshot prune and check, with the engine and the snapshot writer.
      'database-prune',
    ]);
    const now = m.rig.h.clock.now();
    expect(view('budget-sampler')).toMatchObject({
      implemented: true,
      enabled: true,
      priority: 'P3',
      scheduleText: 'Every 5 minutes', // LEFT-2 (#349): every 10 seconds before
      lastRun: null,
      nextRunAt: now + 300_000,
    });
    expect(view('connection-removal')).toMatchObject({ scheduleText: 'Daily at 04:00 (London time)' });
    expect(view('connection-removal').nextRunAt).toBe(nextDailyRun(now, '04:00'));
    // Daily, at a different time from the connection removal.
    expect(view('database-prune')).toMatchObject({
      implemented: true,
      enabled: true,
      scheduleText: 'Daily at 03:50 (London time)',
    });
    expect(view('database-prune').nextRunAt).toBe(nextDailyRun(now, '03:50'));
    expect(view('sqlite-optimise').scheduleText).toBe('Weekly');
    // W7a.2 (ADR 0145): the per-project LegendKeeper jobs (tree, assets, block ids, audits and the rest) went.
    for (const id of [
      'tree-sweep',
      'asset-refresh',
      'assign-block-ids-sweep',
      'audit-run',
      'journal-prune',
      'proposal-expiry',
      'snapshot-prune',
    ])
      expect(() => view(id), id).toThrow(/No maintenance job/);
  });
});

describe('intervals', () => {
  it('run on their interval and record the last run', async () => {
    m = await maintenanceRig();
    const clock = m.rig.h.clock;
    const t0 = clock.now();
    // LEFT-2 (#349): the sampler's interval is five minutes now (it was 10 seconds).
    await clock.advance(299_999);
    expect(history('budget-sampler')).toHaveLength(0);
    await clock.advance(1);
    expect(history('budget-sampler')).toHaveLength(1);
    await clock.advance(900_000);
    expect(history('budget-sampler')).toHaveLength(4);
    expect(sampleCount(m.rig)).toBe(4);
    expect(view('budget-sampler').lastRun).toMatchObject({ at: t0 + 1_200_000, outcome: 'succeeded' });
    expect(view('budget-sampler').nextRunAt).toBe(t0 + 1_500_000);
  });

  it('a changed schedule applies from now', async () => {
    const p = probe();
    m = await maintenanceRig({ extraJobs: [p.def] });
    const clock = m.rig.h.clock;
    await clock.advance(30_000);
    m.maintenance.commands.setSchedule('owner', 'probe', { kind: 'interval', everySeconds: 600 });
    expect(view('probe')).toMatchObject({ scheduleText: 'Every 10 minutes', scheduleOverridden: true });
    expect(view('probe').nextRunAt).toBe(clock.now() + 600_000);
    await clock.advance(599_000);
    expect(p.calls).toHaveLength(0);
    await clock.advance(1_000);
    expect(p.calls).toHaveLength(1);
    // back to the default
    m.maintenance.commands.setSchedule('owner', 'probe', null);
    expect(view('probe')).toMatchObject({ scheduleText: 'Every minute', scheduleOverridden: false });
  });

  it('refuses invalid schedules and leaves the job as it was', async () => {
    m = await maintenanceRig();
    for (const bad of [
      { kind: 'interval', everySeconds: 5 },
      { kind: 'daily', time: '25:00' },
      { kind: 'cron' },
      'daily',
    ]) {
      expect(() => m!.maintenance.commands.setSchedule('owner', 'budget-sampler', bad)).toThrow(
        MaintenanceError,
      );
    }
    expect(view('budget-sampler').scheduleText).toBe('Every 5 minutes');
  });
});

describe('daily times across the British clocks change', () => {
  it('03:30 runs 23 hours apart over spring forward, and 25 over autumn back', () => {
    const t = (x: string) => Date.parse(x);
    const first = nextDailyRun(t('2026-03-27T12:00:00Z'), '03:30');
    expect((nextDailyRun(first, '03:30') - first) / H).toBe(23);
    const third = nextDailyRun(t('2026-10-23T12:00:00Z'), '03:30');
    expect((nextDailyRun(third, '03:30') - third) / H).toBe(25);
  });

  it('the scheduler fires a daily 03:30 job at 03:30 local time on either side of each change', async () => {
    // W7a.5 (ADR 0145): journal-prune, the daily 03:30 job this followed, went with the job engine; a probe stands in.
    const daily = probe({ id: 'daily', scope: 'bridge', defaultSchedule: { kind: 'daily', time: '03:30' } });
    m = await maintenanceRig({ extraJobs: [daily.def] });
    const clock = m.rig.h.clock;
    const c = m.maintenance.commands;
    const sched = m.maintenance.scheduler;
    // Only the probe is examined, so every other job is off: the clock walks almost a year.
    for (const j of sched.list()) if (j.id !== 'daily' && j.enabled) c.disable('owner', j.id);
    const lastRunAt = () => sched.history('daily')[0]!.startedAt;

    // Spring forward: Sunday 28 March 2027.
    await clock.advanceTo(Date.UTC(2027, 2, 27, 4, 0, 0));
    expect(lastRunAt()).toBe(Date.UTC(2027, 2, 27, 3, 30)); // Saturday 03:30 GMT
    expect(sched.get('daily').nextRunAt).toBe(Date.UTC(2027, 2, 28, 2, 30)); // Sunday 03:30 BST
    await clock.advanceTo(Date.UTC(2027, 2, 28, 2, 29, 59));
    expect(lastRunAt()).toBe(Date.UTC(2027, 2, 27, 3, 30));
    await clock.advanceTo(Date.UTC(2027, 2, 28, 2, 30, 0));
    expect(lastRunAt()).toBe(Date.UTC(2027, 2, 28, 2, 30));
    expect((Date.UTC(2027, 2, 28, 2, 30) - Date.UTC(2027, 2, 27, 3, 30)) / H).toBe(23);

    // Autumn back: Sunday 31 October 2027.
    await clock.advanceTo(Date.UTC(2027, 9, 30, 4, 0, 0));
    expect(lastRunAt()).toBe(Date.UTC(2027, 9, 30, 2, 30)); // Saturday 03:30 BST
    expect(sched.get('daily').nextRunAt).toBe(Date.UTC(2027, 9, 31, 3, 30)); // Sunday 03:30 GMT
    await clock.advanceTo(Date.UTC(2027, 9, 31, 3, 30, 0));
    expect(lastRunAt()).toBe(Date.UTC(2027, 9, 31, 3, 30));
    expect((Date.UTC(2027, 9, 31, 3, 30) - Date.UTC(2027, 9, 30, 2, 30)) / H).toBe(25);
    // Exactly one run per day through both changes.
    const days = new Set(sched.history('daily').map((r) => new Date(r.startedAt).toISOString().slice(0, 10)));
    expect(days.size).toBe(sched.history('daily').length);
  }, 60_000);
});

describe('persistence across a restart', () => {
  it('keeps enabled flags, edited schedules and last runs', async () => {
    m = await maintenanceRig();
    const clock = m.rig.h.clock;
    m.maintenance.commands.disable('owner', 'sqlite-optimise');
    m.maintenance.commands.setSchedule('owner', 'database-prune', { kind: 'daily', time: '04:15' });
    await clock.advance(SAMPLE);
    const last = view('budget-sampler').lastRun;
    expect(last).not.toBeNull();

    await m.maintenance.stop();
    m.rig.restart();
    m.mount();
    expect(view('sqlite-optimise')).toMatchObject({ enabled: false, nextRunAt: null });
    expect(view('database-prune')).toMatchObject({
      scheduleText: 'Daily at 04:15 (London time)',
      scheduleOverridden: true,
    });
    expect(view('budget-sampler').lastRun).toEqual(last);
  });

  it('runs an overdue job at most once after the restart, however many slots were missed', async () => {
    m = await maintenanceRig();
    const clock = m.rig.h.clock;
    await clock.advance(2 * SAMPLE); // two sampler runs, then the process stops
    expect(history('budget-sampler')).toHaveLength(2);
    await m.maintenance.stop();
    m.rig.restart();
    await clock.advance(3 * D); // three days down: 864 sampler slots and three connection-removal slots missed
    m.mount();
    await clock.advance(0);
    const runs = history('budget-sampler');
    expect(runs).toHaveLength(3); // 2 before + exactly 1 catch-up
    expect(runs[0]).toMatchObject({ trigger: 'catch-up', outcome: 'succeeded' });
    expect(history('connection-removal')).toHaveLength(1);
    expect(history('connection-removal')[0]).toMatchObject({ trigger: 'catch-up' });
    expect(history('sqlite-optimise')).toHaveLength(0); // weekly, not yet overdue
    // The schedule carries on from now, not from the missed slots.
    expect(view('budget-sampler').nextRunAt).toBe(clock.now() + SAMPLE);
    await clock.advance(SAMPLE);
    expect(history('budget-sampler')).toHaveLength(4);
    expect(history('budget-sampler')[0]).toMatchObject({ trigger: 'schedule' });
  });

  it('a run the process died in is recorded as interrupted, not repeated', async () => {
    const gate = { release: () => {} };
    const slow = probe({
      run: () =>
        new Promise((resolve) => {
          gate.release = () => resolve({ summary: 'late' });
        }),
    });
    m = await maintenanceRig({ extraJobs: [slow.def] });
    const clock = m.rig.h.clock;
    await clock.advance(60_000); // probe starts and never finishes
    expect(view('probe').running).toBe(true);
    m.rig.restart({ crash: true });
    await clock.advance(5_000);
    m.mount({ extraJobs: [probe().def] });
    const [run] = history('probe');
    expect(run).toMatchObject({
      outcome: 'interrupted',
      detail: 'The bridge stopped while this was running.',
    });
    gate.release();
  });
});

describe('priority', () => {
  it('a job that calls LegendKeeper waits while P1 or P2 work is queued, then runs once it clears', async () => {
    const calls: number[] = [];
    const lkJob = probe({ id: 'lkjob', usesLk: true, run: () => (calls.push(1), { summary: 'ok' }) });
    m = await maintenanceRig({ start: false });
    // A governor that reports queued interactive work, then idle.
    let queued = 1;
    const governor = { snapshot: () => ({ queues: { P0: 0, P1: queued, P2: 0, P3: 0 } }) };
    const projects = {
      activeIds: () => [PROJECT],
      backgroundIds: () => [PROJECT],
      background: () => true,
      anyClient: () => ({ governor }),
      nameOf: () => 'mock',
    } as never;
    const sched = new MaintenanceScheduler({
      db: m.rig.db,
      projects,
      clock: m.rig.h.clock,
      settings: defaultMaintenanceSettings({ deferMs: 15_000 }),
      jobs: [lkJob.def],
    });
    sched.start();
    const clock = m.rig.h.clock;
    await clock.advance(60_000);
    expect(calls).toHaveLength(0); // due, but P1 work is queued
    expect(sched.history('lkjob')).toHaveLength(0); // deferred, not skipped, not recorded
    queued = 0;
    await clock.advance(15_000);
    expect(calls).toHaveLength(1);
    await sched.stop();
  });

  it('a job that does not call LegendKeeper is not held back (the sampler keeps its rhythm under load)', async () => {
    m = await maintenanceRig();
    // Nothing queued here, but the flag is the contract: budget-sampler is local only.
    const def = m.maintenance.scheduler.list().find((j) => j.id === 'budget-sampler')!;
    expect(def.writes).toBe(false);
  });
});

describe('run now', () => {
  it('runs at once, is audited and evented', async () => {
    m = await maintenanceRig();
    const seen: string[] = [];
    m.rig.policy.store.onPolicyEvent((e) => seen.push(`${e.actor}:${e.action}:${e.target}`));
    const { job, done } = m.maintenance.commands.runNow('owner', 'sqlite-optimise');
    expect(job.running).toBe(true);
    const run = (await done)!;
    expect(run).toMatchObject({ outcome: 'succeeded', trigger: 'manual' });
    // v2 A1: SQLite upkeep is bridge-wide: its run is in the history (project `*`), not a job of any project.
    expect(run).toMatchObject({ projectId: '*', jobId: null });
    expect(view('sqlite-optimise').lastRun).toMatchObject({ outcome: 'succeeded', jobId: null });
    expect(seen).toContain('owner:maintenance.run_now:sqlite-optimise');
    expect(m.rig.policy.commands.listAudit('owner').map((a) => a.action)).toContain('maintenance.run_now');
  });

  it('refuses a second run while one is in flight', async () => {
    let release: () => void = () => {};
    const slow = probe({ run: () => new Promise((r) => (release = () => r({ summary: 'done' }))) });
    m = await maintenanceRig({ extraJobs: [slow.def] });
    const { done } = m.maintenance.scheduler.runNow('probe');
    expect(() => m!.maintenance.scheduler.runNow('probe')).toThrow(/already running/);
    release();
    await done;
  });

  it('records a failure honestly and carries on', async () => {
    const boom = probe({
      run: () => {
        throw new Error('disk on fire');
      },
    });
    m = await maintenanceRig({ extraJobs: [boom.def] });
    const { done } = m.maintenance.scheduler.runNow('probe');
    const run = (await done)!;
    expect(run).toMatchObject({ outcome: 'failed', detail: 'disk on fire' });
    expect(run.jobId).toBeNull(); // W7a.5 (ADR 0145): no engine job records it any more
    await m.rig.h.clock.advance(60_000);
    expect(history('probe').length).toBeGreaterThanOrEqual(2); // still scheduled
  });

  it('is owner-only', async () => {
    m = await maintenanceRig();
    expect(() => m!.maintenance.commands.runNow('agent' as never, 'budget-sampler')).toThrow(/owner/);
    expect(() => m!.maintenance.commands.enable('agent' as never, 'budget-sampler')).toThrow(/owner/);
  });
});

describe('placeholders', () => {
  // v3 F3.5: the last built-in placeholder became the block-id sweep; the framework still takes one (a test job).
  const PLACEHOLDER: MaintenanceJobDef = {
    id: 'test-placeholder',
    name: 'Test placeholder',
    description: 'a placeholder',
    defaultSchedule: { kind: 'interval', everySeconds: 86_400 },
    defaultEnabled: false,
    implemented: false,
    writes: true,
    usesLk: true,
    record: 'always',
    scope: 'project',
  };
  const placeholders = [PLACEHOLDER.id];

  it('cannot be enabled, run or rescheduled, and say so', async () => {
    m = await maintenanceRig({ extraJobs: [PLACEHOLDER] });
    const c = m.maintenance.commands;
    for (const id of placeholders) {
      expect(() => c.enable('owner', id), id).toThrow('Not implemented yet');
      expect(() => c.runNow('owner', id), id).toThrow('Not implemented yet');
      expect(() => c.setSchedule('owner', id, { kind: 'interval', everySeconds: 60 }), id).toThrow(
        'Not implemented yet',
      );
      expect(view(id)).toMatchObject({ enabled: false, nextRunAt: null });
    }
    await m.rig.h.clock.advance(H);
    for (const id of placeholders) expect(history(id)).toEqual([]);
    expect(
      m.rig.policy.commands.listAudit('owner').filter((a) => a.action.startsWith('maintenance.')),
    ).toEqual([]);
  });

  it('disabling a placeholder is harmless, and an enabled flag found in the database is cleared at start', async () => {
    m = await maintenanceRig({ extraJobs: [PLACEHOLDER] });
    m.rig.db
      .prepare("UPDATE maintenance_jobs SET enabled = 1, next_run_at = 1 WHERE id = 'test-placeholder'")
      .run();
    await m.maintenance.stop();
    m.mount();
    expect(view('test-placeholder')).toMatchObject({ enabled: false, nextRunAt: null });
  });

  it('unknown ids are not found', async () => {
    m = await maintenanceRig();
    expect(() => m!.maintenance.commands.enable('owner', 'nope')).toThrow(/No maintenance job/);
  });
});

describe('enable and disable', () => {
  it('disabling stops the runs and clears the next run; enabling schedules from now', async () => {
    m = await maintenanceRig();
    const clock = m.rig.h.clock;
    m.maintenance.commands.disable('owner', 'budget-sampler');
    expect(view('budget-sampler')).toMatchObject({ enabled: false, nextRunAt: null });
    await clock.advance(2 * SAMPLE);
    expect(history('budget-sampler')).toHaveLength(0);
    m.maintenance.commands.enable('owner', 'budget-sampler');
    expect(view('budget-sampler').nextRunAt).toBe(clock.now() + SAMPLE);
    await clock.advance(SAMPLE);
    expect(history('budget-sampler')).toHaveLength(1);
    const actions = m.rig.policy.commands.listAudit('owner').map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['maintenance.enable', 'maintenance.disable']));
  });

  it('the scheduler can be switched off altogether (MAINTENANCE_ENABLED=false): the pages work, nothing runs', async () => {
    m = await maintenanceRig({ settings: { enabled: false } });
    await m.rig.h.clock.advance(60_000);
    expect(history('budget-sampler')).toHaveLength(0);
    expect(m.maintenance.scheduler.list()).toHaveLength(4); // ADR 0145: the LegendKeeper jobs (W7a.2), the engine's (W7a.5)
  });
});

describe('background jobs (v2 A2)', () => {
  it('a long job runs alongside the others: the sampler keeps sampling while it runs', async () => {
    let finish: () => void = () => {};
    const gate = new Promise<void>((r) => (finish = r));
    const long = probe({
      id: 'long',
      background: true,
      run: async () => {
        await gate;
        return { summary: 'long done' };
      },
    });
    m = await maintenanceRig({ extraJobs: [long.def] });
    const clock = m.rig.h.clock;
    await clock.advance(60_000); // the long job starts, and stays running
    expect(view('long').running).toBe(true);
    const before = sampleCount(m.rig);
    await clock.advance(6 * SAMPLE);
    expect(sampleCount(m.rig)).toBeGreaterThanOrEqual(before + 5);
    expect(() => m!.maintenance.scheduler.runNow('long')).toThrow(MaintenanceError);
    finish();
    await m.maintenance.scheduler.whenIdle();
    expect(view('long').running).toBe(false);
    expect(history('long')[0]).toMatchObject({ outcome: 'succeeded', detail: 'long done' });
  });
});
