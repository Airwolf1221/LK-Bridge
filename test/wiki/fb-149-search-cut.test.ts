/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- tool JSON */
/**
 * FB-149 (part 1 of 2): a text search cut at its limit says so. An agent searched an old name with limit 50, got exactly
 * 50 facts, and told the owner twice that nothing was left. Each list (passages, facts, scopes, map features) fetches one
 * past the page: `more` names the cut ones and the next `offset`, which now pages text searches too. Fixtures only;
 * the names are invented.
 */
import { rmSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';
import { mapWorld } from './maps/map-world.js';
import { call, IMPORT, OWNER, toolsOf } from './w5a-tools.js';

const para = (text: string) => ({ type: 'paragraph' as const, content: [{ type: 'text' as const, text }] });

/** `prose` entities named “Kyubi …”, each with a passage and a scope saying Kyubi; `stubs` more with neither. */
function world(prose: number, stubs = 0): { w: WikiService; tools: ReturnType<typeof toolsOf> } {
  const w = freshWiki();
  const ops: Record<string, unknown>[] = [];
  for (let i = 0; i < prose; i++)
    ops.push(
      { op: 'create_entity', ref: `$k${i}`, type: 'place', name: `Kyubi Shrine ${i + 1}` },
      { op: 'create_document', ref: `$d${i}`, entity: `$k${i}`, name: 'History' },
      { op: 'insert_block', document: `$d${i}`, content: para(`The Kyubi kept shrine ${i + 1}.`) },
    );
  for (let i = 0; i < stubs; i++)
    ops.push({ op: 'create_entity', type: 'place', name: `Kyubi Hollow ${i + 1}` });
  w.edit(WIKI, IMPORT, ops);
  w.db.prepare(`UPDATE documents SET scope = '["Kyubi lore"]' WHERE name = 'History'`).run();
  return { w, tools: toolsOf(w) };
}

const search = async (tools: ReturnType<typeof toolsOf>, args: Record<string, unknown>) =>
  (await call(tools, 'wiki_search', { text: 'Kyubi', ...args })).body;

describe('FB-149: wiki_search says when a list was cut at its limit, and pages', () => {
  it('FB-149 a text search cut at its limit says so', async () => {
    const { w, tools } = world(4);
    const cut = await search(tools, { limit: 3 });
    expect(cut.passages).toHaveLength(3);
    expect(cut.facts).toHaveLength(3);
    expect(cut.scopes).toHaveLength(3);
    expect(cut.more).toEqual({ passages: true, facts: true, scopes: true, offset: 3 });
    // Exactly the limit: complete, and nothing extra is said.
    const whole = await search(tools, { limit: 4 });
    expect(whole.passages).toHaveLength(4);
    expect(whole.facts).toHaveLength(4);
    expect(whole.scopes).toHaveLength(4);
    expect(whole.more).toBeUndefined();
    // The service says the same, by its own names.
    expect(w.search(WIKI, 'Kyubi', { limit: 3 }).more).toEqual({ blocks: true, facts: true, scopes: true });
    expect(w.search(WIKI, 'Kyubi', { limit: 4 }).more).toBeUndefined();
    w.close();
  });

  it('offset on a text search returns the next rows, in the same order, without overlap', async () => {
    const { w, tools } = world(5);
    const all = await search(tools, { limit: 5 });
    const first = await search(tools, { limit: 2 });
    const second = await search(tools, { limit: 2, offset: first.more.offset });
    const third = await search(tools, { limit: 2, offset: second.more.offset });
    expect([first.more.offset, second.more.offset]).toEqual([2, 4]);
    expect(third.more).toBeUndefined();
    for (const list of ['passages', 'facts', 'scopes'] as const) {
      const key = list === 'passages' ? 'block' : list === 'facts' ? 'fact' : 'document';
      const paged = [...first[list], ...second[list], ...third[list]].map(
        (x: Record<string, string>) => x[key],
      );
      expect(paged).toEqual(all[list].map((x: Record<string, string>) => x[key]));
      expect(new Set(paged).size).toBe(5);
    }
    // A type list pages by after or continuation, never offset.
    const typed = await call(tools, 'wiki_search', { type: 'place', offset: 2 });
    expect(typed.isError).toBe(true);
    expect(typed.text).toMatch(/after or continuation/);
    w.close();
  });

  it('stubs: false still reports a cut list, and its offset counts the facts kept', async () => {
    // Stub names rank among the prose names; with stubs left out, four facts are kept.
    const { w, tools } = world(4, 6);
    const withStubs = await search(tools, { limit: 3 });
    expect(withStubs.more.facts).toBe(true);
    const first = await search(tools, { limit: 3, stubs: false });
    expect(first.facts).toHaveLength(3);
    expect(first.facts.some((f: { stub?: true }) => f.stub)).toBe(false);
    expect(first.more).toMatchObject({ facts: true, offset: 3 });
    const next = await search(tools, { limit: 3, stubs: false, offset: 3 });
    expect(next.facts).toHaveLength(1);
    expect(next.more).toBeUndefined();
    const names = [...first.facts, ...next.facts].map((f: { entityName: string }) => f.entityName).sort();
    expect(names).toEqual(['Kyubi Shrine 1', 'Kyubi Shrine 2', 'Kyubi Shrine 3', 'Kyubi Shrine 4']);
    // Exactly the limit of kept facts, many stubs besides: complete.
    expect((await search(tools, { limit: 4, stubs: false })).more?.facts).toBeUndefined();
    w.close();
  });

  it('map features are passed through, and say when they were cut', async () => {
    const { svc, dir } = mapWorld();
    try {
      const map = svc.db
        .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE display_name='Ranalore - Map'")
        .get()!.uid;
      svc.edit(
        WIKI,
        OWNER,
        [1, 2, 3].map((i) => ({
          op: 'add_feature',
          map,
          type: 'label',
          name: `Kyubi Rock ${i}`,
          geometry: { point: [10 * i, 20] },
        })),
      );
      const tools = toolsOf(svc);
      const cut = await search(tools, { limit: 2 });
      expect(cut.mapFeatures).toHaveLength(2);
      expect(cut.more).toMatchObject({ mapFeatures: true, offset: 2 });
      const rest = await search(tools, { limit: 2, offset: 2 });
      expect(rest.mapFeatures).toHaveLength(1);
      expect(rest.more).toBeUndefined();
      expect((await search(tools, { limit: 3 })).more).toBeUndefined();
    } finally {
      svc.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hidden map features are left out, and never set more.mapFeatures', async () => {
    const { svc, dir } = mapWorld();
    try {
      const map = svc.db
        .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE display_name='Ranalore - Map'")
        .get()!.uid;
      const r = svc.edit(WIKI, OWNER, [
        {
          op: 'add_feature',
          ref: '$shown',
          map,
          type: 'label',
          name: 'Kyubi Rock',
          geometry: { point: [10, 20] },
        },
        {
          op: 'add_feature',
          ref: '$hidden',
          map,
          type: 'label',
          name: 'Kyubi Cave',
          geometry: { point: [30, 20] },
        },
      ]).refs;
      svc.edit(WIKI, OWNER, [{ op: 'change_feature', feature: r.$hidden!, hidden: true }]);
      const tools = toolsOf(svc);
      const found = await search(tools, { limit: 1 });
      expect(found.mapFeatures.map((f: { feature: string }) => f.feature)).toEqual([r.$shown]);
      expect(found.more).toBeUndefined();
      expect((await search(tools, { limit: 1, offset: 1 })).mapFeatures).toBeUndefined();
    } finally {
      svc.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the description says what search covers and that a list not in more is complete', () => {
    const { w, tools } = world(0);
    const d = tools.get('wiki_search')!.description;
    // Part 2 (#286, ADR 0168) widened what search covers: notes, roles and open points are now in it.
    expect(d).toMatch(/facts \(value, note or role/);
    expect(d).toMatch(/open unresolved points/);
    expect(d).toMatch(/a list it does not name is complete/);
    w.close();
  });
});
