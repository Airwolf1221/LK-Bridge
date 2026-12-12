/**
 * W2b (ADR 0108, amendments C and E): an entity's impact covers the entity, its documents and its incarnations, with
 * unlinked text apart and a statement of what was covered; as-of lists the dated events it took part in, as events.
 */
import { describe, expect, it } from 'vitest';
import { day, freshWiki, WIKI, yearOf } from './helpers.js';

const Y = 1250918; // 4A 611

const para = (...content: unknown[]) => ({ type: 'paragraph', content }) as never;
const text = (t: string) => ({ type: 'text', text: t });
const mention = (entity: string, words: string) => ({ type: 'mention', entity, words });

function world() {
  const w = freshWiki();
  const { refs } = w.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid', firstLife: '$m1' },
    { op: 'create_entity', ref: '$m2', type: 'incarnation', person: '$m', name: 'Mehrana al-Azraq' },
    { op: 'create_entity', ref: '$d', type: 'character', name: 'Darius', firstLife: '$d1' },
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Sorayya', firstLife: '$s1' },
    { op: 'create_entity', ref: '$ayull', type: 'place', name: 'Ayull' },
    // Facts with her (and her second life) as their value.
    { op: 'link', ref: '$spouse', from: '$d1', property: 'allegiance', to: '$m2' },
    // Events: one of the asked year, one decades earlier, one undated.
    { op: 'create_entity', ref: '$wed', type: 'event', name: 'The wedding' },
    { op: 'set_fact', subject: '$wed', property: 'date', value: { date: day(Y, 'feb', 3) } },
    { op: 'link', from: '$wed', property: 'participant', to: '$m2', role: 'bride' },
    { op: 'create_entity', ref: '$found', type: 'event', name: 'The founding' },
    { op: 'set_fact', subject: '$found', property: 'date', value: { date: yearOf(Y - 120) } },
    { op: 'link', from: '$found', property: 'participant', to: '$m', role: 'founder' },
    { op: 'create_entity', ref: '$feast', type: 'event', name: 'A feast' },
    { op: 'link', from: '$feast', property: 'participant', to: '$m' },
    // Her own document, a document of her second life, and a page that mentions her.
    { op: 'create_document', ref: '$core', entity: '$m', name: 'Mehrana al-Khalid - Character Core' },
    { op: 'create_document', ref: '$life2', entity: '$m2', name: 'Mehrana II al-Khalid - Reign' },
    { op: 'insert_block', document: '$core', content: para(text('Mehrana al-Khalid was born in Ayull.')) },
    { op: 'create_document', ref: '$dcore', entity: '$d', name: 'Darius - Character Core' },
    {
      op: 'insert_block',
      ref: '$men',
      document: '$dcore',
      content: para(text('He married '), mention('$m2', 'Mehrana'), text('.')),
    },
    // Sorayya's page names her in words but does not link her.
    { op: 'create_document', ref: '$score', entity: '$s', name: 'Sorayya - Character Core' },
    {
      op: 'insert_block',
      ref: '$plain',
      document: '$score',
      content: para(text('Sorayya served Mehrana al-Azraq at court.')),
    },
  ]);
  // Typed links (structure the importer writes): Ayull depends on her; Darius's page relates to her second life's page.
  const id = (uid: string, table = 'entities') =>
    (w.db.prepare(`SELECT id FROM ${table} WHERE uid = ?`).get(uid) as { id: number }).id;
  const wikiId = (w.db.prepare('SELECT id FROM wikis').get() as { id: number }).id;
  const ins = w.db.prepare(
    'INSERT INTO links (wiki_id, from_entity, rel, to_entity, to_document) VALUES (?, ?, ?, ?, ?)',
  );
  ins.run(wikiId, id(refs.$ayull!), 'depends_on', id(refs.$m!), null);
  ins.run(wikiId, id(refs.$d!), 'related', id(refs.$m2!), id(refs.$life2!, 'documents'));
  return { w, refs };
}

