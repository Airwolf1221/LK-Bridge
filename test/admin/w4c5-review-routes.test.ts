/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- route JSON */
/**
 * W4c.5 (ADR 0126): Review's routes, behind the owner session, on the imported fixture world in primary: the
 * list (newest first, filtered, with counts, authors and the fingerprint), one revision's changes, Mark reviewed, Mark
 * all reviewed (refused when the set changed), the revert preview (nothing changed by it), and Revert of several
 * together. A shadow wiki refuses reverts. (W4f, ADR 0135: these ran on the trial wiki until it was deleted.) No
 * LegendKeeper request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { onWikiChange, type WikiChange } from '../../src/wiki/events.js';
import { markReviewed, reviewList } from '../../src/wiki/review.js';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki, worldFor } from '../wiki/frozen/worlds.js';
import {
  keepCalendar,
  reviewInverseLabels,
  reviewNamingCulture,
  reviewEventTitles,
  reviewSeededChecklists,
} from '../wiki/helpers.js';
import { inMode, startAdminStack, type AdminStack } from './helpers.js';
import { seedReviewed } from '../wiki/r1-timeline-world.js';

let dir: string;
let stack: AdminStack;
let live: WikiService;
let name: string;
let w: WikiService;
let slug: string;
const AGENT = { author: 'mcp:Claude desktop/writer', tool: 'wiki_edit' };
const revs: Record<string, string> = {};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'w4c5-review-'));
  stack = await startAdminStack({
    env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' },
  });
  name = stack.runtime.projects.agentDefault().name;
  // CAL-1 (ADR 0163): this list is about Review, not the calendar: the world keeps the calendar it was written for.
  live = keepCalendar(frozenWiki(worldFor('fixture', name)));
  stack.runtime.wiki.attach(live);
  // E1 (ADR 0146): the first start's seeded checklists wait on Review for the owner; this list begins with nothing there.
  expect(reviewSeededChecklists(live)).toBe(1);
  expect(reviewNamingCulture(live)).toBe(1);
  // FB-135: the reverse labels' start-up pass is the bridge's, on Review likewise.
  expect(reviewInverseLabels(live)).toBe(1);
  // FB-144: so are the event titles undated, after the start.
  expect(await reviewEventTitles(live)).toBe(1);
  w = live;
  slug = name;
  // R1.2 (ADR 0151): the start seeds the event categories as a revision of the bridge's, on Review; marked reviewed
  // here, so the list holds only what these tests make.
  seedReviewed(w, slug);
  // F1.1 (ADR 0153) adds the event type's after field in one reviewable revision on this older wiki.
  const after = reviewList(w, slug, { author: 'bridge (f1-event-after)' });
  expect(
    markReviewed(
      w,
      slug,
      after.items.map((item) => item.revision),
    ),
  ).toBe(1);
  const place = (n: string, who: { author: string; tool?: string; summary?: string } = AGENT) =>
    w.edit(slug, { summary: `Make ${n}`, ...who }, [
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
  it('list the unreviewed revisions newest first, with who and tool', async () => {
    const lk = stack.mock.calls.length;
    const r = await stack.get('/api/admin/wiki/review');
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ slug, writable: true, mode: 'primary' });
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
    const ent = w.entity(slug, 'Harbour Two').uid;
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
    const events: WikiChange[] = [];
    const stop = onWikiChange((c) => {
      if (c.change === 'review') events.push(c);
    });
    const m = await stack.post('/api/admin/wiki/review/mark', { revisions: [revs.one] });
    expect(m.status, m.text).toBe(200);
    expect(m.json.marked).toBe(1);
    const list = await stack.get('/api/admin/wiki/review');
    expect(list.json.items.map((i: any) => i.revision)).toEqual([revs.three, revs.two]);
    const { count, fingerprint } = list.json.markAll;
    // A revision arrives meanwhile: the confirmed set is no longer the set.
    revs.four = w.edit(slug, AGENT, [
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
    stop();
    expect(events.map((c) => c.scope?.reviews)).toEqual([[revs.one], [revs.four, revs.three, revs.two]]);
    expect((await stack.get('/api/admin/wiki/review')).json.items).toEqual([]);
  });

  it('preview a revert without changing anything, then revert several together; reverted ones show so', async () => {
    const before = w.db.prepare('SELECT COUNT(*) AS n FROM revisions').get();
    const p = await stack.get(`/api/admin/wiki/revert-preview?revisions=${revs.two},${revs.three}`);
    expect(p.status, p.text).toBe(200);
    expect(p.json).toMatchObject({ ok: true, revisions: [revs.two, revs.three], overlaps: [] });
    expect(p.json.goesBack.join('\n')).toMatch(/Harbour Two/);
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual(before);
    expect(w.entity(slug, 'Harbour Two').uid).toMatch(/^e_/);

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

  it('on a shadow wiki, list but refuse a revert of several together', async () => {
    await inMode(stack, 'shadow', async () => {
      const r = await stack.get('/api/admin/wiki/review');
      expect(r.status, r.text).toBe(200);
      expect(r.json).toMatchObject({ writable: false, mode: 'shadow' });
      const refused = await stack.post('/api/admin/wiki/revisions/revert-together', {
        revisions: ['r_0000000000000000', 'r_0000000000000001'],
      });
      expect(refused.status).toBe(409);
      expect(refused.json.error.code).toBe('WIKI_SHADOW');
    });
  });
});

it('the owner opens, renames, decides, retires, closes with a hand-off and reopens through the shared service', async () => {
  const path = '/api/admin/wiki/workstreams';
  const opened = await stack.post(path, { title: 'First' });
  expect(opened.status, opened.text).toBe(200);
  const uid = opened.json.workstream as string;
  const page = path + '/' + uid;
  const change = async (body: object) => {
    const r = await stack.post(page, body);
    expect(r.status, r.text).toBe(200);
    return (await stack.get(page)).json;
  };
  expect((await stack.get(path)).json.workstreams).toContainEqual(
    expect.objectContaining({ workstream: uid, openedBy: 'owner', name: 'First' }),
  );
  expect((await stack.post(page, { action: 'rename', title: 'X', author: 'agent' })).status).toBe(400);
  expect(await change({ action: 'rename', title: 'Second' })).toMatchObject({
    title: 'Second',
    history: [{ author: 'owner', kind: 'rename' }],
  });
  const d = await change({ action: 'decide', decision: 'Keep the bay.' });
  expect(d.decisionRecords).toMatchObject([{ author: 'owner', text: 'Keep the bay.' }]);
  // TOOL-11: decisions once, in decisionRecords (the list of bare texts is gone).
  expect(await change({ action: 'retire', decisionId: d.decisionRecords[0].id })).toMatchObject({
    decisionRecords: [],
    retiredDecisions: [{ retired: { author: 'owner' } }],
  });
  expect((await stack.post(page, { action: 'close', summary: '  ' })).status).toBe(400);
  expect(await change({ action: 'close', summary: 'Check the maps.' })).toMatchObject({
    state: 'closed',
    summary: 'Check the maps.',
  });
  expect((await stack.get(path + '?state=closed')).json.workstreams).toContainEqual(
    expect.objectContaining({ workstream: uid }),
  );
  expect(await change({ action: 'reopen' })).toMatchObject({
    state: 'active',
    summary: null,
    history: [{ kind: 'rename' }, { kind: 'close', author: 'owner' }, { kind: 'reopen', author: 'owner' }],
  });
  expect((await stack.get(path + '/w_missing')).status).toBe(404);
});

it('DASH-8b refuses a rename made from a title changed since, saying the title now', async () => {
  const path = '/api/admin/wiki/workstreams';
  const uid = (await stack.post(path, { title: 'Old' })).json.workstream as string;
  const page = path + '/' + uid;
  const seen = (await stack.get(page)).json.titleVersion as string;
  expect(seen).toMatch(/^[0-9a-f]{16}$/);
  live.changeWorkstream(name, uid, { action: 'rename', title: 'Newer' }, 'agent');
  const stale = await stack.post(page, { action: 'rename', title: 'Mine', version: seen });
  expect(stale.status, stale.text).toBe(409);
  const now = (await stack.get(page)).json;
  expect(stale.json.error).toMatchObject({
    code: 'CONFLICT',
    details: { title: 'Newer', version: now.titleVersion },
  });
  expect(now.title).toBe('Newer');
  const over = await stack.post(page, { action: 'rename', title: 'Mine', version: now.titleVersion });
  expect(over.status, over.text).toBe(200);
  expect((await stack.get(page)).json.title).toBe('Mine');
});
