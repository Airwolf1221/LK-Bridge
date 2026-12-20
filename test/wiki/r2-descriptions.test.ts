/**
 * R2.2 (ADR 0152, as amended): an entity's description, a document of its own kind.
 *
 * - Made with `create_document {description: true}` and written as passages (insert_block, edit_block): it stays out of
 *   the entity's documents and their order, and is returned by `WikiService.entity` (wiki_entity).
 * - At most 1,000 characters: a longer one refused, saying so, nothing applied.
 * - One per entity; a person and each life may each have one.
 * - Its mentions count (Mentioned in, the refs), live checks run on it, and Revert undoes it.
 * - It moves with a merge (unless the entity that remains has one), is retired with a deleted entity, is not rehomed.
 * - Its words cut at a sentence's end for lists and search.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { reviewDetail } from '../../src/wiki/review.js';
import { shortDescription } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const OWNER = { author: 'owner' };

function world() {
  const w = freshWiki(52);
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$c', type: 'event', name: 'Ahd al-Shuala' },
    { op: 'create_entity', ref: '$z', type: 'place', name: 'Zhuang Hall' },
    { op: 'create_document', ref: '$core', entity: '$z', name: 'Core' },
  ]).refs as Record<string, string>;
  return { w, c: r.$c!, z: r.$z!, core: r.$core! };
}

const describe1 = (entity: string, content: BlockContent) => [
  { op: 'create_document' as const, ref: '$d', entity, name: 'Description', description: true as const },
  { op: 'insert_block' as const, document: '$d', content },
];

describe('a description', () => {
  it('FB-090 names the description and its owner in the draft, preview, history and Review', () => {
    const { w, z } = world();
    const first = w.openRevision(WIKI, OWNER);
    w.addOperations(first, describe1(z, p(t('A lacquered hall.'))));
    const preview = w.previewInWords(first);
    expect(preview.operations?.[0]).toContain('writes the description of “Zhuang Hall”');
    expect(preview.operations?.join(' ')).not.toContain('document “Description”');
    const writes = 'writes the description of Zhuang Hall';
    expect(preview.changes.join(' ')).toContain(writes);
    w.apply(first);
    expect(w.revisionInWords(first).changes.join(' ')).toContain(writes);
    expect(reviewDetail(w, WIKI, first).other).toEqual([expect.stringContaining(writes)]);
    const block = w.entity(WIKI, z).description!.blocks[0]!.uid;
    const edit = w.openRevision(WIKI, OWNER);
    w.addOperations(edit, [{ op: 'edit_block', block, content: p(t('A tiled hall.')) }]);
    const changes = 'changes the description of Zhuang Hall';
    const next = w.previewInWords(edit);
    expect(next.operations?.[0]).toContain(changes);
    expect(next.changes[0]).toContain(changes);
    expect(next.changes[0]).toContain('tiled');
    w.apply(edit);
    expect(w.revisionInWords(edit).changes[0]).toContain(changes);
    const detail = reviewDetail(w, WIKI, edit);
    expect(detail.other).toEqual([expect.stringContaining(changes)]);
    expect(detail.prose[0]?.diff).toBeTruthy();
    const ordinary = w.openRevision(WIKI, OWNER);
    w.addOperations(ordinary, [{ op: 'create_document', entity: z, name: 'Description' }]);
    const tab = w.previewInWords(ordinary);
    expect(tab.operations?.[0]).toContain('creates document “Description”');
    expect(tab.changes[0]).toContain('creates document “Description”');
  });

  it('is a document of its own kind, out of the documents and their order, returned by wiki_entity', () => {
    const { w, z, core } = world();
    w.edit(WIKI, OWNER, describe1(z, p(t('A lacquered hall on the river. It keeps the lineage’s tablets.'))));
    const v = w.entity(WIKI, z);
    expect(v.documents.map((d) => d.uid)).toEqual([core]);
    expect(v.description?.text).toBe('A lacquered hall on the river. It keeps the lineage’s tablets.');
    expect(v.description?.blocks).toHaveLength(1);
    // A real document may still be called “Description”.
    w.edit(WIKI, OWNER, [{ op: 'create_document', entity: z, name: 'Description' }]);
    expect(w.entity(WIKI, z).documents.map((d) => d.name)).toEqual(['Core', 'Description']);
    // One per entity.
    expect(() =>
      w.edit(WIKI, OWNER, [{ op: 'create_document', entity: z, name: 'x', description: true }]),
    ).toThrow(/already has a description/);
  });

  it('refuses more than 1,000 characters, saying so, and applies nothing', () => {
    const { w, c } = world();
    const long = `${'The flame is kept. '.repeat(60)}`.trim();
    expect(long.length).toBeGreaterThan(1000);
    expect(() => w.edit(WIKI, OWNER, describe1(c, p(t(long))))).toThrow(
      /description is 1,\d{3} characters: a description is one to three sentences, at most 1,000 characters/,
    );
    expect(w.entity(WIKI, c).description).toBeNull();
    w.edit(WIKI, OWNER, describe1(c, p(t('A covenant renewed each spring.'))));
    const b = w.entity(WIKI, c).description!.blocks[0]!.uid;
    expect(() => w.edit(WIKI, OWNER, [{ op: 'edit_block', block: b, content: p(t(long)) }])).toThrow(
      /at most 1,000 characters/,
    );
    expect(w.entity(WIKI, c).description!.text).toBe('A covenant renewed each spring.');
  });

  it('holds mentions like any passage, and Revert undoes it', () => {
    const { w, c, z } = world();
    const r = w.edit(WIKI, OWNER, describe1(c, p(t('A covenant sworn at '), m(z, 'Zhuang Hall'), t('.'))));
    const refs = () =>
      w.db
        .prepare<[string], { n: number }>(
          "SELECT COUNT(*) AS n FROM refs r JOIN entities e ON e.id = r.to_id WHERE r.to_kind = 'entity' AND e.uid = ? AND r.rel = 'mention'",
        )
        .get(z)!.n;
    expect(refs()).toBe(1);
    w.revert(WIKI, r.revision, OWNER);
    expect(w.entity(WIKI, c).description).toBeNull();
    expect(refs()).toBe(0);
  });

  it('lets a person and each life have one', () => {
    const w = freshWiki(53);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Tamamo', firstLife: '$l1' },
    ]).refs as Record<string, string>;
    w.edit(WIKI, OWNER, describe1(r.$p!, p(t('A fox who lives many lives.'))));
    w.edit(WIKI, OWNER, [
      { op: 'create_document', ref: '$e', entity: r.$l1!, name: 'Description', description: true },
      { op: 'insert_block', document: '$e', content: p(t('Her first life, at court.')) },
    ]);
    expect(w.entity(WIKI, r.$p!).description?.text).toBe('A fox who lives many lives.');
    expect(w.entity(WIKI, r.$l1!).description?.text).toBe('Her first life, at court.');
  });

  it('moves with a merge unless the one that remains has its own; goes with a deleted entity; is never rehomed', () => {
    const { w, c, z } = world();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$x', type: 'event', name: 'Ahd of the Flame' },
      { op: 'create_entity', ref: '$y', type: 'event', name: 'Flame Covenant' },
    ]).refs as Record<string, string>;
    w.edit(WIKI, OWNER, describe1(r.$x!, p(t('The covenant, under another name.'))));
    w.edit(WIKI, OWNER, [{ op: 'merge_entities', from: r.$x!, into: c }]);
    expect(w.entity(WIKI, c).description?.text).toBe('The covenant, under another name.');
    w.edit(WIKI, OWNER, describe1(r.$y!, p(t('A second account.'))));
    w.edit(WIKI, OWNER, [{ op: 'merge_entities', from: r.$y!, into: c }]);
    expect(w.entity(WIKI, c).description?.text).toBe('The covenant, under another name.');
    const doc = w.entity(WIKI, c).description!.document;
    expect(() => w.edit(WIKI, OWNER, [{ op: 'rehome_document', document: doc, to: z }])).toThrow(
      /description is not moved/,
    );
    const del = w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: c }]);
    expect(w.store.document(doc).deleted).toBe(1);
    w.revert(WIKI, del.revision, OWNER);
    expect(w.entity(WIKI, c).description?.text).toBe('The covenant, under another name.');
  });

  it('is cut at the end of a sentence for lists and search', () => {
    const text =
      'Zhuang Fangyi is the heir of the Zhen Lineage. She keeps the hall’s tablets and its accounts. In her youth she studied in Ashar City under a court painter, which shows in her eye for colour.';
    expect(shortDescription(text, 120)).toBe(
      'Zhuang Fangyi is the heir of the Zhen Lineage. She keeps the hall’s tablets and its accounts.',
    );
    expect(shortDescription('A very long sentence without an end that just goes on and on and on', 30)).toBe(
      'A very long sentence without…',
    );
    expect(shortDescription('Short.', 30)).toBe('Short.');
  });
});
