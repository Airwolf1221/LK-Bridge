/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- parsed JSON replies and mock data in tests */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemClock } from '../../src/lk/index.js';
import { recordBudgetSample } from '../../src/maintenance/budget-samples.js';
import { LkModel } from '../jobs/lk-model.js';
import { PROJECT, startAdminStack, type AdminStack } from './helpers.js';

const model = new LkModel(() => systemClock.now());
model.seedResource('res1', {
  name: 'Kingdom',
  blocks: [{ kind: 'paragraph', content: [{ text: 'Hello' }] }],
});
let stack: AdminStack;
beforeAll(async () => {
  stack = await startAdminStack({ respond: model.respond });
});
afterAll(() => stack.close());

describe('overview', () => {
  it('reports health and the headline gauges (LEFT-2: no writes in the last minute)', async () => {
    const r = await stack.get('/api/admin/overview?refresh=true');
    expect(r.status).toBe(200);
    const o = r.json;
    expect(o.health).toMatchObject({ reachable: true, plan: 'ok' });
    // W7a.5 (ADR 0145): the engine's controls, jobs, errors and proposals went with it.
    for (const k of [
      'writes',
      'controls',
      'activeJobs',
      'errorsLastHour',
      'pendingProposals',
      'unknownWrites',
    ])
      expect(o[k], k).toBeUndefined();
    expect(o.budget.gauges.map((g: any) => g.tier)).toEqual([
      'write-min',
      'key-min',
      'key-hour',
      'project-hour',
    ]);
    expect(o.budget.queues).toEqual({ P0: 0, P1: 0, P2: 0, P3: 0, P4: 0 });
  });

  it('reads the key’s role from what LegendKeeper shows of the members (emails are visible to ADMIN keys only)', async () => {
    const m = new LkModel(() => systemClock.now());
    m.members.set('m1', { id: 'm1', email: 'someone@example.invalid', role: 'ADMIN' });
    const admin = await startAdminStack({ respond: m.respond });
    try {
      const h = (await admin.get('/api/admin/overview?refresh=true')).json.health;
      expect(h).toMatchObject({ reachable: true, plan: 'ok', keyRole: 'ADMIN', note: null });
    } finally {
      await admin.close();
    }
    const m2 = new LkModel(() => systemClock.now());
    m2.members.set('m1', { id: 'm1', role: 'MEMBER' }); // no email: a MEMBER key
    const member = await startAdminStack({ respond: m2.respond });
    try {
      expect((await member.get('/api/admin/overview?refresh=true')).json.health.keyRole).toBe('MEMBER');
    } finally {
      await member.close();
    }
  });

  it('reports an unreachable or unpaid LegendKeeper without throwing', async () => {
    const down = await startAdminStack({
      respond: () => ({
        status: 402,
        body: { message: 'Paid plan required', code: 'PAID_PLAN_REQUIRED', requestId: 'r' },
      }),
    });
    try {
      const o = (await down.get('/api/admin/overview')).json;
      expect(o.health).toMatchObject({ plan: 'unpaid', reachable: true });
      expect(o.health.note).toMatch(/paid plan/);
    } finally {
      await down.close();
    }
  });
});

it('paginates filtered audit entries even when timestamps are identical', async () => {
  const action = 'test.audit';
  const put = stack.db.prepare('INSERT INTO audit_log (at, actor, action, target) VALUES (?, ?, ?, ?)');
  const at = Date.now();
  put.run(at, 'owner', action, 'first');
  put.run(at, 'owner', 'test.other', 'different action');
  put.run(at, 'owner', action, 'second');

  const first = await stack.get(`/api/admin/audit?action=${action}&limit=1`);
  expect(first.status).toBe(200);
  expect(first.json.entries).toEqual([
    expect.objectContaining({ at, actor: 'owner', action, target: 'second' }),
  ]);
  expect(first.json.nextBeforeId).toBe(first.json.entries[0].id);
  const second = await stack.get(
    `/api/admin/audit?action=${action}&limit=1&beforeId=${first.json.nextBeforeId}`,
  );
  expect(second.json).toMatchObject({
    entries: [expect.objectContaining({ at, action, target: 'first' })],
    nextBeforeId: null,
  });
});

