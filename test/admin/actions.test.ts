/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- parsed JSON replies and mock data in tests */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';
import { LkModel } from '../jobs/lk-model.js';
import { PROJECT, startAdminStack, type AdminStack } from './helpers.js';
import { systemClock } from '../../src/lk/index.js';

const model = new LkModel(() => systemClock.now());
model.seedResource('res1', {
  name: 'Kingdom',
  blocks: [{ kind: 'paragraph', content: [{ text: 'Hello' }] }],
});
const respond = (req: MockRequest): MockResponse | undefined => model.respond(req);

let stack: AdminStack;
beforeAll(async () => {
  stack = await startAdminStack({ respond });
});
afterAll(() => stack.close());

/** Runs `fn`, then checks it left exactly the audit row and the stream event the action promises. */
async function audited<T>(action: string, target: string | null | RegExp, fn: () => Promise<T>) {
  const rows = stack.audit(action).length;
  const events = stack.events.filter((e) => e.action === action).length;
  const result = await fn();
  const after = stack.audit(action);
  expect(after.length, `audit rows for ${action}`).toBe(rows + 1);
  const row = after[0]!;
  expect(row.actor).toBe('owner');
  if (target instanceof RegExp) expect(row.target).toMatch(target);
  else if (target !== undefined) expect(row.target).toBe(target);
  expect(stack.events.filter((e) => e.action === action).length, `events for ${action}`).toBe(events + 1);
  return { result, row };
}

describe('budgets', () => {
  it('changes reserve floors live and can reset them', async () => {
    const gov = stack.runtime.projects.client(PROJECT)!.governor;
    expect(gov.settings.reserveFloors.P2).toBe(0.25);
    await audited('budget.set_reserve_floors', null, () =>
      stack.put('/api/admin/budgets/reserve-floors', {
        interactive: 0.2,
        job: 0.4,
        maintenance: 0.6,
        confirm: true,
      }),
    );
    expect(gov.settings.reserveFloors).toMatchObject({ P0: 0, P1: 0.2, P2: 0.4, P3: 0.6 });
    expect((await stack.get('/api/admin/budgets')).json.reserveFloors.current).toEqual({
      interactive: 0.2,
      job: 0.4,
      maintenance: 0.6,
      bulk: 0.7, // v3 F9: not given, so the default
    });
    const bad = await stack.put('/api/admin/budgets/reserve-floors', {
      interactive: 0.5,
      job: 0.4,
      maintenance: 0.6,
      confirm: true,
    });
    expect(bad.status).toBe(400);
    await stack.put('/api/admin/budgets/reserve-floors', { reset: true, confirm: true });
    expect(gov.settings.reserveFloors.P2).toBe(0.25);
  });

  it('survives a restart: the stored floors are applied when the runtime is built', async () => {
    await stack.put('/api/admin/budgets/reserve-floors', {
      interactive: 0.15,
      job: 0.3,
      maintenance: 0.7,
      confirm: true,
    });
    const { applyStoredSettings } = await import('../../src/admin/index.js');
    const applied = applyStoredSettings(stack.runtime.envConfig, stack.db);
    expect(applied.governor.reserveFloors).toEqual({
      interactive: 0.15,
      job: 0.3,
      maintenance: 0.7,
      bulk: 0.7,
    });
    await stack.put('/api/admin/budgets/reserve-floors', { reset: true, confirm: true });
  });

  // v3 F9 (ADR 0074): the fourth floor, bulk (P4).
  describe('the bulk floor (P4)', () => {
    const put = (body: Record<string, unknown>) =>
      stack.put('/api/admin/budgets/reserve-floors', { ...body, confirm: true });
    const gov = () => stack.runtime.projects.client(PROJECT)!.governor;

    it('is saved, shown and applied live', async () => {
      const r = await put({ interactive: 0.1, job: 0.25, maintenance: 0.5, bulk: 0.8 });
      expect(r.status).toBe(200);
      expect(gov().settings.reserveFloors.P4).toBe(0.8);
      const b = (await stack.get('/api/admin/budgets')).json.reserveFloors;
      expect(b.current).toEqual({ interactive: 0.1, job: 0.25, maintenance: 0.5, bulk: 0.8 });
      expect(b.bulkExplicit).toBe(true);
      await put({ reset: true });
      expect(gov().settings.reserveFloors.P4).toBe(0.7);
      expect((await stack.get('/api/admin/budgets')).json.reserveFloors.bulkExplicit).toBe(false);
    });

    it('refuses a bulk floor below the maintenance floor, naming both', async () => {
      const r = await put({ interactive: 0.1, job: 0.25, maintenance: 0.6, bulk: 0.55 });
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.json)).toContain('The bulk floor (55%) is below the maintenance floor (60%)');
      expect(gov().settings.reserveFloors.P3).toBe(0.5); // nothing changed
    });

    it('the owner-raised P3 floor: with no bulk value the bulk floor follows it up, and back', async () => {
      const r = await put({ interactive: 0.1, job: 0.25, maintenance: 0.85 });
      expect(r.status).toBe(200);
      expect(gov().settings.reserveFloors).toMatchObject({ P3: 0.85, P4: 0.85 });
      const { applyStoredSettings } = await import('../../src/admin/index.js');
      expect(applyStoredSettings(stack.runtime.envConfig, stack.db).governor.reserveFloors.bulk).toBe(0.85);
      await put({ interactive: 0.1, job: 0.25, maintenance: 0.5 }); // the note in the report: back to the default
      expect(gov().settings.reserveFloors).toMatchObject({ P3: 0.5, P4: 0.7 });
      await put({ reset: true });
    });
  });
});

