/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call -- route JSON */
/**
 * W4a (ADR 0119): the reading view's endpoints, `GET /api/admin/wiki/read/…`, through the real admin stack: owner
 * session only; the wiki (W4f: one; the trial is gone); `asOf` on each, said back as understood, refused in
 * words when unreadable; every read answers from the service and makes no LegendKeeper request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld, type ReaderWorld } from '../wiki/reader-world.js';
import { startAdminStack, type AdminStack } from './helpers.js';

let dir: string;
let stack: AdminStack;
let live: WikiService;
let name: string;
let x: ReaderWorld;
const R = '/api/admin/wiki/read';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'w4a-read-'));
  stack = await startAdminStack({
    env: { WIKI_ENABLED: 'true' },
  });
  name = stack.runtime.projects.agentDefault().name;
  live = WikiService.open(':memory:');
  x = buildReaderWorld(live, name);
  stack.runtime.wiki.attach(live);
});

afterAll(async () => {
  stack.runtime.wiki.attach(null);
  live.close();
  await stack.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the read endpoints', () => {
  it('are for the owner’s session only', async () => {
    for (const path of [
      '/info',
      '/entity?ref=Tarek%20Voss',
      `/document?uid=${x.biography}`,
      '/search?q=Ashar',
    ]) {
      const r = await stack.get(R + path, { cookie: null });
      expect(r.status, path).toBe(401);
    }
  });

  it('read the live wiki by default, with the present as the date, and say back a date asked for', async () => {
    const lk = stack.mock.calls.length;
    const info = await stack.get(`${R}/info`);
    expect(info.status, info.text).toBe(200);
    expect(info.json).toMatchObject({
      slug: name,
      date: { text: '5A 931', present: true },
    });
    expect(info.json).not.toHaveProperty('trial');
    expect(info.json).not.toHaveProperty('wiki');
    const asked = await stack.get(`${R}/info?asOf=${encodeURIComponent('Isar 5A 910')}`);
    expect(asked.json.date).toMatchObject({ text: 'Isar 5A 910', present: false, presentText: '5A 931' });
    const bad = await stack.get(`${R}/entity?ref=Tarek%20Voss&asOf=yesterday`);
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatchObject({ code: 'WIKI_DATE' });
    expect(bad.json.error.message).toMatch(/^I can’t read “yesterday” as a date\./);
    expect(stack.mock.calls.length).toBe(lk);
  });

  it('give an entity page as of a date, its names following the date', async () => {
    const now = await stack.get(`${R}/entity?ref=${x.mehrana}`);
    expect(now.status, now.text).toBe(200);
    expect(now.json).toMatchObject({
      uid: x.mehrana,
      name: { name: 'Mehrana the Twice-Born' },
    });
    const then = await stack.get(`${R}/entity?ref=${x.mehrana}&asOf=5A%20910`);
    expect(then.json.name.name).toBe('Mehrana al-Khalid');
    const former = await stack.get(`${R}/entity?ref=${encodeURIComponent('Mehrana al-Khalid')}`);
    expect(former.json.arrival.via).toMatchObject({ kind: 'former', formerly: 'Mehrana al-Khalid' });
    const merged = await stack.get(`${R}/entity?ref=${x.wastes}`);
    expect(merged.json).toMatchObject({ uid: x.desert, arrival: { via: { kind: 'merged' } } });
    const missing = await stack.get(`${R}/entity?ref=Nobody`);
    expect(missing.status).toBe(404);
  });

  it('list the choices for an ambiguous name', async () => {
    live.edit(name, { author: 'owner' }, [{ op: 'create_entity', type: 'place', name: 'Twin Rock' }]);
    live.edit(name, { author: 'owner' }, [
      { op: 'create_entity', type: 'polity', name: 'Twin Rock', distinct: true },
    ]);
    const r = await stack.get(`${R}/entity?ref=Twin%20Rock`);
    expect(r.status).toBe(200);
    expect(r.json.ambiguous.choices).toHaveLength(2);
  });

  it('serve a document’s HTML, cached, every block by its uid', async () => {
    const a = await stack.get(`${R}/document?uid=${x.biography}`);
    expect(a.status, a.text).toBe(200);
    expect(a.json).toMatchObject({
      uid: x.biography,
      name: 'Biography',
      entityName: 'Mehrana the Twice-Born',
    });
    expect(a.json.html).toContain(`id="${x.mentionBlock}"`);
    expect(a.json.html).toContain('Djinn<span class="wiki-fact-status">deduction</span>');
    const b = await stack.get(`${R}/document?uid=${x.biography}`);
    expect(b.json.cached).toBe(true);
    expect((await stack.get(`${R}/document?uid=nonsense`)).status).toBe(400);
  });

  it('serve the generated tabs, search, browse, geography, wiki documents and the chronology', async () => {
    const rel = await stack.get(`${R}/relationships?ref=${x.mehrana}&asOf=5A%20905`);
    expect(rel.json.relationships[0].phases[0].phase).toBe('Rivals');
    const tl = await stack.get(`${R}/timeline?ref=${x.mehrana}`);
    expect(tl.json.events.map((e: any) => e.name)).toEqual(['Coronation of Ashar', 'Battle of Red Ford']);
    const qs = await stack.get(`${R}/questions?ref=${x.mehrana}`);
    expect(qs.json.questions).toHaveLength(1);
    const mn = await stack.get(`${R}/mentions?ref=${x.tarek}`);
    expect(mn.json.total).toBe(1);
    // FB-135: Holders and members, and a section's next page by itself.
    const hd = await stack.get(`${R}/holders?ref=${x.ashar}`);
    expect(hd.json.sections.map((s: any) => [s.label, s.total])).toEqual([['Members', 1]]);
    expect(hd.json.sections[0].entries[0]).toMatchObject({ name: 'Mehrana the Twice-Born', current: true });
    const more = await stack.get(`${R}/holders?ref=${x.ashar}&section=members&offset=1`);
    expect(more.json.sections).toEqual([]);
    expect((await stack.get(`${R}/holders?ref=${x.ashar}&section=nothing`)).status).toBe(400);
    const s = await stack.get(`${R}/search?q=${encodeURIComponent('Mehrana al-Khalid')}`);
    expect(s.json.names[0]).toMatchObject({ uid: x.mehrana, formerly: true });
    // DASH-10: with each kind's total, nothing of any.
    expect((await stack.get(`${R}/search?q=`)).json).toEqual({
      names: [],
      passages: [],
      facts: [],
      totals: { names: 0, passages: 0, facts: 0, features: 0 },
    });
    const br = await stack.get(`${R}/browse?type=character&hideStubs=1`);
    expect(br.json.entities.map((e: any) => e.name)).toEqual(['Mehrana the Twice-Born']);
    const geo = await stack.get(`${R}/geography`);
    expect(geo.json.places.map((p: any) => p.name)).toEqual(['Arka']);
    const docs = await stack.get(`${R}/documents`);
    expect(docs.json.documents).toEqual([
      expect.objectContaining({ uid: x.guide, kind: 'guide', name: 'Reading Guide' }),
    ]);
    const ch = await stack.get(`${R}/chronology?limit=1`);
    expect(ch.json).toMatchObject({ view: 'chronology', total: 2, offset: 0 });
    expect(ch.json.events.map((e: any) => e.name)).toEqual(['Coronation of Ashar']);
  });
});
