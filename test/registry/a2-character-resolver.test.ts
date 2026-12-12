/**
 * A2 (the audit slowdown since I1.4): `characterResolver` answers exactly as `characterOfPage` does, page by page, while
 * reading each node, each parent's children, each name's matches and the registry's types once. It answers as of its
 * first reads (the consistency world's use: the world's stamp holds the tree's version); a new resolver sees the tree as
 * it is now.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectTypes } from '../../src/registry/index.js';
import { ROOT, TEMPLATES, testWorld, world, type NodeSpec, type World } from './helpers.js';

let w: World;
let r: ProjectTypes;

/** Specialist pages beside the test world's characters: every way `characterOfPage` finds (or does not find) one. */
const SPECIALISTS: NodeSpec[] = [
  // Beside its Core, by its name's subject.
  { id: 'aldr0003', name: '[BSRC] Aldric Vane - Biography', parent: 'aldr0001' },
  // A Working Core beside the current one: the current page is chosen.
  { id: 'aldr0004', name: '[BWRK] Aldric Vane', parent: 'aldr0001', referenceType: 'Character Core' },
  // Away from the character, named by its Subject row: found through the name's matches (the index, then its children).
  { id: 'misc0001', name: '[BSRC] Ironhand notes', parent: ROOT, subject: 'Thorin Ironhand' },
  // Two current Compact References of one subject: `several`.
  {
    id: 'cora0002',
    name: '[BSRC] Cora Fenn',
    parent: 'dwarf001',
    referenceType: 'Compact Character Reference',
  },
  { id: 'cora0003', name: '[BSRC] Cora Fenn - Letters', parent: 'human001' },
  // A Compact Reference's specialist page beside it.
  { id: 'gimb0002', name: '[BSRC] Gimble Stonefoot - Deeds', parent: 'dwarf001' },
  // No character of that subject.
  { id: 'none0001', name: '[BSRC] Harbour Tolls - Economy', parent: 'human001' },
];

const allIds = (): string[] =>
  w.tree.queries.subtree('alpha', ROOT, { limit: 100_000 }).data.entries.map((e) => e.node.id);

beforeEach(async () => {
  w = world(['alpha']);
  w.add('alpha', [...testWorld(), ...SPECIALISTS]);
  r = w.registry.forProject('alpha');
  w.templates.alpha = TEMPLATES;
  const t = await r.commands.seedCharacterType('owner', {});
  r.commands.seedTaxonomy('owner', t.id);
});
afterEach(() => w.close());

describe('characterResolver', () => {
  it('gives characterOfPage’s answer for every node of the tree, in any order', () => {
    const ids = allIds();
    expect(ids.length).toBeGreaterThan(40);
    const expected = new Map(ids.map((id) => [id, r.characterOfPage(id)]));
    // The cases above are all there: found by the page, the index, the subject; several; none.
    const via = new Set([...expected.values()].flatMap((x) => (x.ok ? [x.value.via] : [x.reason])));
    expect(via).toEqual(new Set(['page', 'index', 'subject', 'several', 'not_found']));
    expect(expected.get('misc0001')).toMatchObject({
      ok: true,
      value: { core: { id: 'thor0002' }, via: 'subject' },
    });
    expect(expected.get('aldr0003')).toMatchObject({ ok: true, value: { core: { id: 'aldr0002' } } });
    expect(expected.get('cora0003')).toMatchObject({ ok: false, reason: 'several' });
    // One resolver for all of them, forwards and backwards (each order fills its reads differently).
    for (const order of [ids, [...ids].reverse()]) {
      const resolve = r.characterResolver!();
      for (const id of order) expect(resolve(id), id).toEqual(expected.get(id));
    }
    expect(r.characterResolver!()('no-such-page')).toEqual(r.characterOfPage('no-such-page'));
  });

  it('answers as of its first reads; a new resolver sees the tree as it is now', () => {
    const resolve = r.characterResolver!();
    expect(resolve('aldr0003')).toMatchObject({ ok: true, value: { core: { id: 'aldr0002' } } });
    // The Core is renamed away from the subject: characterOfPage sees it at once, a new resolver too.
    w.add('alpha', [
      {
        id: 'aldr0002',
        name: '[BSRC] Aldric Vane the Elder',
        parent: 'aldr0001',
        referenceType: 'Character Core',
      },
    ]);
    const now = r.characterOfPage('aldr0003');
    expect(now).not.toEqual(resolve('aldr0003'));
    expect(r.characterResolver!()('aldr0003')).toEqual(now);
  });
});