describe('settings', () => {
  it('stores the settings that need a restart, shows them pending, and applies them when the runtime is next built', async () => {
    await audited('settings.tier_limits', null, () =>
      stack.put('/api/admin/settings/tier-limits', { value: { 'write-min': 60 }, confirm: true }),
    );
    const s = (await stack.get('/api/admin/settings')).json.settings;
    expect(s.tierLimits.stored).toEqual({ 'write-min': 60 });
    expect(s.tierLimits.pendingRestart).toBe(true);
    expect(s.tierLimits.running['write-min']).toBe(120);

    const { applyStoredSettings } = await import('../../src/admin/index.js');
    const next = applyStoredSettings(stack.runtime.envConfig, stack.db);
    expect(next.lk.tierLimits['write-min']).toBe(60);
    expect(next.lk.tierLimits['key-min']).toBe(300);

    await stack.put('/api/admin/settings/tier-limits', { value: null, confirm: true });
    const cleared = (await stack.get('/api/admin/settings')).json.settings;
    expect(cleared.tierLimits.pendingRestart).toBe(false);
    // W7a.5 (ADR 0145): read-only mode, per-operation tools, member administration and journal retention went with the
    // job engine; their routes are gone.
    for (const path of ['read-only', 'expose-per-op-tools', 'member-admin', 'journal-retention'])
      expect(
        (await stack.put(`/api/admin/settings/${path}`, { value: null, confirm: true })).status,
        path,
      ).toBe(404);
  });

  it('rejects invalid values without storing them', async () => {
    const rows = stack.audit().length;
    for (const [path, value] of [
      ['tier-limits', { 'write-min': -4 }],
      ['tier-limits', { upload: 5 }],
      ['tier-limits', { bogus: 5 }],
    ] as const) {
      const r = await stack.put(`/api/admin/settings/${path}`, { value, confirm: true });
      expect(r.status, `${path} ${JSON.stringify(value)}`).toBe(400);
    }
    expect(stack.audit().length).toBe(rows);
  });
});

