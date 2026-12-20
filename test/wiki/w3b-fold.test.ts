/**
 * W3b amendment (ADR 0114; the owner's trial of W3a, 14 December): folding an entity in as documents, deleting an
 * emptied entity, and renaming a document.
 *
 * - Devlet-i Aliyye-i Mehraniye's six government pages are documents of the polity, not other names for it (the
 *   owner's ruling): each folds in with its distinguishing title ("Census and Territorial Records"), whatever order
 *   they are folded in; mentions keep their words; tags, links and questions follow; the old uids and addresses lead to
 *   the empire, but the empire gains none of their names. Each fold reverts.
 * - "Canthan Culture - Foundations & Identity" folds into Canthan: a fact that would make Canthan part of itself goes,
 *   a duplicate collapses, and the fold reverts.
 * - An emptied shell (a rehome's leftover) is deleted only when nothing refers to it, or with a redirect.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { distinguishingTitle } from '../../src/wiki/revisions.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const owner = { author: 'owner' };
const agent = { author: 'mcp:claude-desktop/writer' };

const EMPIRE = 'Devlet-i Aliyye-i Mehraniye';
const PAGES = [
  'Census and Territorial Records',
  'Imperial and Eyalet Defence Interface',
  'Treasury and Revenue Office',
  'Divan of Petitions',
  'Office of Succession',
  'Provincial Governance',
];

const docsOf = (w: WikiService, ref: string) =>
  w
    .entity(WIKI, ref)
    .documents.map((d) => d.name)
    .sort();
const namesOf = (w: WikiService, ref: string) =>
  w.db
    .prepare<[number], { value_text: string }>(
      "SELECT value_text FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0",
    )
    .all(w.store.entity(ref).id)
    .map((r) => r.value_text)
    .sort();

describe('the distinguishing title', () => {
  it('is the name less the target’s, from either end, separators and joining words trimmed', () => {
    expect(distinguishingTitle(`${EMPIRE} Census and Territorial Records`, [EMPIRE])).toBe(
      'Census and Territorial Records',
    );
    expect(distinguishingTitle('Canthan Culture - Foundations & Identity', ['Canthan'])).toBe(
      'Culture - Foundations & Identity',
    );
    expect(distinguishingTitle('Treasury of Mehrana', ['Mehrana'])).toBe('Treasury');
    expect(distinguishingTitle('Mehrana’s Court', ['Mehrana'])).toBe('Court');
    expect(distinguishingTitle('mehrâna – Archives', ['Mehrana'])).toBe('Archives');
    // A longer name of the target is tried first.
    expect(distinguishingTitle('Old Mehrana Court', ['Mehrana', 'Old Mehrana'])).toBe('Court');
  });

  it('falls back to the whole name: the target’s name in the middle, absent, or all of it', () => {
    expect(distinguishingTitle('Ministry of Mehrana Records', ['Mehrana'])).toBe(
      'Ministry of Mehrana Records',
    );
    expect(distinguishingTitle('Divan of Petitions', ['Mehrana'])).toBe('Divan of Petitions');
    expect(distinguishingTitle('Mehrana', ['Mehrana'])).toBe('Mehrana');
    expect(distinguishingTitle('The Mehrana', ['Mehrana'])).toBe('The Mehrana');
  });
});

function mehraniye() {
  const w = freshWiki();
  const ops: unknown[] = [
    { op: 'create_entity', ref: '$e', type: 'polity', name: EMPIRE },
    { op: 'create_document', ref: '$main', entity: '$e', name: 'Polity' },
    { op: 'create_entity', ref: '$c', type: 'character', name: 'Mehrana al-Azraq' },
    { op: 'create_document', ref: '$bio', entity: '$c', name: 'Biography' },
    { op: 'create_entity', ref: '$reg', type: 'place', name: 'Shahrastan Basin' },
  ];
  PAGES.forEach((name, i) => {
    ops.push(
      { op: 'create_entity', ref: `$p${i}`, type: 'institution', name: `${EMPIRE} ${name}` },
      { op: 'create_document', ref: `$d${i}`, entity: `$p${i}`, name: 'Polity' },
      { op: 'insert_block', ref: `$b${i}`, document: `$d${i}`, content: p(t(`On the empire’s ${name}.`)) },
      {
        op: 'insert_block',
        ref: `$m${i}`,
        document: '$bio',
        content: p(t('See '), m(`$p${i}`, `her ${name}`), t('.')),
      },
      // A fact that would make the empire control itself (it goes), and (below) one the page's document owns.
      {
        op: 'set_fact',
        ref: `$part${i}`,
        subject: `$p${i}`,
        property: 'controlled_by',
        value: { entity: '$e' },
      },
      { op: 'open_question', ref: `$q${i}`, text: `Who heads the ${name}?`, items: [`$p${i}`] },
    );
  });
  ops.push({
    op: 'set_fact',
    ref: '$seat',
    subject: '$p0',
    property: 'contained_in',
    value: { entity: '$reg' },
    document: '$d0',
  });
  const r = w.edit(WIKI, owner, ops).refs;
  const id = (ref: string) => w.store.entity(r[ref]!).id;
  PAGES.forEach((_n, i) => {
    w.db
      .prepare('INSERT INTO tags (wiki_id, entity_id, tag) VALUES (?, ?, ?)')
      .run(w.wiki(WIKI).id, id(`$p${i}`), 'Government');
    w.db
      .prepare("INSERT INTO links (wiki_id, from_entity, rel, to_entity) VALUES (?, ?, 'depends_on', ?)")
      .run(w.wiki(WIKI).id, id(`$p${i}`), id('$reg'));
  });
  return { w, r, id };
}

describe('folding an entity in as documents', () => {
  it('folds the six Devlet pages in with clean names, keeps the empire’s names, redirects the old ones, and reverts', () => {
    const { w, r, id } = mehraniye();
    const folds = PAGES.map((_n, i) =>
      w.edit(WIKI, agent, [{ op: 'fold_entity', from: r[`$p${i}`], into: r.$e }]),
    );
    expect(docsOf(w, r.$e!)).toEqual([...PAGES, 'Polity'].sort());
    // The empire's names are its own: none of the pages' became an alias or a former name.
    expect(namesOf(w, r.$e!)).toEqual([EMPIRE]);
    // The old uid and address lead to the empire; the old name, as words, is not one of its names.
    const old = w.store.entity(r.$p0!);
    expect(old.deleted).toBe(1);
    expect(w.entity(WIKI, r.$p0!).uid).toBe(r.$e);
    expect(w.store.follow(w.store.entityByAddress(w.wiki(WIKI).id, old.slug)!).uid).toBe(r.$e);
    expect(() => w.resolveMention(WIKI, `${EMPIRE} ${PAGES[0]}`)).toThrow(/No entity is or was called/);
    // Mentions point at the empire, their words kept.
    const mention = (w.document(r.$bio!).blocks[0]!.content as { content: Inline[] }).content[1]!;
    expect(mention).toMatchObject({ type: 'mention', entity: r.$e, words: `her ${PAGES[0]}` });
    // Tags, links and questions follow; the empire is not part of itself; the page's own fact moved with its document.
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM tags WHERE entity_id = ?').get(id('$e'))).toEqual({
      n: 1,
    });
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM links WHERE from_entity = ?').get(id('$e'))).toEqual({
      n: 1,
    });
    expect(
      w.db
        .prepare("SELECT COUNT(*) AS n FROM question_items WHERE item_kind = 'entity' AND item_id = ?")
        .get(id('$e')),
    ).toEqual({ n: 6 });
    expect(w.store.fact(r.$part0!).deleted).toBe(1);
    expect(w.store.fact(r.$seat!).subject_id).toBe(id('$e'));
    expect(w.store.fact(r.$seat!).document_id).toBe(w.store.document(r.$d0!).id);

    // Each fold reverts (newest first): the page comes back with its uid, its document, its question and its tag.
    for (const f of folds.reverse()) w.revert(WIKI, f.revision, owner);
    expect(docsOf(w, r.$e!)).toEqual(['Polity']);
    expect(w.store.entity(r.$p0!).deleted).toBe(0);
    expect(w.store.entity(r.$p0!).redirect_id).toBeNull();
    expect(docsOf(w, r.$p0!)).toEqual(['Polity']);
    expect(w.store.fact(r.$part0!).deleted).toBe(0);
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM tags WHERE entity_id = ?').get(id('$p0'))).toEqual({
      n: 1,
    });
    expect(
      w.db
        .prepare("SELECT COUNT(*) AS n FROM question_items WHERE item_kind = 'entity' AND item_id = ?")
        .get(id('$p0')),
    ).toEqual({ n: 1 });
    const back = (w.document(r.$bio!).blocks[0]!.content as { content: Inline[] }).content[1]!;
    expect(back).toMatchObject({ entity: r.$p0, words: `her ${PAGES[0]}` });
  });

  it('names the documents the same whatever order the pages are folded in, in one revision or several', () => {
    const a = mehraniye();
    a.w.edit(
      WIKI,
      agent,
      PAGES.map((_n, i) => ({ op: 'fold_entity', from: a.r[`$p${i}`], into: a.r.$e })),
    );
    const b = mehraniye();
    for (const i of [5, 3, 1, 0, 2, 4])
      b.w.edit(WIKI, agent, [{ op: 'fold_entity', from: b.r[`$p${i}`], into: b.r.$e }]);
    expect(docsOf(a.w, a.r.$e!)).toEqual(docsOf(b.w, b.r.$e!));
  });

  it('folds “Canthan Culture - Foundations & Identity” into Canthan, and reverts', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$c', type: 'polity', name: 'Canthan' },
      { op: 'create_document', ref: '$cd', entity: '$c', name: 'Culture' },
      { op: 'create_entity', ref: '$h', type: 'place', name: 'Canth Highlands' },
      { op: 'set_fact', ref: '$home', subject: '$c', property: 'contained_in', value: { entity: '$h' } },
      { op: 'create_entity', ref: '$f', type: 'polity', name: 'Canthan Culture - Foundations & Identity' },
      { op: 'create_document', ref: '$fd', entity: '$f', name: 'Culture' },
      {
        op: 'insert_block',
        ref: '$fb',
        document: '$fd',
        content: p(t('The foundations of Canthan identity.')),
      },
      { op: 'set_fact', ref: '$dup', subject: '$f', property: 'contained_in', value: { entity: '$h' } },
      { op: 'set_fact', ref: '$self', subject: '$f', property: 'controlled_by', value: { entity: '$c' } },
    ]).refs;
    const fold = w.edit(WIKI, agent, [{ op: 'fold_entity', from: r.$f, into: r.$c }]);
    expect(docsOf(w, r.$c!)).toEqual(['Culture', 'Culture - Foundations & Identity']);
    expect(namesOf(w, r.$c!)).toEqual(['Canthan']);
    expect(w.store.fact(r.$dup!).deleted).toBe(1);
    expect(w.store.fact(r.$self!).deleted).toBe(1);
    w.revert(WIKI, fold.revision, owner);
    expect(docsOf(w, r.$c!)).toEqual(['Culture']);
    expect(docsOf(w, r.$f!)).toEqual(['Culture']);
    expect(w.store.fact(r.$dup!).deleted).toBe(0);
    expect(w.store.fact(r.$self!).deleted).toBe(0);
    expect(w.store.block(r.$fb!).text).toBe('The foundations of Canthan identity.');
  });

  it('names facts that are not fields of the target’s type, to retract or recast first in the same revision', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$e', type: 'polity', name: EMPIRE },
      { op: 'create_entity', ref: '$reg', type: 'place', name: 'Shahrastan Basin' },
      { op: 'create_entity', ref: '$i', type: 'institution', name: `${EMPIRE} Divan of Petitions` },
      { op: 'set_fact', ref: '$seat', subject: '$i', property: 'seat', value: { entity: '$reg' } },
    ]).refs;
    expect(() => w.edit(WIKI, agent, [{ op: 'fold_entity', from: r.$i, into: r.$e }])).toThrow(
      new RegExp(`facts that are not fields of a polity \\(seat ${r.$seat}\\)`),
    );
    w.edit(WIKI, agent, [
      { op: 'set_fact', fact: r.$seat, property: 'contained_in' },
      { op: 'fold_entity', from: r.$i, into: r.$e },
    ]);
    expect(w.store.fact(r.$seat!).subject_id).toBe(w.store.entity(r.$e!).id);
  });

  it('refuses a person, a life, an image and itself', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$a', type: 'polity', name: 'Ashar' },
      { op: 'create_entity', ref: '$k', type: 'character', name: 'Kulu Menkhet', firstLife: '$l' },
    ]).refs;
    expect(() => w.edit(WIKI, agent, [{ op: 'fold_entity', from: r.$k, into: r.$a }])).toThrow(
      /a person with lives: merge it instead/,
    );
    expect(() => w.edit(WIKI, agent, [{ op: 'fold_entity', from: r.$l, into: r.$a }])).toThrow(
      /one life of a person/,
    );
    expect(() => w.edit(WIKI, agent, [{ op: 'fold_entity', from: r.$a, into: r.$a }])).toThrow(
      /cannot be folded into itself/,
    );
  });
});

describe('deleting an entity', () => {
  function shell() {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$s', type: 'polity', name: 'Salahad' },
      { op: 'create_entity', ref: '$x', type: 'place', name: 'Salahad Desert Shell' },
      { op: 'create_document', ref: '$xd', entity: '$x', name: 'The Desert' },
      { op: 'create_document', ref: '$sd', entity: '$s', name: 'Overview' },
      { op: 'insert_block', ref: '$m', document: '$sd', content: p(t('The '), m('$x', 'desert'), t('.')) },
      { op: 'open_question', ref: '$q', text: 'How far does it reach?', items: ['$x'] },
    ]).refs;
    w.edit(WIKI, agent, [{ op: 'rehome_document', document: r.$xd, to: r.$s }]);
    return { w, r };
  }

  it('refuses while it has documents, and while anything refers to it, saying what', () => {
    const { w, r } = shell();
    const fresh = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$y', type: 'place', name: 'Other' },
      { op: 'create_document', ref: '$yd', entity: '$y', name: 'Notes' },
    ]).refs;
    expect(() => w.edit(WIKI, agent, [{ op: 'delete_entity', entity: fresh.$y }])).toThrow(
      /still has 1 document \(Notes\): rehome or fold them first/,
    );
    expect(() => w.edit(WIKI, agent, [{ op: 'delete_entity', entity: r.$x }])).toThrow(
      /still referred to \(1 mentions and facts, 1 open question \(q_[a-z0-9]{16}\)\): give a redirect/,
    );
  });

  it('deletes an emptied shell with a redirect (mentions keep their words), reverts; and one nothing refers to', () => {
    const { w, r } = shell();
    const del = w.edit(WIKI, agent, [{ op: 'delete_entity', entity: r.$x, redirect: r.$s }]);
    expect(w.store.entity(r.$x!).deleted).toBe(1);
    expect(w.entity(WIKI, r.$x!).uid).toBe(r.$s);
    const mention = (w.document(r.$sd!).blocks[0]!.content as { content: Inline[] }).content[1]!;
    expect(mention).toMatchObject({ entity: r.$s, words: 'desert' });
    expect(namesOf(w, r.$s!)).toEqual(['Salahad']);
    w.revert(WIKI, del.revision, owner);
    expect(w.store.entity(r.$x!).deleted).toBe(0);
    expect((w.document(r.$sd!).blocks[0]!.content as { content: Inline[] }).content[1]).toMatchObject({
      entity: r.$x,
    });

    const lone = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$z', type: 'place', name: 'Nowhere' },
    ]).refs;
    w.edit(WIKI, agent, [{ op: 'delete_entity', entity: lone.$z }]);
    expect(w.store.entity(lone.$z!).deleted).toBe(1);
  });
});
