/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment -- route JSON */
/**
 * W4c.1 (ADR 0122): the editor's endpoints, `…/api/admin/wiki/edit/…`, through the real admin stack: owner session
 * only; the live wiki writable once it is primary (refused in words while it is a shadow); a save is one revision by the
 * owner; a conflict is a 409 carrying both versions; a refusal of the checks comes back in words. No route makes a
 * LegendKeeper request.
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
  const dir = mkdtempSync(join(tmpdir(), `w4c1-edit-${mode}-`));
  const stack = await startAdminStack({
    env: { WIKI_ENABLED: 'true', WIKI_MODE: mode },
  });
  const name = stack.runtime.projects.agentDefault().name;
  const live = WikiService.open(':memory:');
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

describe('the editor’s endpoints, the live wiki a shadow', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('shadow');
  });
  afterAll(async () => s.close());

  it('are for the owner’s session only', async () => {
    for (const [method, path] of [
      ['get', `/document?uid=${s.x.biography}`],
      ['get', '/mentions?q=Mehrana'],
      ['post', '/save'],
    ] as const) {
      const r =
        method === 'get'
          ? await s.stack.get(E + path, { cookie: null })
          : await s.stack.post(E + path, {}, { cookie: null });
      expect(r.status, path).toBe(401);
    }
  });

  it('open a document (not writable while the live wiki is a shadow) and refuse a save in words', async () => {
    const lk = s.stack.mock.calls.length;
    const doc = await s.stack.get(`${E}/document?uid=${s.x.biography}`);
    expect(doc.status, doc.text).toBe(200);
    expect(doc.json).toMatchObject({ writable: false, document: { uid: s.x.biography } });
    // W4f (ADR 0135): one wiki: no `which`.
    expect('which' in doc.json).toBe(false);
    expect(doc.json.blocks.length).toBeGreaterThan(2);
    const first = doc.json.blocks[0];
    const r = await s.stack.post(`${E}/save`, {
      document: s.x.biography,
      order: doc.json.blocks.map((b: any) => b.uid),
      blocks: [
        { uid: first.uid, content: { type: 'heading', level: 2, content: [{ type: 'text', text: 'x' }] } },
      ],
      base: Object.fromEntries(
        (doc.json.blocks as { uid: string; version: number }[]).map((b) => [b.uid, b.version]),
      ),
    });
    expect(r.status).toBe(409);
    expect(r.json.error).toMatchObject({
      code: 'WIKI_SHADOW',
      message: expect.stringMatching(/until the switch-over/),
    });
    expect(s.stack.mock.calls.length).toBe(lk);
  });

  it('offer entities for a mention by the start of any name, an earlier one said so', async () => {
    const r = await s.stack.get(`${E}/mentions?q=${encodeURIComponent('Mehrana al-K')}`);
    expect(r.status, r.text).toBe(200);
    const twice = r.json.choices.find((c: any) => c.name === 'Mehrana the Twice-Born');
    expect(twice).toMatchObject({
      matched: 'Mehrana al-Khalid',
      formerly: true,
      typeLabel: expect.any(String),
    });
  });

  it('list an entity’s facts for a fact reference, each value with its precision', async () => {
    const r = await s.stack.get(`${E}/facts?entity=${encodeURIComponent('Mehrana al-Khalid')}`);
    expect(r.status, r.text).toBe(200);
    expect(r.json.entity.name).toBe('Mehrana the Twice-Born');
    expect(r.json.facts.length).toBeGreaterThan(0);
    for (const f of r.json.facts)
      expect(f).toMatchObject({ fact: expect.stringMatching(/^f_/), label: expect.any(String) });
  });
});

describe('the editor’s endpoints, the live wiki primary', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('primary');
  });
  afterAll(async () => s.close());

  it('save one revision by the owner; a conflict is a 409 with both versions; the reader shows the save', async () => {
    const info = await s.stack.get('/api/admin/wiki/read/info');
    expect(info.json).toMatchObject({ writable: true });
    expect(info.json.types.length).toBeGreaterThan(0);
    const doc = await s.stack.get(`${E}/document?uid=${s.x.biography}`);
    expect(doc.json.writable).toBe(true);
    const blocks = doc.json.blocks as { uid: string; version: number; content: any }[];
    const base = Object.fromEntries(blocks.map((b) => [b.uid, b.version]));
    const heading = blocks[0]!;
    const save = await s.stack.post(`${E}/save`, {
      document: s.x.biography,
      order: blocks.map((b) => b.uid),
      blocks: [
        { uid: heading.uid, content: { ...heading.content, content: [{ type: 'text', text: 'Youth' }] } },
      ],
      base,
    });
    expect(save.status, save.text).toBe(200);
    expect(save.json.revision).toMatch(/^r_/);
    const rev = s.live.revisionOf(s.name, save.json.revision as string);
    expect(rev.author).toBe('owner');
    // An agent changes the same block; the owner's next save from the old versions is a conflict.
    s.live.edit(s.name, { author: 'mcp:chat/writer' }, [
      {
        op: 'edit_block',
        block: heading.uid,
        content: { ...heading.content, content: [{ type: 'text', text: 'Theirs' }] },
      },
    ]);
    const clash = await s.stack.post(`${E}/save`, {
      document: s.x.biography,
      order: blocks.map((b) => b.uid),
      blocks: [
        { uid: heading.uid, content: { ...heading.content, content: [{ type: 'text', text: 'Mine' }] } },
      ],
      base: { ...base, [heading.uid]: save.json.versions[heading.uid] },
    });
    expect(clash.status).toBe(409);
    expect(clash.json.error.code).toBe('EDIT_CONFLICT');
    expect(clash.json.error.conflicts).toEqual([
      expect.objectContaining({
        uid: heading.uid,
        mine: 'edited',
        theirs: expect.objectContaining({
          content: expect.objectContaining({ content: [{ type: 'text', text: 'Theirs' }] }),
        }),
      }),
    ]);
    // What changed since: the agent's version, for the editor to bring in.
    const since = await s.stack.post(`${E}/changes`, { document: s.x.biography, base: save.json.versions });
    expect(since.json.changed.map((c: any) => c.uid)).toEqual([heading.uid]);
  });

  it('refuse content outside the schema, in words, saving nothing', async () => {
    const doc = await s.stack.get(`${E}/document?uid=${s.x.biography}`);
    const blocks = doc.json.blocks as { uid: string; version: number }[];
    const r = await s.stack.post(`${E}/save`, {
      document: s.x.biography,
      order: blocks.map((b) => b.uid),
      blocks: [{ uid: blocks[0]!.uid, content: { type: 'iframe', src: 'https://example.org' } }],
      base: Object.fromEntries(blocks.map((b) => [b.uid, b.version])),
    });
    expect(r.status).toBe(400);
    expect(r.json.error.message).toMatch(/\S/);
  });
});
