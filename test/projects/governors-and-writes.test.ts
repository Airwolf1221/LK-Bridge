/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- parsed JSON tool and dashboard results */
/**
 * v2 A1: each project has its own governor (its own key, so its own tiers), the writer pool is shared fairly, a write
 * must name its project when several are served (REQUIRE_PROJECT_FOR_WRITES), and the per-project read-only flag
 * stops one project's writes only. W7a.2 (ADR 0145): no agent tool writes to LegendKeeper now, so these are checked on
 * the governors, the selector and what list_projects and bridge_info say.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WriterPool, type SlotInfo } from '../../src/jobs/writers.js';
import { IDS, startTwoProjects, type TwoProjects } from './helpers.js';

describe('each project has its own governor', () => {
  let t: TwoProjects;
  beforeAll(async () => {
    // A tiny write tier, the same limit for both projects (LK_TIER_LIMITS is bridge-wide; the counts are not).
    t = await startTwoProjects({ env: { LK_TIER_LIMITS: '{"write-min":3}' } });
  });
  afterAll(() => t.close());

  // W7a.2 (ADR 0145): no agent tool reaches LegendKeeper now, so the governors are checked directly; the tiers,
  // pacing and 429 handling are the governor's own tests (test/unit/governor-*.test.ts).
  it('each project’s client has a governor of its own, counting nothing for the other', () => {
    const alpha = t.stack.runtime.projects.anyClient(IDS.alpha)!;
    const beta = t.stack.runtime.projects.anyClient(IDS.beta)!;
    expect(alpha.governor).not.toBe(beta.governor);
    expect(alpha.budgetFooter('alpha')).toMatch(/^budget \(alpha\): /);
    expect(beta.budgetFooter('beta')).toMatch(/^budget \(beta\): /);
    expect(beta.governor.snapshot().tiers['write-min'].used).toBe(0);
  });
});

describe('the writer pool is shared fairly across projects', () => {
  const info = (projectId: string, n: number): SlotInfo => ({
    projectId,
    jobId: `${projectId}-${n}`,
    stepNo: 1,
    opId: 'createResource',
    lockKey: null,
    resourceId: null,
    documentId: null,
  });

  it('a project with a long queue cannot keep another project’s write waiting for more than one turn', async () => {
    const pool = new WriterPool(1, () => 0);
    const order: string[] = [];
    const releases: (() => void)[] = [];
    const take = (i: SlotInfo) =>
      void pool.acquire(i).then((release) => {
        order.push(i.jobId);
        releases.push(release);
      });
    for (let n = 1; n <= 4; n++) take(info(IDS.alpha, n));
    take(info(IDS.beta, 1));
    take(info(IDS.beta, 2));
    const drain = async () => {
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
        await Promise.resolve();
        releases.shift()?.();
      }
      await Promise.resolve();
    };
    await drain();
    expect(order).toEqual([
      `${IDS.alpha}-1`,
      `${IDS.beta}-1`,
      `${IDS.alpha}-2`,
      `${IDS.beta}-2`,
      `${IDS.alpha}-3`,
      `${IDS.alpha}-4`,
    ]);
  });

  it('WRITERS_MAX is bridge-wide: two slots are shared by both projects', () => {
    const pool = new WriterPool(2, () => 0);
    void pool.acquire(info(IDS.alpha, 1));
    void pool.acquire(info(IDS.alpha, 2));
    void pool.acquire(info(IDS.beta, 1));
    const v = pool.view();
    expect(v.busy).toBe(2);
    expect(v.slots.map((s) => (s.state === 'busy' ? s.projectId : null))).toEqual([IDS.alpha, IDS.alpha]);
    expect(v.waiting.map((w) => w.projectId)).toEqual([IDS.beta]);
  });
});

describe('REQUIRE_PROJECT_FOR_WRITES', () => {
  let t: TwoProjects;
  beforeAll(async () => {
    t = await startTwoProjects();
  });
  afterAll(() => t.close());

  // W7a.2 (ADR 0145): the write tools are the wiki's now; the rule is the selector's, checked on the runtime's own.
  it('with two projects, a write without project is refused; a read takes the default', () => {
    const w = t.stack.runtime.selector.select(undefined, 'write');
    expect(w).toMatchObject({
      ok: false,
      error: { code: 'PROJECT_REQUIRED', registered: ['alpha', 'beta'] },
    });
    expect(!w.ok && w.error.message).toMatch(/must name one/);
    expect(t.stack.runtime.selector.select(undefined, 'read')).toMatchObject({
      ok: true,
      project: { name: 'alpha' },
    });
    expect(t.stack.runtime.selector.select('beta', 'write')).toMatchObject({
      ok: true,
      project: { name: 'beta' },
    });
  });

  it('when turned off, a write without project goes to the default project', async () => {
    const off = await startTwoProjects({ env: { REQUIRE_PROJECT_FOR_WRITES: 'false' } });
    try {
      expect(off.stack.runtime.selector.select(undefined, 'write')).toMatchObject({
        ok: true,
        project: { name: 'alpha' },
      });
      const { client } = await off.connect('no-need', 'write');
      const info = await off.call(client, 'list_projects');
      expect(info.body.writesNeedProject).toBe(false);
    } finally {
      await off.close();
    }
  });

  it('with one project, a write without project is allowed', async () => {
    const one = await startTwoProjects({
      env: { LK_PROJECTS: 'alpha', LK_PROJECT_BETA_API_KEY: '', LK_DEFAULT_PROJECT: '' },
    });
    try {
      expect(one.stack.runtime.selector.select(undefined, 'write')).toMatchObject({
        ok: true,
        project: { name: 'alpha' },
      });
      const { client } = await one.connect('only-one', 'write');
      const list = await one.call(client, 'list_projects');
      expect(list.body).toMatchObject({ count: 1, default: 'alpha', writesNeedProject: false });
      // Beta is not configured, so naming it is refused with the one registered name.
      expect(one.stack.runtime.selector.select('beta', 'read')).toMatchObject({
        ok: false,
        error: { code: 'UNKNOWN_PROJECT', registered: ['alpha'] },
      });
    } finally {
      await one.close();
    }
  });
});

describe('the per-project read-only flag', () => {
  let t: TwoProjects;
  beforeAll(async () => {
    t = await startTwoProjects();
  });
  afterAll(() => t.close());

  it('is set on one project only, is audited, and shows in list_projects', async () => {
    const { client } = await t.connect('read-only', 'write');
    // The dashboard change needs a confirmation.
    expect((await t.admin.put('/projects/beta/read-only', { value: true })).status).toBe(400);
    const set = await t.admin.put('/projects/beta/read-only', { value: true, confirm: true });
    expect(set.status, set.text).toBe(200);
    const audit = t.stack.audit('project.set_read_only');
    expect(audit[0]).toMatchObject({ action: 'project.set_read_only', target: 'beta' });

    const list = await t.call(client, 'list_projects');
    expect(list.body.projects.map((p: { name: string; readOnly: boolean }) => [p.name, p.readOnly])).toEqual([
      ['alpha', false],
      ['beta', true],
    ]);
    // And it can be turned off again.
    await t.admin.put('/projects/beta/read-only', { value: false, confirm: true });
    const again = await t.call(client, 'list_projects');
    expect(again.body.projects.every((p: { readOnly: boolean }) => !p.readOnly)).toBe(true);
  });

  it('the flag survives a restart (it is stored on the project row)', () => {
    const row = t.stack.db.prepare('SELECT read_only FROM projects WHERE id = ?').get(IDS.alpha) as {
      read_only: number;
    };
    expect(row.read_only).toBe(0);
    t.stack.runtime.projects.setReadOnly(IDS.alpha, true);
    expect(
      (
        t.stack.db.prepare('SELECT read_only FROM projects WHERE id = ?').get(IDS.alpha) as {
          read_only: number;
        }
      ).read_only,
    ).toBe(1);
    t.stack.runtime.projects.setReadOnly(IDS.alpha, false);
  });
});
