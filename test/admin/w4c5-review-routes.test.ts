/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- route JSON */
/**
 * W4c.5 (ADR 0126): Review's routes, behind the owner session, on a trial cloned from the imported fixture world: the
 * list (newest first, filtered, with counts, authors and the fingerprint), one revision's changes, Mark reviewed, Mark
 * all reviewed (refused when the set changed), the revert preview (nothing changed by it), and Revert of several
 * together. In shadow Review's wiki is the trial by default; the live wiki refuses reverts. No LegendKeeper request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture } from '../wiki/import/fixture.js';
import { startAdminStack, type AdminStack } from './helpers.js';

let dir: string;
let stack: AdminStack;
let live: WikiService;
let name: string;
let trial: WikiService;
let slug: string;
const AGENT = { author: 'mcp:Claude desktop/writer', tool: 'wiki_edit' };
const revs: Record<string, string> = {};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'w4c5-review-'));
  stack = await startAdminStack({
    env: { WIKI_ENABLED: 'true', WIKI_TRIAL_DB_PATH: join(dir, 'trial', 'wiki-trial.db') },
  });
  name = stack.runtime.projects.agentDefault().name;
  const f = buildFixture();
  live = WikiService.open(':memory:');
  await runImport(live, new BridgeReader(f.db), f.world, { wiki: name });
  stack.runtime.wiki.attach(live);
  await stack.post('/api/admin/wiki/trial/clone');
  trial = stack.runtime.wiki.trial!.wiki()!;
  slug = `${name}-trial`;
  const place = (n: string, who: { author: string; tool?: string; summary?: string } = AGENT) =>
    trial.edit(slug, { summary: `Make ${n}`, ...who }, [
      { op: 'create_entity', type: 'place', name: n, distinct: true },
    ]).revision;
  revs.one = place('Harbour One');
  revs.two = place('Harbour Two');
  revs.three = place('Harbour Three', { author: 'mcp:ChatGPT/enrichment', tool: 'wiki_create' });
  revs.mine = place('Harbour Mine', { author: 'owner' });
});

afterAll(async () => {
  stack.runtime.wiki.attach(null);
  live.close();
  await stack.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Review’s routes', () => {
  it('list the unreviewed revisions newest first, in the trial by default in shadow, with who and tool', async () => {
    const lk = stack.mock.calls.length;
    const r = await stack.get('/api/admin/wiki/review');
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ wiki: 'trial', slug, writable: true, mode: 'shadow' });
    expect(r.json.items.map((i: any) => i.revision)).toEqual([revs.three, revs.two, revs.one]);
    expect(r.json.items[0]).toMatchObject({
      who: { connection: 'ChatGPT', profile: 'enrichment', label: 'ChatGPT (enrichment)' },
      tool: 'wiki_create',
      summary: 'Make Harbour Three',
      reviewed: null,
    });
    expect(r.json.items[0].entities.map((e: any) => e.name)).toEqual(['Harbour Three']);
    expect(r.json.counts.unreviewed).toBe(3);
    expect(r.json.markAll.count).toBe(3);
    expect(typeof r.json.openQuestions).toBe('number');
    // The owner's own revision is reviewed when made.
    const reviewed = await stack.get('/api/admin/wiki/review?state=reviewed&limit=5');
    expect(reviewed.json.items[0]).toMatchObject({ revision: revs.mine, reviewed: { via: 'own' } });
    // By author; the facets name each.
    const by = await stack.get(
      `/api/admin/wiki/review?author=${encodeURIComponent('mcp:ChatGPT/enrichment')}`,
    );
    expect(by.json.items.map((i: any) => i.revision)).toEqual([revs.three]);
    expect(r.json.facets.authors.map((a: any) => a.label)).toEqual(
      expect.arrayContaining(['Claude desktop (writer)', 'ChatGPT (enrichment)']),
    );
    // By entity.
    const ent = trial.entity(slug, 'Harbour Two').uid;
    const touching = await stack.get(`/api/admin/wiki/review?entity=${ent}`);
    expect(touching.json.items.map((i: any) => i.revision)).toEqual([revs.two]);
    expect(touching.json.entity).toMatchObject({ uid: ent, name: 'Harbour Two' });
    expect(stack.mock.calls.length).toBe(lk);
  });

  it('give one revision’s changes in words', async () => {
    const r = await stack.get(`/api/admin/wiki/review/${revs.one}`);
    expect(r.status, r.text).toBe(200);
    expect(r.json.revision).toBe(revs.one);
    expect(JSON.stringify(r.json)).toMatch(/Harbour One/);
    expect(r.json.findings).toEqual([]);
  });

  it('mark one reviewed; Mark all reviewed is refused when the set changed, then marks the set confirmed', async () => {
    const m = await stack.post('/api/admin/wiki/review/mark', { revisions: [revs.one] });
    expect(m.status, m.text).toBe(200);
    expect(m.json.marked).toBe(1);
    const list = await stack.get('/api/admin/wiki/review');
    expect(list.json.items.map((i: any) => i.revision)).toEqual([revs.three, revs.two]);
    const { count, fingerprint } = list.json.markAll;
    // A revision arrives meanwhile: the confirmed set is no longer the set.
    revs.four = trial.edit(slug, AGENT, [
      { op: 'create_entity', type: 'place', name: 'Harbour Four', distinct: true },
    ]).revision;
    const stale = await stack.post('/api/admin/wiki/review/mark-all', {
      filter: {},
      count,
      fingerprint,
      confirm: true,
    });
    expect(stale.status).toBe(409);
    const fresh = (await stack.get('/api/admin/wiki/review')).json.markAll;
    expect(
      (
        await stack.post('/api/admin/wiki/review/mark-all', {
          filter: {},
          count: fresh.count,
          fingerprint: fresh.fingerprint,
        })
      ).status,
    ).toBe(400);
    const ok = await stack.post('/api/admin/wiki/review/mark-all', {
      filter: {},
      count: fresh.count,
      fingerprint: fresh.fingerprint,
      confirm: true,
    });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.json.marked).toBe(3);
    expect((await stack.get('/api/admin/wiki/review')).json.items).toEqual([]);
  });

  it('preview a revert without changing anything, then revert several together; reverted ones show so', async () => {
    const before = trial.db.prepare('SELECT COUNT(*) AS n FROM revisions').get();
    const p = await stack.get(`/api/admin/wiki/revert-preview?revisions=${revs.two},${revs.three}`);
    expect(p.status, p.text).toBe(200);
    expect(p.json).toMatchObject({ ok: true, revisions: [revs.two, revs.three], overlaps: [] });
    expect(p.json.goesBack.join('\n')).toMatch(/Harbour Two/);
    expect(trial.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual(before);
    expect(trial.entity(slug, 'Harbour Two').uid).toMatch(/^e_/);

    const r = await stack.post('/api/admin/wiki/revisions/revert-together', {
      revisions: [revs.three, revs.two],
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.message).toMatch(/together/);
    const all = await stack.get('/api/admin/wiki/review?state=all&limit=10');
    const two = all.json.items.find((i: any) => i.revision === revs.two);
    expect(two.revertedBy).toEqual([r.json.revision]);
    expect(all.json.items.find((i: any) => i.revision === r.json.revision)).toMatchObject({
      reviewed: { via: 'own' },
      revertsTogether: expect.arrayContaining([revs.two, revs.three]),
    });
  });

  it('on the live wiki in shadow, list but refuse a revert of several together', async () => {
    const r = await stack.get('/api/admin/wiki/review?wiki=live');
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ wiki: 'live', writable: false });
    const refused = await stack.post('/api/admin/wiki/revisions/revert-together?wiki=live', {
      revisions: ['r_0000000000000000', 'r_0000000000000001'],
    });
    expect(refused.status).toBe(409);
    expect(refused.json.error.code).toBe('WIKI_SHADOW');
  });
});
