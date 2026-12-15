/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- route JSON */
/**
 * W4c.3 (ADR 0124): the collection endpoints through the real admin stack: owner session only; reads always; changes
 * refused in words while the live wiki is a shadow and taken once it is primary, each one owner revision; a change on an
 * old version a 409; Browse's text filter. No route makes a LegendKeeper request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import { startAdminStack } from './helpers.js';

const E = '/api/admin/wiki/edit';
const R = '/api/admin/wiki/read';

async function stackIn(mode: 'shadow' | 'primary') {
  const dir = mkdtempSync(join(tmpdir(), `w4c3-collections-${mode}-`));
  const stack = await startAdminStack({
    env: { WIKI_ENABLED: 'true', WIKI_MODE: mode, WIKI_TRIAL_DB_PATH: join(dir, 'trial', 'wiki-trial.db') },
  });
  const name = stack.runtime.projects.agentDefault().name;
  const live = WikiService.open(':memory:', { liveChecks: true });
  const x = buildReaderWorld(live, name);
  stack.runtime.wiki.attach(live);
  return {
    stack,
    live,
    name,
    x,
    close: async () => {
      stack.runtime.wiki.attach(null);
      live.close();
      await stack.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('collections, the live wiki a shadow', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('shadow');
  });
  afterAll(async () => s.close());

  it('are for the owner’s session only', async () => {
    for (const path of [
      `${R}/collections`,
      `${R}/collection?uid=co_0000000000000000`,
      `${R}/collections-of?entity=x`,
    ])
      expect((await s.stack.get(path, { cookie: null })).status, path).toBe(401);
    for (const path of ['/collection', '/collection/change', '/collection/add', '/collection/delete'])
      expect((await s.stack.post(E + path, {}, { cookie: null })).status, path).toBe(401);
  });

  it('read, and refuse a change in words while a shadow', async () => {
    const lk = s.stack.mock.calls.length;
    const list = await s.stack.get(`${R}/collections`);
    expect(list.status, list.text).toBe(200);
    expect(list.json.collections).toEqual([]);
    const r = await s.stack.post(`${E}/collection`, { title: 'Mine', query: { type: 'place' } });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('WIKI_SHADOW');
    // Browse's text filter: words in any name.
    const b = await s.stack.get(`${R}/browse?type=character&text=voss`);
    expect(b.json.entities.map((e: any) => e.uid)).toEqual([s.x.tarek]);
    expect(s.stack.mock.calls.length).toBe(lk);
  });
});

describe('collections, the live wiki primary', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('primary');
  });
  afterAll(async () => s.close());

  it('make, add, change and delete, each one owner revision; a change on an old version is a 409', async () => {
    const lk = s.stack.mock.calls.length;
    const made = await s.stack.post(`${E}/collection`, {
      title: 'Places to see',
      description: 'For the journey.',
      list: [{ entity: s.x.arka }],
    });
    expect(made.status, made.text).toBe(200);
    const uid = made.json.collection.uid;
    expect(s.live.revisionOf(s.name, made.json.revision).author).toBe('owner');

    const add = await s.stack.post(`${E}/collection/add`, {
      collection: uid,
      entity: 'Ashar City',
      note: 'Last',
    });
    expect(add.status, add.text).toBe(200);
    const again = await s.stack.post(`${E}/collection/add`, { collection: uid, entity: s.x.city });
    expect(again.json).toEqual({ already: true, message: 'Ashar City is already in “Places to see”.' });

    const c = await s.stack.get(`${R}/collection?uid=${uid}`);
    expect(c.status, c.text).toBe(200);
    expect(c.json.members.map((m: any) => [m.uid, m.note ?? null])).toEqual([
      [s.x.arka, null],
      [s.x.city, 'Last'],
    ]);
    const of = await s.stack.get(`${R}/collections-of?entity=${s.x.city}`);
    expect(of.json.lists).toEqual([expect.objectContaining({ uid, has: true })]);

    const v = c.json.version;
    const changed = await s.stack.post(`${E}/collection/change`, {
      collection: uid,
      version: v,
      list: [{ entity: s.x.city, note: 'Last' }, { entity: s.x.arka }],
    });
    expect(changed.status, changed.text).toBe(200);
    const stale = await s.stack.post(`${E}/collection/change`, { collection: uid, version: v, title: 'Old' });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe('CONFLICT');
    expect(stale.json.error.message).toMatch(/was changed while you had it open/);

    const del = await s.stack.post(`${E}/collection/delete`, {
      collection: uid,
      version: changed.json.collection.version,
    });
    expect(del.status, del.text).toBe(200);
    expect((await s.stack.get(`${R}/collections`)).json.collections).toEqual([]);
    expect((await s.stack.get(`${R}/collection?uid=${uid}`)).status).toBe(404);
    expect(s.stack.mock.calls.length).toBe(lk);
  });

  it('works on the trial under its banner', async () => {
    const t = await s.stack.post('/api/admin/wiki/trial/clone', {});
    expect([200, 202]).toContain(t.status);
    const made = await s.stack.post(`${E}/collection?wiki=trial`, {
      title: 'Trial only',
      query: { type: 'event' },
    });
    expect(made.status, made.text).toBe(200);
    expect((await s.stack.get(`${R}/collections?wiki=trial`)).json.collections).toHaveLength(1);
    expect((await s.stack.get(`${R}/collections`)).json.collections).toEqual([]);
  });
});