describe('clients and access', () => {
  it('creates a profile, sets scopes with a confirmation for raising, and sets the default scope', async () => {
    const created = await audited('profile.create', /^prof_/, () =>
      stack.post('/api/admin/clients/profiles', { label: 'Test agent', kind: 'other' }),
    );
    const profile = created.result.json.profile;
    expect(profile).toMatchObject({ label: 'Test agent', scope: 'read' });
    // CR-2026-11-R2 (R2-50): a raise needs the owner's re-authentication first (test/admin/r2-scope-reauth.test.ts).
    stack.db
      .prepare('UPDATE auth_owner_sessions SET reauth_at = ? WHERE session_hash = ?')
      .run(Math.floor(Date.now() / 1000), stack.services.sessionHash(stack.sessionToken));

    const refused = await stack.put(`/api/admin/clients/profiles/${profile.id}/scope`, { scope: 'write' });
    expect(refused.status).toBe(409);
    expect(refused.json.error.code).toBe('CONFIRMATION_REQUIRED');
    expect(stack.policy.store.getProfile(profile.id)?.scope).toBe('read');

    await audited('profile.set_scope', profile.id, () =>
      stack.put(`/api/admin/clients/profiles/${profile.id}/scope`, { scope: 'propose', confirmRaise: true }),
    );
    expect(stack.policy.store.getProfile(profile.id)?.scope).toBe('propose');
    // Lowering needs no confirmation.
    await stack.put(`/api/admin/clients/profiles/${profile.id}/scope`, { scope: 'read' });
    expect(stack.policy.store.getProfile(profile.id)?.scope).toBe('read');

    expect((await stack.put('/api/admin/clients/default-scope', { scope: 'write' })).json.error.code).toBe(
      'CONFIRMATION_REQUIRED',
    );
    await audited('policy.set_default_scope', 'default_scope', () =>
      stack.put('/api/admin/clients/default-scope', { scope: 'propose', confirmRaise: true }),
    );
    await stack.put('/api/admin/clients/default-scope', { scope: 'read' });
  });

  it('shows or hides the low-level tools per profile: off by default, audited, no confirmation (v2 B2)', async () => {
    const created = await stack.post('/api/admin/clients/profiles', { label: 'Tools agent', kind: 'other' });
    const profile = created.json.profile;
    expect(profile.showLowLevelTools).toBe(false);
    const listed = (await stack.get('/api/admin/clients')).json.profiles.find(
      (p: any) => p.id === profile.id,
    );
    expect(listed.showLowLevelTools).toBe(false);

    const on = await audited('profile.set_low_level_tools', profile.id, () =>
      stack.put(`/api/admin/clients/profiles/${profile.id}/low-level-tools`, { show: true }),
    );
    expect(on.result.json.profile.showLowLevelTools).toBe(true);
    expect(stack.policy.store.getProfile(profile.id)?.showLowLevelTools).toBe(true);
    expect(on.row).toMatchObject({
      before: { showLowLevelTools: false },
      after: { showLowLevelTools: true },
    });
    // It changes what is listed, never the scope.
    expect(stack.policy.store.getProfile(profile.id)?.scope).toBe('read');
    await stack.put(`/api/admin/clients/profiles/${profile.id}/low-level-tools`, { show: false });
    expect(stack.policy.store.getProfile(profile.id)?.showLowLevelTools).toBe(false);
    expect(
      (await stack.put(`/api/admin/clients/profiles/${profile.id}/low-level-tools`, { show: 'yes' })).status,
    ).toBe(400);
    expect(
      (await stack.put('/api/admin/clients/profiles/prof_nope/low-level-tools', { show: true })).status,
    ).toBe(404);
  });

  it('creates a PAT, shows the token once, never again and never in the audit log or events', async () => {
    const profile = stack.policy.commands.listProfiles('owner').find((p) => p.label === 'Test agent')!;
    const { result, row } = await audited('pat.create', /^pat_/, () =>
      stack.post('/api/admin/clients/pats', { name: 'Laptop', profileId: profile.id, expiresInDays: 30 }),
    );
    expect(result.status).toBe(201);
    const { token, pat, shownOnce } = result.json;
    expect(token).toMatch(/^lkb_pat_/);
    expect(shownOnce).toBe(true);
    expect(pat).toMatchObject({ name: 'Laptop', profileId: profile.id });
    // It works as a bearer token at /mcp...
    const mcp = await stack.bridge.fetch(stack.bridge.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
    });
    expect(mcp.status).not.toBe(401);
    // ...and appears nowhere afterwards.
    const secretPart = token.slice('lkb_pat_'.length);
    expect(JSON.stringify(row)).not.toContain(secretPart);
    expect(JSON.stringify(stack.events)).not.toContain(secretPart);
    for (const path of [
      '/api/admin/clients',
      '/api/admin/audit',
      '/api/admin/overview',
      '/api/admin/settings',
    ]) {
      expect((await stack.get(path)).text, path).not.toContain(secretPart);
    }
    const listed = (await stack.get('/api/admin/clients')).json.connections.find((c: any) => c.id === pat.id);
    expect(listed).toMatchObject({ type: 'pat', label: 'Laptop', profile: 'Test agent', active: true });
    expect(listed.lastUsedAt).toBeTypeOf('number'); // the ping above

    // Revoke.
    await audited('connection.revoke', pat.id, () =>
      stack.post(`/api/admin/clients/connections/${pat.id}/revoke`),
    );
    const denied = await stack.bridge.fetch(stack.bridge.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
    });
    expect(denied.status).toBe(401);
  });

  it('moves a connection to another profile and rejects bad PAT requests', async () => {
    const profiles = stack.policy.commands.listProfiles('owner');
    const a = profiles.find((p) => p.label === 'Test agent')!;
    const created = stack.services.pats.create({ name: 'Mover', profileId: a.id });
    const other = (await stack.post('/api/admin/clients/profiles', { label: 'Other agent', kind: 'claude' }))
      .json.profile;
    await audited('connection.set_profile', created.pat.id, () =>
      stack.put(`/api/admin/clients/connections/${created.pat.id}/profile`, { profileId: other.id }),
    );
    expect((await stack.post('/api/admin/clients/pats', { name: '', profileId: a.id })).status).toBe(400);
    expect(
      (await stack.post('/api/admin/clients/pats', { name: 'x', profileId: 'prof_missing' })).status,
    ).toBe(404);
    expect(
      (await stack.post('/api/admin/clients/pats', { name: 'x', profileId: a.id, expiresInDays: 0 })).status,
    ).toBe(400);
  });
});