describe('budgets', () => {
  it('shows every tier, the queues, reserve floors, drift and a 24 hour history in buckets', async () => {
    for (let i = 0; i < 3; i++)
      recordBudgetSample(stack.db, PROJECT, stack.runtime.projects.client(PROJECT)!.governor.snapshot());
    const b = (await stack.get('/api/admin/budgets')).json;
    expect(Object.keys(b.snapshot.tiers)).toEqual(
      expect.arrayContaining([
        'write-min',
        'write-hour',
        'key-min',
        'key-hour',
        'key-day',
        'project-hour',
        'items-min',
        'items-hour',
        'upload',
      ]),
    );
    expect(b.snapshot.tiers.upload).toMatchObject({ reactiveOnly: true, limit: null });
    expect(b.snapshot.queues).toEqual({ P0: 0, P1: 0, P2: 0, P3: 0, P4: 0 });
    expect(b.reserveFloors.current).toEqual({ interactive: 0.1, job: 0.25, maintenance: 0.5, bulk: 0.7 });
    expect(b.projectDrift === null || typeof b.projectDrift.delta === 'number').toBe(true);
    expect(b.samples.count).toBeGreaterThanOrEqual(3);
    expect(b.samples.points.length).toBeGreaterThanOrEqual(1);
    expect(b.samples.points[0].tiers['write-min']).toMatchObject({ limit: 120 });
    expect(b.samples.bucketMs).toBeGreaterThanOrEqual(10_000);
    expect((await stack.get('/api/admin/budgets?hours=99')).status).toBe(400);
  });

  it('keeps at most the requested number of points however many samples there are', async () => {
    const { bucketSamples } = await import('../../src/admin/routes/budgets.js');
    const samples = Array.from({ length: 8640 }, (_, i) => ({
      at: 1_000_000 + i * 10_000,
      tiers: { 'write-min': { used: i % 100, limit: 120 } },
      queues: { P1: i % 3 },
      inFlight: 0,
    })) as unknown as Parameters<typeof bucketSamples>[0];
    const out = bucketSamples(samples, 1_000_000, 1_000_000 + 8640 * 10_000, 288);
    expect(out.points.length).toBeLessThanOrEqual(289);
    expect(Math.max(...out.points.map((p) => p.tiers['write-min']!.used))).toBe(99); // spikes survive
  });
});

// The interim sampler's tests moved with it: the budget-sampler job is tested in test/maintenance/jobs.test.ts.

describe('clients and access view', () => {
  it('lists profiles with their kind and scope, grants and PATs with profile and last use, and the default scope', async () => {
    // (W7a.5: the jobs tests that made this profile and its token went with the engine.)
    const profile = stack.policy.commands.createProfile('owner', {
      label: 'Writer bot',
      kind: 'claude',
      scope: 'write',
    });
    stack.services.pats.create({ name: 'bot', profileId: profile.id });
    const c = (await stack.get('/api/admin/clients')).json;
    expect(c.defaultScope).toBe('read');
    expect(c.kinds).toEqual(['claude', 'chatgpt', 'gemini', 'claude-code', 'other']);
    expect(c.scopes).toEqual(['read', 'write']);
    const bot = c.profiles.find((p: any) => p.label === 'Writer bot');
    expect(bot).toMatchObject({ kind: 'claude', scope: 'write', connections: 1 });
    const conn = c.connections.find((x: any) => x.label === 'bot');
    expect(conn).toMatchObject({ type: 'pat', profile: 'Writer bot', scope: 'write', active: true });
    expect(conn).toHaveProperty('lastUsedAt');
    expect(JSON.stringify(c)).not.toMatch(/lkb_pat_/);
  });
});

describe('audit', () => {
  it('lists the owner commands newest first', async () => {
    const a = (await stack.get('/api/admin/audit?limit=5')).json.entries;
    expect(a.length).toBeGreaterThan(0);
    expect(a[0].at).toBeGreaterThanOrEqual(a.at(-1).at);
    expect(a.every((x: any) => x.actor === 'owner' || x.actor === 'system')).toBe(true);
    expect(
      (await stack.get('/api/admin/audit?action=profile.create')).json.entries.every(
        (x: any) => x.action === 'profile.create',
      ),
    ).toBe(true);
  });
});

describe('secrets and the log', () => {
  it('never writes a token, cookie or CSRF value to the log while the owner creates and revokes access', async () => {
    const s = await startAdminStack({ respond: model.respond, captureLogs: true });
    try {
      const profile =
        s.policy.commands.listProfiles('owner')[0] ??
        s.policy.commands.createProfile('owner', { label: 'Logged', kind: 'other' });
      const made = await s.post('/api/admin/clients/pats', { name: 'Log check', profileId: profile.id });
      const token: string = made.json.token;
      await s.get('/api/admin/clients');
      await s.post(`/api/admin/clients/connections/${made.json.pat.id}/revoke`);
      await s.post('/api/admin/writes/pause');
      await s.post('/api/admin/writes/resume');
      const log = s.logs.join('\n');
      expect(log).toContain('/api/admin/clients/pats'); // requests are logged...
      for (const secret of [token.slice('lkb_pat_'.length), s.sessionToken, s.csrf]) {
        expect(log).not.toContain(secret); // ...but no secret is
      }
      expect(log).not.toMatch(/query|\?/); // and query strings are never logged
    } finally {
      await s.close();
    }
  });
});