describe('wiki_impact on an entity (amendment C)', () => {
  it('covers mentions, typed links, values and events of the entity, its documents and its incarnations', () => {
    const { w, refs } = world();
    const r = w.entityImpact(refs.$m!);
    expect(r.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'entity', uid: refs.$m2, rel: 'incarnation' }),
        expect.objectContaining({ kind: 'block', uid: refs.$men, rel: 'mention', on: refs.$m2 }),
        expect.objectContaining({ kind: 'fact', uid: refs.$spouse, rel: 'value', on: refs.$m2 }),
      ]),
    );
    expect(r.links.map((l) => [l.fromName, l.rel, l.target, l.toName]).sort()).toEqual([
      ['Ayull', 'depends_on', 'entity', 'Mehrana al-Khalid'],
      ['Darius', 'related', 'document', 'Mehrana II al-Khalid - Reign'],
    ]);
    expect(r.events.map((e) => [e.name, e.role]).sort()).toEqual([
      ['A feast', null],
      ['The founding', 'founder'],
      ['The wedding', 'bride'],
    ]);
    expect(r.covered.incarnations.map((l) => l.name)).toEqual(['Mehrana al-Khalid', 'Mehrana al-Azraq']);
    expect(r.covered.documents).toBe(2);
    expect(r.covered.statement).toMatch(
      /^Searched mentions, typed links, facts with it as their value, event participation/,
    );
    expect(r.covered.statement).toMatch(/1 mention, 2 typed links, 4 facts with it as their value, 3 events/);
  });

  it('lists unlinked name occurrences apart, never its own pages or blocks that already link it', () => {
    const { w, refs } = world();
    const r = w.entityImpact(refs.$m!);
    expect(r.unlinkedText.label).toBe('unlinked text');
    expect(r.unlinkedText.names).toEqual(expect.arrayContaining(['Mehrana al-Azraq', 'Mehrana al-Khalid']));
    expect(r.unlinkedText.blocks.map((b) => [b.block, b.entityName])).toEqual([[refs.$plain, 'Sorayya']]);
    // Nothing unlinked is counted among the references.
    expect(r.entries.some((e) => e.uid === refs.$plain)).toBe(false);
  });

  it('says what it covered even when nothing points at the entity', () => {
    const { w, refs } = world();
    const r = w.entityImpact(refs.$s!);
    // Only her own first life, which is structure, not a dependant.
    expect(r.entries.map((e) => e.rel)).toEqual(['incarnation']);
    expect(r.links).toEqual([]);
    expect(r.events).toEqual([]);
    expect(r.covered.statement).toMatch(
      /Searched .* pointing at Sorayya and its 1 document, to depth 3: 0 mentions/,
    );
    expect(r.covered.statement).toMatch(/Not covered: prose that refers to it by a pronoun/);
  });
});

describe('wiki_as_of lists the events it took part in (amendment E)', () => {
  it('within the asked date’s precision window, as events and not facts', () => {
    const { w, refs } = world();
    const year = w.asOf(WIKI, refs.$m!, yearOf(Y));
    expect(year.events.map((e) => [e.kind, e.name, e.role, e.via])).toEqual([
      ['event', 'The wedding', 'bride', refs.$m2],
    ]);
    expect(year.facts.some((f) => f.property === 'participant')).toBe(false);
    // A day outside the wedding's day: no event; the day of it: the wedding.
    expect(w.asOf(WIKI, refs.$m!, day(Y, 'feb', 4)).events).toEqual([]);
    expect(w.asOf(WIKI, refs.$m!, day(Y, 'feb', 3)).events.map((e) => e.name)).toEqual(['The wedding']);
    // The founding's year; an undated event is never listed.
    expect(w.asOf(WIKI, refs.$m!, yearOf(Y - 120)).events.map((e) => e.name)).toEqual(['The founding']);
  });
});
