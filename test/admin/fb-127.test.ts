import { expect, it } from 'vitest';
import { startAdminStack } from './helpers.js';

it('FB-127 rejects obsolete browser writes before the handler, including a deploy after the session check', async () => {
  const stack = await startAdminStack();
  try {
    const path = '/api/admin/security/sessions/revoke-all';
    const headers = { 'x-lkb-build': 'earlier-release' };
    const submit = (extra: Record<string, string>) => stack.post(path, { confirm: true }, { headers: extra });
    expect((await stack.post(path, {}, { headers, csrf: null })).status).toBe(403);
    expect((await stack.post(path, {}, { headers, cookie: null })).status).toBe(401);
    expect(await submit(headers)).toMatchObject({
      status: 412,
      json: { error: { code: 'DASHBOARD_OUTDATED' } },
    });
    expect((await submit({ 'sec-fetch-dest': 'empty' })).status).toBe(412);
    const session = await stack.get('/api/admin/session');
    expect(session.status).toBe(200);
    const build = session.headers.get('x-lkb-build')!;
    expect(build).toBeTruthy();
    for (const route of ['/ui/wiki-questions', '/ui/index.html']) {
      const page = await fetch(stack.base + route, { headers: { cookie: stack.cookie } });
      expect(await page.text()).toContain(`name="lkb-build" content="${build}"`);
    }
    expect((await submit({ 'x-lkb-build': build })).status).toBe(200);
    expect((await stack.get('/api/admin/session')).status).toBe(401);
  } finally {
    await stack.close();
  }
});
