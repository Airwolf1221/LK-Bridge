/**
 * W3b (ADR 0114; W3 part 8): every named thing is its own entity. A revision that adds or changes prose resolves each
 * proper name that is not a mention (linked, a stub made in the same revision, or not an entity, remembered per wiki)
 * before it applies; the preview lists them. Creating an entity refuses a near-duplicate of an existing name unless it
 * says it is distinct. Stubs can be left out of search.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { editDistance, namesIn, normName } from '../../src/wiki/checks/names.js';
import { checkedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const AUTHOR = { author: 'mcp:Claude desktop/writer' };

function world() {
  const w = checkedWiki();
  const r = w.edit(WIKI, AUTHOR, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid', firstLife: '$m1' },
    { op: 'create_entity', ref: '$q', type: 'place', name: 'Qadir' },
    { op: 'create_document', ref: '$doc', entity: '$m', name: 'Biography' },
  ]);
  return { w, r: r.refs as Record<string, string> };
}

const names = (text: string, dict: string[] = []) =>
  namesIn(p(t(text)), {
    inDictionary: (n) => dict.map(normName).includes(n),
    calendarWords: new Set(['isar']),
  }).map((h) => h.name);

describe('detecting a name', () => {
  it('a capitalised run not at a sentence’s start, with the setting’s particles', () => {
    expect(names('The envoy met Mehrana al-Khalid at the Archive of Tides.')).toEqual([
      'Mehrana al-Khalid',
      'Archive of Tides',
    ]);
    expect(names('Under the treaty, ibn Rashid ceded the port to Wen Xiuya ir Vael.')).toEqual([
      'ibn Rashid',
      'Wen Xiuya ir Vael',
    ]);
    expect(names('They sailed with Raiko-no-Ichibane and Ludwig von Arnsberg.')).toEqual([
      'Raiko-no-Ichibane',
      'Ludwig von Arnsberg',
    ]);
  });

  it('a run after a title; at a sentence’s start only a name the dictionary knows', () => {
    expect(names('Later that year Lady Emine spoke.')).toEqual(['Emine']);
    expect(names('She bowed to Sultan Al-Mansur XII.')).toEqual(['Al-Mansur XII']);
    expect(names('Mehrana al-Khalid rode north.')).toEqual([]);
    expect(names('Mehrana al-Khalid rode north.', ['Mehrana al-Khalid'])).toEqual(['Mehrana al-Khalid']);
  });

  it('not a month, an acronym, “I”, a title alone or a word after an opening mention', () => {
    expect(names('In Isar 5A 810 the fleet sailed.')).toEqual([]);
    expect(names('The AI REPOSITORY notes say so, and I agree.')).toEqual([]);
    expect(names('Some say the Sultan himself ordered it.')).toEqual([]);
    const after = namesIn(
      p(
        t('The siege ended. '),
        { type: 'mention', entity: 'e_x', words: 'Qadir' },
        t(' Was rebuilt in a year.'),
      ),
      { inDictionary: () => false },
    );
    expect(after).toEqual([]);
  });

  it('normalises case, diacritics, hyphens, al- and spacing; a small edit distance is near', () => {
    expect(normName('Mehrana Al-Khalid')).toBe(normName('mehrana al  khalid'));
    expect(normName('Mehrâna al-Khâlid')).toBe(normName('Mehrana al-Khalid'));
    expect(editDistance('mehrana al khalid', 'mehrana al khalidd')).toBe(1);
  });
});

describe('resolving names before a revision applies', () => {
  it('refuses prose with an unresolved name, listing it with what it may be; the preview lists it too', () => {
    const { w, r } = world();
    expect(() =>
      w.edit(WIKI, AUTHOR, [
        { op: 'insert_block', document: r.$doc!, content: p(t('She met Mehrana al-Khalid in Qadir.')) },
      ]),
    ).toThrow(
      /Every named thing is its own entity.*“Mehrana al-Khalid”.*it may be Mehrana al-Khalid e_\w+.*“Qadir”/s,
    );
    const rev = w.openRevision(WIKI, AUTHOR);
    w.addOperations(rev, [
      { op: 'insert_block', document: r.$doc!, content: p(t('She met Mehrana al-Khalid in Qadir.')) },
    ]);
    const pv = w.previewInWords(rev);
    expect(pv.result.names!.map((n) => n.name)).toEqual(['Mehrana al-Khalid', 'Qadir']);
    expect(pv.result.names![0]!.candidates).toEqual([
      expect.objectContaining({ uid: r.$m!, type: 'character' }),
    ]);
  });

  it('links a name to an entity: the prose then holds a mention', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, AUTHOR, [
      {
        op: 'insert_block',
        ref: '$b',
        document: r.$doc!,
        content: p(t('She met Mehrana al-Khalid in Qadir.')),
      },
      { op: 'resolve_name', name: 'Mehrana al-Khalid', entity: r.$m! },
      { op: 'resolve_name', name: 'Qadir', entity: r.$q! },
    ]);
    const b = w.store.block(e.refs.$b!);
    const content = JSON.parse(b.content) as { content: Inline[] };
    expect(
      content.content.filter((i) => i.type === 'mention').map((i) => (i as { words: string }).words),
    ).toEqual(['Mehrana al-Khalid', 'Qadir']);
    expect(w.revisions.revision(e.revision).state).toBe('verified');
  });

  it('makes a stub in the same revision; search can leave stubs out', () => {
    const { w, r } = world();
    w.edit(WIKI, AUTHOR, [
      { op: 'insert_block', document: r.$doc!, content: p(t('The charter lies in the Archive of Tides.')) },
      { op: 'create_entity', ref: '$a', type: 'institution', name: 'Archive of Tides' },
      { op: 'resolve_name', name: 'Archive of Tides', entity: '$a' },
    ]);
    const all = w.search(WIKI, 'Archive Tides');
    expect(all.facts.map((f) => [f.entityName, f.stub])).toEqual([['Archive of Tides', true]]);
    expect(w.search(WIKI, 'Archive Tides', { stubs: false }).facts).toEqual([]);
  });

  it('remembers “not an entity” per wiki, so the name is not asked about again; a revert forgets it', () => {
    const { w, r } = world();
    const no = w.edit(WIKI, AUTHOR, [
      { op: 'insert_block', document: r.$doc!, content: p(t('She studied the Book of Hours there.')) },
      { op: 'resolve_name', name: 'Book of Hours', notEntity: 'a kind of book, not one book' },
    ]);
    // Asked no more.
    w.edit(WIKI, AUTHOR, [
      { op: 'insert_block', document: r.$doc!, content: p(t('Every scribe kept a Book of Hours.')) },
    ]);
    w.revert(WIKI, no.revision, AUTHOR);
    expect(() =>
      w.edit(WIKI, AUTHOR, [
        { op: 'insert_block', document: r.$doc!, content: p(t('A Book of Hours, again.')) },
      ]),
    ).toThrow(/“Book of Hours”/);
  });

  it('a revision that changes no prose is not asked about names', () => {
    const { w, r } = world();
    const e = w.edit(WIKI, AUTHOR, [
      { op: 'set_fact', subject: r.$m1!, property: 'culture', value: { text: 'Khalidi' } },
    ]);
    expect(e.names ?? []).toEqual([]);
  });
});

describe('near-duplicates', () => {
  it('refuses the same name normalised, naming the existing entity', () => {
    const { w, r } = world();
    expect(() =>
      w.edit(WIKI, AUTHOR, [{ op: 'create_entity', type: 'character', name: 'Mehrana Al Khalid' }]),
    ).toThrow(new RegExp(`“Mehrana Al Khalid” is the name of Mehrana al-Khalid \\(${r.$m!}, character\\)`));
  });

  it('refuses a small edit distance within the same type, not across types', () => {
    const { w, r } = world();
    expect(() =>
      w.edit(WIKI, AUTHOR, [{ op: 'create_entity', type: 'character', name: 'Mehrana al-Khaled' }]),
    ).toThrow(new RegExp(`very close to Mehrana al-Khalid \\(${r.$m!}, character\\)`));
    expect(
      w.edit(WIKI, AUTHOR, [{ op: 'create_entity', ref: '$x', type: 'place', name: 'Mehrana al-Khaled' }])
        .refs.$x,
    ).toMatch(/^e_/);
  });

  it('creates it when the operation says it is distinct', () => {
    const { w } = world();
    const e = w.edit(WIKI, AUTHOR, [
      { op: 'create_entity', ref: '$x', type: 'character', name: 'Mehrana al-Khalid', distinct: true },
    ]);
    expect(e.refs.$x).toMatch(/^e_/);
  });
});
