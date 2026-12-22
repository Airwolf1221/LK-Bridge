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
    const { holds } = JSON.parse(list.text) as { holds: { reservation: string; entity: string }[] };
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

    // A legacy check may have the same page and label as the current page handout.
    const add = svc.db.prepare(`INSERT INTO enrichment_check_holds
      (token,entity_id,neighbour,author,expires,application_seq)
      SELECT ?,e.id,n.id,'Writer',?,0 FROM entities e JOIN entities n ON n.wiki_id=e.wiki_id
      WHERE e.uid=? AND n.id<>e.id AND n.deleted=0 LIMIT 1`);
    const reserve = () => {
      const token = svc.store.uid('en');
      add.run(token, svc.store.now() + 60_000, entity);
      return token;
    };
    const token = reserve();
    const dashboard = await stack.get(path);
    expect(dashboard.text).not.toContain(token);
    expect(dashboard.text).not.toContain(replacement.handout);
    const rows = (JSON.parse(dashboard.text) as { holds: { kind: string; reservation: string }[] }).holds;
    const release = { ...body, reservation: rows.find((r) => r.kind === 'check')!.reservation };
    expect((await stack.post(path, release, { cookie: null })).status).toBe(401);
    expect((await stack.post(path, release, { csrf: null })).status).toBe(403);
    expect((await stack.post(path, release)).status).toBe(200);
    const query = svc.db.prepare('SELECT resolved_at FROM enrichment_check_holds WHERE token=?');
    expect(query.get(token)).toBeUndefined();
    const reissued = reserve();
    expect((await stack.post(path, release)).status).toBeGreaterThanOrEqual(400);
    expect(query.get(reissued)).toEqual({ resolved_at: null });
    expect(q.recover().handouts).toMatchObject([{ handout: replacement.handout }]);
  } finally {
    stack.runtime.wiki.attach(null);
    svc.close();
    await stack.close();
  }
});

it("FB-119 the owner releases all of one connection's handouts from the dashboard", async () => {
  const stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  const wiki = stack.runtime.projects.agentDefault().name;
  const svc = frozenWiki(worldFor('fixture', wiki));
  stack.runtime.wiki.attach(svc);
  try {
    await dueIndex(svc).rebuild();
    const muse = new Enrichment(svc, wiki, 'Muse', 'grant_a');
    const other = new Enrichment(svc, wiki, 'ChatGPT', 'grant_b');
    const mine = muse.next({ type: 'character', limit: 2 }).entities;
    const theirs = other.next({ type: 'place', limit: 1 }).entities;
    expect([mine.length, theirs.length]).toEqual([2, 1]);
    const path = '/api/admin/wiki/enrichment';
    const body = { action: 'release_connection', connection: 'Muse' };
    expect((await stack.post(path, body, { cookie: null })).status).toBe(401);
    expect((await stack.post(path, body, { csrf: null })).status).toBe(403);
    expect((await inMode(stack, 'shadow', () => stack.post(path, body))).status).toBeGreaterThanOrEqual(400);
    expect((await stack.post(path, { action: 'release_connection' })).status).toBe(400);
    expect(muse.recover().handouts).toHaveLength(2);
    const typed = await stack.post(path, { ...body, type: 'place' });
    expect(JSON.parse(typed.text)).toEqual({ released: 0, connection: 'Muse', type: 'place' });
    expect(other.recover().handouts).toHaveLength(1);
    const res = await stack.post(path, body);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ released: 2, connection: 'Muse' });
    expect(muse.recover().handouts).toEqual([]);
    expect(other.recover().handouts).toMatchObject([{ handout: theirs[0]!.handout }]);
    const { holds } = JSON.parse((await stack.get(path)).text) as { holds: { connection: string }[] };
    expect(holds).toMatchObject([{ connection: 'ChatGPT' }]);
  } finally {
    stack.runtime.wiki.attach(null);
    svc.close();
    await stack.close();
  }
});
