/**
 * W3b.2 (ADR 0115; the owner's trial of W3b), the smaller fixes:
 *
 * - a. After a rehome into a new entity (Salahad Desert split out of the Salahad Empire), the preview and the applied
 *   result list the existing mentions of the entity it left whose words name the new one, and the unlinked text that
 *   names it, as wiki_impact finds it (the trial listed none, though about ten blocks named it).
 * - b. A preview's "depends on it" counts typed links (the Canthan Foundations fold showed none, despite five).
 * - c. The words: new mentions are "links N names", a merge's alias is "adds alias X", a delete with a redirect is
 *   "deletes X; its uid redirects to Y" (a merge or fold still "goes into").
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { checkedWiki, freshWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const owner = { author: 'owner' };
const agent = { author: 'mcp:claude-desktop/writer' };

describe('a. what a split leaves to link', () => {
  function salahad() {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$emp', type: 'polity', name: 'Salahad Empire' },
      { op: 'create_document', ref: '$pol', entity: '$emp', name: 'Polity' },
      { op: 'create_document', ref: '$des', entity: '$emp', name: 'Salahad Desert' },
      { op: 'insert_block', document: '$des', content: p(t('The Salahad Desert is wide.')) },
      { op: 'create_entity', ref: '$q', type: 'character', name: 'Qasim' },
      { op: 'create_document', ref: '$bio', entity: '$q', name: 'Biography' },
      {
        op: 'insert_block',
        ref: '$b1',
        document: '$bio',
        content: p(t('Qasim crossed the Salahad Desert twice.')),
      },
      {
        op: 'insert_block',
        ref: '$b2',
        document: '$bio',
        content: p(t('He was lost in the Salahad Desert.')),
      },
      {
        op: 'insert_block',
        ref: '$b3',
        document: '$bio',
        content: p(t('He mapped '), m('$emp', 'the Salahad Desert'), t(' for the throne.')),
      },
      {
        op: 'insert_block',
        ref: '$b4',
        document: '$bio',
        content: p(t('He served '), m('$emp', 'the Empire'), t('.')),
      },
      { op: 'insert_block', document: '$pol', content: p(t('The empire rules the Salahad Desert.')) },
    ]).refs as Record<string, string>;
    return { w, r };
  }
  const ops = (r: Record<string, string>) => [
    { op: 'create_entity', ref: '$desert', type: 'place', name: 'Salahad Desert' },
    { op: 'rehome_document', document: r.$des, to: '$desert' },
  ];

  it('the preview and the applied result list the mentions and unlinked text naming the new entity', () => {
    const { w, r } = salahad();
    const rev = w.openRevision(WIKI, agent);
    w.addOperations(rev, ops(r));
    const pv = w.previewInWords(rev);
    expect(pv.toLink).toHaveLength(1);
    const x = pv.toLink![0]!;
    expect(x).toMatchObject({ name: 'Salahad Desert', left: { uid: r.$emp, name: 'Salahad Empire' } });
    expect(x.mentions).toEqual([expect.objectContaining({ block: r.$b3, words: 'the Salahad Desert' })]);
    // Unlinked: Qasim's two blocks and the empire's own page; never the moved document's own words.
    expect(x.unlinkedText.map((b) => b.block).sort()).toEqual(expect.arrayContaining([r.$b1, r.$b2].sort()));
    expect(x.unlinkedText).toHaveLength(3);
    const applied = w.apply(rev);
    const after = w.splitFollowUpOf(applied.revision);
    expect(after.map((a) => [a.entity, a.mentions.length, a.unlinkedText.length])).toEqual([
      [applied.refs.$desert, 1, 3],
    ]);
  });

  it('a rehome to an entity that already exists is no split: nothing listed', () => {
    const { w, r } = salahad();
    const e = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$x', type: 'place', name: 'Salahad Desert' },
    ]);
    const moved = w.edit(WIKI, agent, [{ op: 'rehome_document', document: r.$des, to: e.refs.$x }]);
    expect(w.splitFollowUpOf(moved.revision)).toEqual([]);
  });
});

describe('b. a preview’s “depends on it” counts typed links', () => {
  it('the Canthan Foundations fold shows its five typed links', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$c', type: 'polity', name: 'Canthan' },
      { op: 'create_document', entity: '$c', name: 'Culture' },
      { op: 'create_entity', ref: '$f', type: 'polity', name: 'Canthan Culture - Foundations & Identity' },
      { op: 'create_document', entity: '$f', name: 'Culture' },
      ...[1, 2, 3, 4, 5].map((i) => ({
        op: 'create_entity',
        ref: `$s${i}`,
        type: 'polity',
        name: `Source ${i}`,
      })),
    ]).refs as Record<string, string>;
    const id = (ref: string) => w.store.entity(r[ref]!).id;
    for (const i of [1, 2, 3, 4, 5])
      w.db
        .prepare("INSERT INTO links (wiki_id, from_entity, rel, to_entity) VALUES (?, ?, 'depends_on', ?)")
        .run(w.wiki(WIKI).id, id(`$s${i}`), id('$f'));
    const rev = w.openRevision(WIKI, agent);
    w.addOperations(rev, [{ op: 'fold_entity', from: r.$f, into: r.$c }]);
    const pv = w.previewInWords(rev);
    const it = pv.impact.find((x) => x.item.startsWith('Canthan Culture - Foundations & Identity'));
    expect(it).toMatchObject({ dependents: 5, typedLinks: 5 });
    expect(it!.examples[0]).toMatch(/^typed link from Source 1 \(e_\w+, depends_on\)$/);
  });
});

describe('c. the words', () => {
  it('linking names reads “links N names”, not formatting', () => {
    const w = checkedWiki();
    const r = w.edit(WIKI, { author: 'importer' }, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana' },
      { op: 'create_entity', ref: '$q', type: 'place', name: 'Qadir' },
      { op: 'create_document', ref: '$doc', entity: '$m', name: 'Biography' },
      { op: 'insert_block', ref: '$b', document: '$doc', content: p(t('She met Mehrana in Qadir.')) },
    ]).refs as Record<string, string>;
    const e = w.edit(WIKI, agent, [
      {
        op: 'edit_block',
        block: r.$b,
        content: p(t('She met '), m(r.$m!, 'Mehrana'), t(' in '), m(r.$q!, 'Qadir'), t('.')),
      },
    ]);
    const words = w.revisionInWords(e.revision).changes;
    expect(words).toEqual([`links 2 names in “Biography” (${r.$b}): “Mehrana”, “Qadir”`]);
  });

  it('a merge’s alias reads “adds alias”; a delete with a redirect “deletes …; its uid redirects to …”', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$k', type: 'character', name: 'Kulu Menkhet' },
      { op: 'create_entity', ref: '$k2', type: 'character', name: 'Kulu of the Sands' },
      { op: 'create_entity', ref: '$c', type: 'polity', name: 'Canthan' },
      { op: 'create_entity', ref: '$g', type: 'polity', name: 'Old Canth' },
      { op: 'create_entity', ref: '$x', type: 'polity', name: 'Canthan Culture' },
      { op: 'create_document', entity: '$x', name: 'Culture' },
    ]).refs as Record<string, string>;
    const merge = w.edit(WIKI, owner, [{ op: 'merge_entities', from: r.$k2, into: r.$k }]);
    const mw = w.revisionInWords(merge.revision).changes;
    expect(mw).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Kulu Menkhet: adds alias “Kulu of the Sands” \(f_\w+\)$/),
      ]),
    );
    expect(mw.join('\n')).not.toMatch(/sources or notes changed/);
    expect(mw.join('\n')).toMatch(/“Kulu of the Sands” goes into Kulu Menkhet/);
    const del = w.edit(WIKI, owner, [{ op: 'delete_entity', entity: r.$g, redirect: r.$c }]);
    expect(w.revisionInWords(del.revision).changes.join('\n')).toMatch(
      new RegExp(`deletes polity “Old Canth”; its uid redirects to Canthan \\(${r.$g}\\)`),
    );
    const fold = w.edit(WIKI, owner, [{ op: 'fold_entity', from: r.$x, into: r.$c }]);
    expect(w.revisionInWords(fold.revision).changes.join('\n')).toMatch(
      /“Canthan Culture” goes into Canthan/,
    );
  });
});
