/**
 * OPS1 (ADR 0111): `GET /api/admin/wiki/status` through the real admin plugin, behind the owner session. It always
 * answers: with the wiki off, or the shadow sync on but the wiki not imported, it says so and what to do (never the
 * bare 503 or 409 the action routes give). No LegendKeeper request is made (the mock would count it).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { startAdminStack, type AdminStack } from './helpers.js';

let stack: AdminStack | null = null;
afterEach(async () => {
  await stack?.close();
  stack = null;
});

describe('GET /api/admin/wiki/status', () => {
  it('answers 200 with the wiki off, saying so and what to do', async () => {
    stack = await startAdminStack();
    const r = await stack.get('/api/admin/wiki/status');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      wikiEnabled: false,
      syncEnabled: false,
      imported: false,
      blocked: { code: 'WIKI_OFF' },
      summary: 'The wiki is switched off in this bridge (WIKI_ENABLED).',
    });
    expect((r.json as { blocked: { todo: string } }).blocked.todo).toMatch(/WIKI_ENABLED/);
    // The action route keeps its code for API callers.
    expect((await stack.post('/api/admin/wiki/images/fetch')).status).toBe(503);
  });

  it('needs the owner session', async () => {
    stack = await startAdminStack();
    expect((await stack.get('/api/admin/wiki/status', { cookie: null })).status).toBe(401);
  });
});
