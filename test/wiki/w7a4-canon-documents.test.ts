/**
 * W7a.4 (ADR 0145, decision 5, gaps 3 and 4): current canon written as it stood before, one finding per document (kind
 * `prose`, on the entity, no item), listing the blocks.
 *
 * - Gap 3: dates in prose the calendar refuses (“Camue 51st”) and dates in the archive's eras (1E to 4E), with what
 *   each is in the calendar.
 * - Gap 4: design history: a heading of it, or a phrase of it in a sentence (the owner's clean-up patterns).
 */
import { describe, expect, it } from 'vitest';
import { checkCanonDocuments } from '../../src/wiki/checks/canon.js';
import type { BlockContent } from '../../src/wiki/content.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { AGENT, IMPORT } from './w5a-tools.js';

const p = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const h = (text: string): BlockContent => ({ type: 'heading', level: 2, content: [{ type: 'text', text }] });

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$c', type: 'polity', name: 'Kingdom of Cantha' },
    { op: 'create_document', ref: '$d', entity: '$c', name: 'History' },
    { op: 'create_document', ref: '$n', entity: '$c', name: 'Notes' },
  ]).refs as Record<string, string>;
  const wikiId = w.wiki(WIKI).id;
  const open = () =>
    w.db
      .prepare<[], { key: string; text: string; details: string; item_kind: string | null }>(
        "SELECT key, text, details, item_kind FROM findings WHERE state = 'open' AND kind = 'prose' ORDER BY id",
      )
      .all();
  const add = (doc: string, ...content: BlockContent[]) =>
    w.edit(
      WIKI,
      AGENT,
      content.map((c, i) => ({ op: 'insert_block' as const, ref: `$b${i}`, document: doc, content: c })),
    ).refs as Record<string, string>;
  const check = () =>
    checkCanonDocuments(w.store, wikiId, [w.store.entity(r.$c!).id]).found.map((f) => f.key);
  return { w, r, open, add, check };
}

describe('W7a.4 gap 3: dates the calendar cannot read as written', () => {
  it('raises one finding for the document, naming each date, its block and what it is in the calendar', () => {
    const { r, open, add } = world();
    const b = add(
      r.$d!,
      p('The kingdom fell on Camue 51st, 4A 300.'),
      p('It was founded in 3E 588, a century after 2E 40.'),
      p('Its first king was crowned on Camue 3rd, 4A 12.'),
    );
    const f = open();
    expect(f.map((x) => x.key)).toEqual([`prose:${r.$d}:dates`]);
    expect(f[0]!.item_kind).toBeNull();
    expect(f[0]!.text).toMatch(
      /^Kingdom of Cantha’s History writes 3 dates the calendar cannot read as written:/u,
    );
    expect(f[0]!.text).toContain(`“3E 588” (in the calendar, 4A 588) in ${b.$b1}`);
    expect(f[0]!.text).toContain(`“Camue 51st, 4A 300” (Camue has`);
    const details = JSON.parse(f[0]!.details) as { blocks: string[] };
    expect(details.blocks).toEqual([b.$b0, b.$b1]);
  });

  it('is resolved when the last such date is rewritten, and never raised for dates the calendar reads', () => {
    const { w, r, open, add } = world();
    const b = add(r.$d!, p('Founded in 3E 588.'));
    expect(open()).toHaveLength(1);
    w.edit(WIKI, AGENT, [{ op: 'edit_block', block: b.$b0!, content: p('Founded in 4A 588.') }]);
    expect(open()).toEqual([]);
  });
});

describe('W7a.4 gap 4: design history in current canon', () => {
  it('raises one finding for the document from its headings and sentences', () => {
    const { r, open, add } = world();
    const b = add(
      r.$n!,
      h('Design provenance'),
      p('This account was superseded by the current canon in the rewrite.'),
      p('The former Caliph ruled from the coast.'),
    );
    const f = open();
    expect(f.map((x) => x.key)).toEqual([`prose:${r.$n}:design-history`]);
    expect(f[0]!.text).toContain('holds design history in current canon (2 passages)');
    expect(JSON.parse(f[0]!.details)).toMatchObject({ check: 'design-history', blocks: [b.$b0, b.$b1] });
  });

  it('is resolved when the document is retired', () => {
    const { w, r, open, add } = world();
    add(r.$n!, h('Design provenance'), p('Kept as written.'));
    expect(open()).toHaveLength(1);
    w.edit(WIKI, AGENT, [{ op: 'retire_document', document: r.$n! }]);
    expect(open()).toEqual([]);
  });

  it('follows the owner’s patterns where the bridge gives them', () => {
    const { w, r, add, check } = world();
    add(r.$n!, p('An old sketch of the banner survives.'));
    expect(check()).toEqual([]);
    w.store.canon = {
      eraMap: () => '1E=<3A; 2E=3A; 3E=4A; 4E=5A',
      headings: () => [],
      phrases: () => [String.raw`\bold sketch\b`],
    };
    expect(check()).toEqual([`prose:${r.$n}:design-history`]);
  });
});
