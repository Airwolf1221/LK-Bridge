/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- route JSON */
/**
 * W4c.2 (ADR 0123): the owner's fact, name, link, entity and document endpoints, `…/api/admin/wiki/edit/…`, through the
 * real admin stack: owner session only; refused in words while the live wiki is a shadow (the trial always takes them);
 * each save one owner revision; a fact someone else changed meanwhile a 409 saying what it is now and who changed it.
 * No route makes a LegendKeeper request.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import { startAdminStack } from './helpers.js';

const E = '/api/admin/wiki/edit';

async function stackIn(mode: 'shadow' | 'primary') {
  const dir = mkdtempSync(join(tmpdir(), `w4c2-facts-${mode}-`));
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

const factOf = (svc: WikiService, entity: string, property: string): string =>
  svc.db
    .prepare<[string, string], { uid: string }>(
      `SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id LIMIT 1`,
    )
    .get(entity, property)!.uid;

describe('the fact endpoints, the live wiki a shadow', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('shadow');
  });
  afterAll(async () => s.close());

  it('are for the owner’s session only', async () => {
    for (const [method, path] of [
      ['get', `/fact?uid=${factOf(s.live, s.x.life2, 'culture')}`],
      ['get', `/fields?entity=${s.x.mehrana}`],
      ['get', '/type-fields?type=character'],
      ['get', '/vocabulary?property=culture'],
      ['get', '/close-names?name=Mehrana&type=character'],
      ['post', '/date'],
      ['post', '/facts'],
      ['post', '/rename'],
      ['post', '/link'],
      ['post', '/entity'],
      ['post', '/document'],
    ] as const) {
      const r =
        method === 'get'
          ? await s.stack.get(E + path, { cookie: null })
          : await s.stack.post(E + path, {}, { cookie: null });
      expect(r.status, path).toBe(401);
    }
  });

  it('read a fact’s form, a date in words, and a refusal in words; a save is refused while a shadow', async () => {
    const lk = s.stack.mock.calls.length;
    const uid = factOf(s.live, s.x.life2, 'culture');
    const form = await s.stack.get(`${E}/fact?uid=${uid}`);
    expect(form.status, form.text).toBe(200);
    expect(form.json).toMatchObject({
      fact: uid,
      field: { key: 'culture', vocabulary: true },
      status: 'established',
    });

    const d = await s.stack.post(`${E}/date`, {
      input: { kind: 'approximate', text: '5A 910', amount: 2, unit: 'years' },
    });
    expect(d.status, d.text).toBe(200);
    expect(d.json.words).toBe('c. 5A 910 (± 2 years)');
    const bad = await s.stack.post(`${E}/date`, { input: { kind: 'point', text: 'the day after tomorrow' } });
    expect(bad.status).toBe(400);
    expect(bad.json.error.message).toMatch(/I can’t read “the day after tomorrow” as a date/);

    const r = await s.stack.post(`${E}/facts`, { changes: [{ fact: uid, value: { text: 'Qoreshi' } }] });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('WIKI_SHADOW');
    const n = await s.stack.post(`${E}/entity`, { type: 'character', name: 'Someone New' });
    expect(n.status).toBe(409);
    expect(s.stack.mock.calls.length).toBe(lk);
  });
});

describe('the fact endpoints, the live wiki primary', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('primary');
  });
  afterAll(async () => s.close());

  it('save a fact as one owner revision, the reader showing it', async () => {
    const lk = s.stack.mock.calls.length;
    const uid = factOf(s.live, s.x.life2, 'culture');
    const form = await s.stack.get(`${E}/fact?uid=${uid}`);
    const r = await s.stack.post(`${E}/facts`, {
      changes: [{ fact: uid, version: form.json.version, value: { text: 'Qoreshi' } }],
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.message).toMatch(/^Saved as r_/);
    expect(s.live.revisionOf(s.name, r.json.revision).author).toBe('owner');
    const page = await s.stack.get(`/api/admin/wiki/read/entity?ref=${s.x.life2}`);
    expect(JSON.stringify(page.json.identity)).toContain('Qoreshi');
    expect(s.stack.mock.calls.length).toBe(lk);
  });

  it('answer a fact changed meanwhile with a 409: what it says now, and who changed it', async () => {
    const uid = factOf(s.live, s.x.life2, 'culture');
    const form = await s.stack.get(`${E}/fact?uid=${uid}`);
    const rev = s.live.openRevision(s.name, { author: 'mcp:test/agent', summary: 'an agent' });
    s.live.addOperations(rev, [{ op: 'set_fact', fact: uid, value: { text: 'Lanthi' } }]);
    s.live.apply(rev);
    const r = await s.stack.post(`${E}/facts`, {
      changes: [{ fact: uid, version: form.json.version, value: { text: 'Mine' } }],
    });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('FACT_CONFLICT');
    expect(r.json.error.conflicts[0]).toMatchObject({
      fact: uid,
      by: 'mcp:test/agent',
      now: expect.stringMatching(/Lanthi/),
    });
    // "Save mine anyway": the same change without its version.
    const again = await s.stack.post(`${E}/facts`, { changes: [{ fact: uid, value: { text: 'Mine' } }] });
    expect(again.status, again.text).toBe(200);
  });

  it('make an entity (close names asked first), a document on it, a new name and a link', async () => {
    const ask = await s.stack.post(`${E}/entity`, { type: 'character', name: 'Mehrana' });
    expect(ask.status, ask.text).toBe(200);
    expect(ask.json.ask.length).toBeGreaterThan(0);
    const made = await s.stack.post(`${E}/entity`, {
      type: 'character',
      name: 'Mehrana',
      distinct: true,
      facts: [{ property: 'culture', value: { text: 'Qoreshi' } }],
    });
    expect(made.status, made.text).toBe(200);
    const e = made.json.entity.uid as string;
    expect(made.json.entity.href).toMatch(/^\/ui\/w\//);

    const doc = await s.stack.post(`${E}/document`, { entity: e, name: 'Notes', scope: ['Her early years'] });
    expect(doc.status, doc.text).toBe(200);
    const opened = await s.stack.get(`${E}/document?uid=${doc.json.document}`);
    expect(opened.json).toMatchObject({ writable: true, document: { uid: doc.json.document } });
    const dup = await s.stack.post(`${E}/document`, { entity: e, name: 'notes' });
    expect(dup.status).toBe(400);
    expect(dup.json.error.message).toMatch(/already has a document called/);

    const rn = await s.stack.post(`${E}/rename`, {
      entity: e,
      name: 'Mehrana the Younger',
      from: { kind: 'point', text: '5A 920' },
    });
    expect(rn.status, rn.text).toBe(200);

    const link = await s.stack.post(`${E}/link`, { entity: e, rel: 'related', to: s.x.mehrana });
    expect(link.status, link.text).toBe(200);
    const page = await s.stack.get(`/api/admin/wiki/read/entity?ref=${e}`);
    const l = page.json.sidebar.links.find((x: any) => x.direction === 'outgoing');
    expect(l.link).toMatchObject({ rel: 'related', to: s.x.mehrana });
    const rm = await s.stack.post(`${E}/link`, { entity: e, ...l.link, remove: true });
    expect(rm.status, rm.text).toBe(200);
  });

  it('give a type’s fields (identity first), an entity’s fields and levels, and a vocabulary', async () => {
    const t = await s.stack.get(`${E}/type-fields?type=character`);
    expect(t.status, t.text).toBe(200);
    expect(t.json.fields[0].identity).toBe(true);
    const f = await s.stack.get(`${E}/fields?entity=${s.x.tarek}`);
    expect(f.json.levels.map((l: any) => l.kind)).toContain('life');
    const v = await s.stack.get(`${E}/vocabulary?property=culture&q=`);
    expect(v.status, v.text).toBe(200);
    expect(Array.isArray(v.json.values)).toBe(true);
  });
});
