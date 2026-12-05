/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- parsed JSON tool and dashboard results */
/**
 * P1 (ADR 0095): the test world as a background sandbox. Two mock LegendKeeper projects behind the real bridge
 * (`alpha`, standing for Arkona, and `beta`, standing for the test world), `beta` marked as a sandbox:
 *
 * 1. invisible to agents: `list_projects` lists only alpha; every tool treats beta as unknown, word for word as a project
 *    that does not exist; a write that names no project goes to alpha;
 * 2. "Visible to agents" (an audited dashboard setting, off by default) lifts that for beta, and records when;
 * 3. no background work for it: the maintenance scheduler (scheduled and manual), the budget sampler, change snapshots,
 *    full snapshots, audits, the full-text index, the inconsistency sweep queue and the chronology automation all skip
 *    it, while alpha is unaffected, whether or not beta is visible to agents;
 * 4. the dashboard shows one world, and a "Test world" section's facts (sandbox status, last used) on the Projects page.
 *
 * No live system: LegendKeeper is the mock.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defaultMaintenanceSettings } from '../../src/config/index.js';
import { systemClock, type Clock } from '../../src/lk/index.js';
import { MaintenanceScheduler, type MaintenanceJobDef } from '../../src/maintenance/index.js';
import type { PriorityClass } from '../../src/lk/index.js';
import { createAfterEdit } from '../../src/chronology/after-edit.js';
import { IDS, startTwoProjects, type TwoProjects } from './helpers.js';

let t: TwoProjects;
let writer: { client: Client; patId: string };
let reader: { client: Client; patId: string };

const store = () => t.stack.runtime.projects.store;
const setSandbox = (on: boolean) => {
  store().setSandbox(IDS.beta, on);
  t.stack.runtime.projects.refresh();
};
const setVisible = (value: boolean | null) =>
  t.admin.put('/projects/beta/settings', { key: 'visibleToAgents', value });

beforeAll(async () => {
  t = await startTwoProjects();
  writer = await t.connect('sandbox-writer', 'write');
  reader = await t.connect('sandbox-reader', 'read');
  setSandbox(true);
});
beforeEach(async () => {
  // Every test starts from the same state: beta is a sandbox and not visible to agents.
  await setVisible(null);
  setSandbox(true);
});
afterAll(() => t?.close());

describe('invisible to agents', () => {
  it('list_projects lists only the ordinary project, and writes no longer need a project', async () => {
    const r = await t.call(reader.client, 'list_projects');
    expect(r.isError, r.text).toBe(false);
    expect(r.body).toMatchObject({ count: 1, default: 'alpha', writesNeedProject: false });
    expect(r.body.projects.map((p: { name: string }) => p.name)).toEqual(['alpha']);
    expect(r.text).not.toContain('beta');
    expect(r.text).not.toContain(IDS.beta);
    // The budget line is the visible project's, too.
    expect(r.footer).toContain('budget (alpha)');
  });

  it('every tool treats the sandbox as unknown: the same refusal as a project that does not exist', async () => {
    const hidden = await t.call(reader.client, 'bridge_info', { project: 'beta' });
    const byId = await t.call(reader.client, 'bridge_info', { project: IDS.beta });
    const missing = await t.call(reader.client, 'bridge_info', { project: 'gamma' });
    for (const r of [hidden, byId, missing]) {
      expect(r.isError, r.text).toBe(true);
      expect(r.body.error).toMatchObject({ code: 'UNKNOWN_PROJECT', registered: ['alpha'] });
      expect(r.footer).toContain('budget (alpha)');
    }
    // Word for word, apart from the name that was asked for.
    const shape = (text: string, name: string) => text.split(name).join('<asked>');
    expect(shape(hidden.body.error.message, 'beta')).toBe(shape(missing.body.error.message, 'gamma'));
    expect(shape(byId.body.error.message, IDS.beta)).toBe(shape(missing.body.error.message, 'gamma'));
    // A read tool, a write tool and the fallback tools all refuse it, and nothing reaches LegendKeeper for it.
    const before = t.writesAt('beta');
    const calls = [
      await t.call(reader.client, 'bridge_budget', { project: 'beta' }),
      await t.call(reader.client, 'lk_api_read', {
        operationId: 'getResource',
        params: { path: { resourceId: 'beta_root' } },
        project: 'beta',
      }),
      await t.call(writer.client, 'lk_api_write', {
        operationId: 'createResource',
        params: { body: { name: 'Must not exist' } },
        project: 'beta',
      }),
    ];
    for (const c of calls) {
      expect(c.isError, c.text).toBe(true);
      expect(c.body.error.code, c.text).toBe('UNKNOWN_PROJECT');
      expect(c.text).not.toContain(IDS.beta);
    }
    expect(t.writesAt('beta')).toBe(before);
    expect([...t.models.beta.resources.values()].some((r) => r.name === 'Must not exist')).toBe(false);
  });

  it('bridge_info names only the visible project', async () => {
    const r = await t.call(reader.client, 'bridge_info');
    expect(r.isError, r.text).toBe(false);
    expect(r.body.projects).toEqual(['alpha']);
    expect(r.text).not.toContain('beta');
  });

  it('a write that names no project goes to alpha, the only project agents can see', async () => {
    const before = { alpha: t.writesAt('alpha'), beta: t.writesAt('beta') };
    const w = await t.call(writer.client, 'lk_api_write', {
      operationId: 'createResource',
      params: { body: { name: 'Made with no project named' } },
    });
    expect(w.isError, w.text).toBe(false);
    expect(w.body.project).toBe('alpha');
    expect(t.writesAt('alpha')).toBeGreaterThan(before.alpha);
    expect(t.writesAt('beta')).toBe(before.beta);
  });

  it('the tool descriptions no longer tell agents to name a project when one is served', async () => {
    const tools = await writer.client.listTools();
    const withProject = tools.tools.filter((x) => (x.inputSchema.properties ?? {}).project !== undefined);
    expect(withProject.length).toBeGreaterThan(30);
    for (const tool of withProject) {
      const d = String(
        (tool.inputSchema.properties as Record<string, { description?: string }>).project?.description,
      );
      expect(d, tool.name).not.toMatch(/required for a write when several/i);
      expect(d, tool.name).toMatch(/optional/i);
    }
  });
});

describe('"Visible to agents": the owner’s temporary opt-in', () => {
  it('is off by default, and only meaningful for a sandbox project', async () => {
    const all = await t.admin.get('/projects');
    const beta = all.json.projects.find((p: { name: string }) => p.name === 'beta');
    expect(beta).toMatchObject({ isSandbox: true, agentVisible: false, agentVisibleSince: null });
    // Refused for an ordinary project, with the reason.
    const refused = await t.admin.put('/projects/alpha/settings', { key: 'visibleToAgents', value: true });
    expect(refused.status, refused.text).toBe(400);
    expect(refused.json.error.message).toMatch(/sandbox/);
  });

  it('switching it on lists the sandbox, makes it usable, records when, and is audited', async () => {
    const at = Date.now();
    const on = await setVisible(true);
    expect(on.status, on.text).toBe(200);
    const row = store().byName('beta')!;
    expect(row.agentVisibleSince).toBeGreaterThanOrEqual(at);
    expect(row.settings).toMatchObject({ visibleToAgents: true });
    const audit = t.stack.runtime.policy.store
      .listAudit({ action: 'project.set_setting' })
      .find((a) => (a.after as { key?: string } | null)?.key === 'visibleToAgents');
    expect(audit).toMatchObject({
      actor: 'owner',
      target: 'beta',
      after: { key: 'visibleToAgents', value: true },
    });

    const list = await t.call(reader.client, 'list_projects');
    expect(list.body).toMatchObject({ count: 2, default: 'alpha', writesNeedProject: true });
    expect(list.body.projects.map((p: { name: string }) => p.name)).toEqual(['alpha', 'beta']);

    // Usable now: by name and by id; and a write that names no project is refused again (two are visible).
    const noProject = await t.call(writer.client, 'lk_api_write', {
      operationId: 'createResource',
      params: { body: { name: 'Needs a project' } },
    });
    expect(noProject.isError, noProject.text).toBe(true);
    expect(noProject.body.error.code).toBe('PROJECT_REQUIRED');
    expect(noProject.body.error.registered).toEqual(['alpha', 'beta']);
    const made = await t.call(writer.client, 'lk_api_write', {
      operationId: 'createResource',
      params: { body: { name: 'Rehearsed on the test world' } },
      project: 'beta',
    });
    expect(made.isError, made.text).toBe(false);
    expect(made.body.project).toBe('beta');
    expect((await t.call(reader.client, 'bridge_info', { project: IDS.beta })).isError).toBe(false);

    const all = await t.admin.get('/projects');
    const beta = all.json.projects.find((p: { name: string }) => p.name === 'beta');
    expect(beta).toMatchObject({ agentVisible: true, agentVisibleSince: row.agentVisibleSince });
  });

  it('still never starts background work for it (change snapshots, full snapshots, audits, the index, sweeps)', async () => {
    const rt = t.stack.runtime;
    // The write just made in beta (a job of its own) owed no change snapshot; the same kind of write in alpha does.
    const jobs = rt.engine.queries.listJobs(IDS.beta, { limit: 20 }) as { id: string }[];
    expect(jobs.length).toBeGreaterThan(0);
    for (const j of jobs) expect(rt.snapshots.index.owedFor(IDS.beta, j.id)).toEqual([]);
    expect(await rt.snapshots.full(IDS.beta, 'test')).toMatchObject({ skipped: true, changed: false });
    expect((await rt.audits.run(IDS.beta, 'manual')).summary).toMatch(/sandbox/);
    expect(await rt.inconsistencies.queue(IDS.beta, { limit: 10 })).toMatchObject({
      subjects: [],
      note: expect.stringMatching(/sandbox/),
    });
    expect(rt.projects.backgroundIds()).toEqual([IDS.alpha]);
  });

  it('switching it off hides the sandbox again and forgets when it was switched on', async () => {
    const off = await setVisible(false);
    expect(off.status, off.text).toBe(200);
    expect(store().byName('beta')!.agentVisibleSince).toBeNull();
    const list = await t.call(reader.client, 'list_projects');
    expect(list.body.projects.map((p: { name: string }) => p.name)).toEqual(['alpha']);
    expect((await t.call(reader.client, 'bridge_info', { project: 'beta' })).body.error.code).toBe(
      'UNKNOWN_PROJECT',
    );
    // Clearing the setting does the same.
    await setVisible(true);
    expect(store().byName('beta')!.agentVisibleSince).not.toBeNull();
    await setVisible(null);
    expect(store().byName('beta')!.agentVisibleSince).toBeNull();
    expect(store().byName('beta')!.settings.visibleToAgents).toBeUndefined();
  });

  it('is forgotten when the project stops being a sandbox, and the project is ordinary again', async () => {
    await setVisible(true);
    setSandbox(false);
    expect(store().byName('beta')).toMatchObject({ agentVisibleSince: null });
    expect(store().byName('beta')!.settings.visibleToAgents).toBeUndefined();
    const list = await t.call(reader.client, 'list_projects');
    expect(list.body.projects.map((p: { name: string }) => p.name)).toEqual(['alpha', 'beta']);
    setSandbox(true);
    const hidden = await t.call(reader.client, 'list_projects');
    expect(hidden.body.projects.map((p: { name: string }) => p.name)).toEqual(['alpha']);
  });
});

describe('no background work for a sandbox project', () => {
  /** A per-project job that records each project it ran for. */
  function recordingJob(id: string, scope: 'project' | 'bridge' = 'project') {
    const ran: (string | null)[] = [];
    const wrapped: MaintenanceJobDef = {
      id,
      name: `Recording job ${id}`,
      description: 'A test job.',
      defaultSchedule: { kind: 'interval', everySeconds: 3600 },
      defaultEnabled: false,
      implemented: true,
      writes: false,
      usesLk: false,
      scope,
      record: 'always',
      run: (ctx) => {
        ran.push(ctx.project?.id ?? null);
        return Promise.resolve({ summary: 'ran' });
      },
    };
    return { def: wrapped, ran };
  }
  function shiftingClock(): Clock & { advance(ms: number): void } {
    let offset = 0;
    return {
      now: () => systemClock.now() + offset,
      setTimeout: (fn, ms) => systemClock.setTimeout(fn, ms),
      clearTimeout: (h) => systemClock.clearTimeout(h),
      advance: (ms) => {
        offset += ms;
      },
    };
  }
  const scheduler = (jobs: MaintenanceJobDef[], clock: Clock = systemClock) =>
    new MaintenanceScheduler({
      db: t.stack.db,
      engine: t.stack.runtime.engine,
      projects: t.stack.runtime.projects,
      clock,
      settings: defaultMaintenanceSettings({ enabled: true }),
      jobs,
    });

  it('a scheduled per-project job runs for the ordinary project only; the ordinary project is unaffected', async () => {
    const clock = shiftingClock();
    const j = recordingJob('sandbox-scheduled');
    const s = scheduler([j.def], clock);
    s.setEnabled(j.def.id, true);
    clock.advance(3_600_000 + 1000);
    await s.tick();
    await s.whenIdle();
    expect(j.ran).toEqual([IDS.alpha]);
    expect(s.history(j.def.id).map((h) => h.projectId)).toEqual([IDS.alpha]);
    expect(s.get(j.def.id).projects!.map((p) => p.projectId)).toEqual([IDS.alpha]);
    await s.stop();
  });

  it('Run now for every project skips it, and Run now for it alone is refused', async () => {
    const j = recordingJob('sandbox-manual');
    const s = scheduler([j.def]);
    await s.runNow(j.def.id).done;
    expect(j.ran).toEqual([IDS.alpha]);
    expect(() => s.runNow(j.def.id, IDS.beta)).toThrow(/sandbox/);
    expect(j.ran).toEqual([IDS.alpha]);
    await s.runNow(j.def.id, IDS.alpha).done;
    expect(j.ran).toEqual([IDS.alpha, IDS.alpha]);
    await s.stop();
    // The same refusal through the dashboard, as a 409 with its code.
    const r = await t.admin.post('/maintenance/chronology-check/run', { project: 'beta' });
    expect(r.status, r.text).toBe(409);
    expect(r.json.error.code).toBe('PROJECT_IS_SANDBOX');
  });

  it('the budget sampler stores samples for the ordinary project only', async () => {
    const rt = t.stack.runtime;
    await rt.maintenance.commands.runNow('owner', 'budget-sampler').done;
    const q = { since: 0, until: Date.now() + 1000, limit: 100 };
    expect(rt.engine.queries.listBudgetSamples(IDS.alpha, q).length).toBeGreaterThan(0);
    expect(rt.engine.queries.listBudgetSamples(IDS.beta, q)).toEqual([]);
  });

  it('change snapshots: a write step in the sandbox owes nothing; the same step in alpha does', async () => {
    const rt = t.stack.runtime;
    const obs = rt.snapshots.observer();
    const step = (projectId: string, jobId: string) => ({
      projectId,
      jobId,
      stepNo: 1,
      opId: 'updateResource',
      params: { path: { resourceId: 'some_page' }, body: { name: 'x' } },
      priority: 'P1' as PriorityClass,
      signal: new AbortController().signal,
      outcome: 'succeeded' as const,
      uncertain: false,
      value: { id: 'some_page' },
    });
    await obs.afterWrite!(step(IDS.beta, 'job-sandbox') as never);
    await obs.afterWrite!(step(IDS.alpha, 'job-ordinary') as never);
    expect(rt.snapshots.index.owedFor(IDS.beta, 'job-sandbox')).toEqual([]);
    expect(rt.snapshots.index.owedFor(IDS.alpha, 'job-ordinary')).toHaveLength(1);
  });

  it('audits and the full-text index: skipped for the sandbox; alpha is not skipped for that reason', async () => {
    const rt = t.stack.runtime;
    const sandbox = await rt.audits.run(IDS.beta, 'manual');
    expect(sandbox).toMatchObject({ state: 'skipped', skipped: true });
    expect(sandbox.summary).toMatch(/sandbox/);
    const ordinary = await rt.audits.run(IDS.alpha, 'manual');
    expect(ordinary.summary).not.toMatch(/sandbox/);
    // The index after a full snapshot: a no-op for the sandbox (no state is created for it).
    rt.appraisal.afterFullSnapshot(IDS.beta);
    expect(
      t.stack.db
        .prepare('SELECT COUNT(*) AS n FROM appraisal_index_state WHERE project_id = ?')
        .get(IDS.beta),
    ).toEqual({ n: 0 });
  });

  it('chronology automation: an edit of the sandbox’s chronology schedules no check', () => {
    const scheduled: string[] = [];
    const hook = createAfterEdit({
      chronology: {
        readiness: () => ({ ok: false }),
        check: () => Promise.reject(new Error('not used')),
      } as never,
      background: { trigger: (key) => void scheduled.push(key) },
      delayMs: () => 1,
      runsFor: (projectId) => t.stack.runtime.projects.background(projectId),
    });
    const change = { jobId: 'j', tool: 'write_page', pages: [] } as never;
    // The sandbox is refused before its chronology is even looked at; alpha reaches the readiness check (not ready here).
    expect(hook(IDS.beta, change)).toBe(false);
    expect(hook(IDS.alpha, change)).toBe(false);
    expect(scheduled).toEqual([]);
  });

  it('a snapshot rehearsal still restores into the sandbox, and counts as the sandbox tooling’s use', () => {
    const rt = t.stack.runtime;
    expect(store().byName('beta')!.sandboxLastUsedAt).toBeNull();
    // The rehearsal's guard: the target must be a served sandbox project (unchanged by this release).
    const target = rt.projects.find('beta');
    expect(target).toMatchObject({ isSandbox: true, status: 'active' });
    const at = Date.now();
    expect(rt.projects.markSandboxUsed(IDS.beta, at)).toBe(true);
    expect(store().byName('beta')!.sandboxLastUsedAt).toBe(at);
    // Never moved back, and never set for an ordinary project.
    expect(rt.projects.markSandboxUsed(IDS.beta, at - 5000)).toBe(false);
    expect(rt.projects.markSandboxUsed(IDS.alpha, at)).toBe(false);
    expect(store().byName('alpha')!.sandboxLastUsedAt).toBeNull();
  });
});

