import { expect, it } from 'vitest';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { frozenWiki, worldFor } from '../wiki/frozen/worlds.js';
import { inMode, startAdminStack } from './helpers.js';

it('FB-119 only the owner can release a specific current reservation on the dashboard', async () => {
  const stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  const wiki = stack.runtime.projects.agentDefault().name;
  const svc = frozenWiki(worldFor('fixture', wiki));
  stack.runtime.wiki.attach(svc);
  try {
    await dueIndex(svc).rebuild();
    const q = new Enrichment(svc, wiki, 'Writer', 'grant_1');
    const next = () => q.next({ type: 'character', limit: 1 }).entities[0]!;
    const { entity, handout } = next();
    const path = '/api/admin/wiki/enrichment';
    const list = await stack.get(path);
    expect(list.text).not.toContain(handout);
    const { holds } = JSON.parse(list.text) as { holds: { reservation: number; entity: string }[] };
    expect(holds).toMatchObject([{ entity, connection: 'Writer' }]);
    const body = { action: 'release', entity, reservation: holds[0]!.reservation };
    expect((await stack.post(path, body, { cookie: null })).status).toBe(401);
    expect((await stack.post(path, body, { csrf: null })).status).toBe(403);
    expect((await inMode(stack, 'shadow', () => stack.post(path, body))).status).toBeGreaterThanOrEqual(400);
    expect(q.detail(entity).state).toBe('inProgress');
    expect((await stack.post(path, body)).status).toBe(200);
    expect(() => q.release(handout, 'Finished')).toThrow(/released/);
    const replacement = next();
    expect(replacement.entity).toBe(entity);
    expect((await stack.post(path, body)).status).toBeGreaterThanOrEqual(400);
    expect(q.recover().handouts).toMatchObject([{ handout: replacement.handout }]);
  } finally {
    stack.runtime.wiki.attach(null);
    svc.close();
    await stack.close();
  }
});