describe('the dashboard shows one world', () => {
  it('the Overview and the budgets list only the ordinary project; the Projects page has the sandbox’s facts', async () => {
    const overview = await t.admin.get('/overview?project=alpha');
    expect(overview.status, overview.text).toBe(200);
    expect(overview.json.projects.map((p: { name: string }) => p.name)).toEqual(['alpha']);
    const budgets = await t.admin.get('/budgets/all');
    expect(budgets.json.projects.map((p: { project: { name: string } }) => p.project.name)).toEqual([
      'alpha',
    ]);
    const counts = await t.admin.get('/proposals/counts?project=alpha');
    expect(Object.keys(counts.json.byProject)).toEqual(['alpha']);
    const review = await t.admin.get('/review/counts?project=alpha');
    expect(Object.keys(review.json.byProject)).toEqual(['alpha']);
    t.stack.runtime.projects.markSandboxUsed(IDS.beta, Date.now());
    const projects = await t.admin.get('/projects');
    const beta = projects.json.projects.find((p: { name: string }) => p.name === 'beta');
    expect(beta).toMatchObject({
      isSandbox: true,
      agentVisible: false,
      status: 'active',
      sandboxLastUsedAt: expect.any(Number),
    });
  });

  it('with no project named, the dashboard never defaults to the sandbox', async () => {
    t.stack.runtime.projects.makeDefault('beta');
    try {
      const overview = await t.admin.get('/overview');
      expect(overview.status, overview.text).toBe(200);
      expect(overview.json.project.name).toBe('alpha');
    } finally {
      t.stack.runtime.projects.makeDefault('alpha');
    }
  });
});
