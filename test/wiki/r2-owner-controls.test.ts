/**
 * R2.1 (ADR 0152): the owner's controls, on the store's side.
 *
 * - Document order: automatic (a Core document first, then A–Z ignoring case and accents, numbers naturally); manual
 *   (`order_documents`, exactly as given); new documents at the end only while manual; Sort A–Z; Revert; the version
 *   read refused plainly when stale; the same order in `WikiService.entity` (wiki_entity) and the reader's page.
 * - Renaming a document: `update_document` with its version; another document's name refused; the old address kept
 *   (the reader's `formerSlugs`); Revert.
 * - Deleting a document (retiring it with the version read), with the passages elsewhere that link into it.
 * - Deleting an entity, on the frozen map world (Tidegate: mentions, facts, a link, a collection, a timeline, map
 *   features, a map of it and an image depicting it): the preview's lists and words; plain text and send-to, each
 *   reverted exactly; the simple confirmation when nothing refers to it; a person with lives.
 * - The once-only pass returning every entity to automatic order.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { compareAutomatic, inDocumentOrder, isCoreName } from '../../src/wiki/document-order.js';
import { retireDocument } from '../../src/wiki/owner-facts.js';
import {
  deleteEntityOwner,
  entityDeletePreview,
  orderDocuments,
  passageLinksTo,
  renameDocument,
  STALE_WORDS,
} from '../../src/wiki/owner-pages.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import type { WikiService } from '../../src/wiki/service.js';
import { AUTOMATIC_DOCUMENT_ORDER, runUpgrades } from '../../src/wiki/upgrades.js';
import { freshWiki, WIKI, yearOf } from './helpers.js';
import { mapWorld } from './maps/map-world.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const OWNER = { author: 'owner' };

const names = (w: WikiService, e: string) => w.entity(WIKI, e).documents.map((d) => d.name);
const versions = (w: WikiService, e: string) =>
  Object.fromEntries(
    w.db
      .prepare<[string], { uid: string; version: number }>(
        'SELECT d.uid, d.version FROM documents d JOIN entities e ON e.id = d.entity_id WHERE e.uid = ? AND d.deleted = 0',
      )
      .all(e)
      .map((r) => [r.uid, r.version]),
  );
const withVersions = (w: WikiService, e: string, uids: readonly string[]) => {
  const v = versions(w, e);
  return uids.map((uid) => ({ uid, version: v[uid]! }));
};
const uidOf = (w: WikiService, e: string, name: string) =>
  w.entity(WIKI, e).documents.find((d) => d.name === name)!.uid;

function orderWorld() {
  const w = freshWiki(3);
  const docs = ['Book 10', 'book 2', 'Écrits', 'Appendix', 'Character Core', 'Polity Core', 'Hardcore Facts'];
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$z', type: 'place', name: 'Zhuang Hall' },
    ...docs.map((name) => ({ op: 'create_document' as const, entity: '$z', name })),
  ]);
  return { w, z: r.refs.$z! };
}

describe('document order: automatic', () => {
  it('knows a Core document', () => {
    expect(['Core', 'character core', 'Polity  Core', 'Character Core '].map(isCoreName)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(['Hardcore', 'Core Facts', 'Hardcore Facts'].map(isCoreName)).toEqual([false, false, false]);
  });

  it('puts Core documents first (A–Z among them), then A–Z ignoring case and accents, numbers naturally', () => {
    const { w, z } = orderWorld();
    expect(names(w, z)).toEqual([
      'Character Core',
      'Polity Core',
      'Appendix',
      'book 2',
      'Book 10',
      'Écrits',
      'Hardcore Facts',
    ]);
    expect(w.entity(WIKI, z).documentOrder).toBe('automatic');
    // The reader's page lists them the same way, each with its version and entity.
    const page = entityPage(w, WIKI, z, readDate(w, WIKI, '5A 931'));
    expect(page.documents.map((d) => d.name)).toEqual(names(w, z));
    expect(page.documentOrder).toEqual({ [z]: 'automatic' });
    expect(page.documents.every((d) => d.entity === z && d.version >= 1)).toBe(true);
  });

  it('sorts routing documents last and ties by id', () => {
    const rows = [
      { id: 3, name: 'Index', position: null, routing: true },
      { id: 2, name: 'Same', position: null },
      { id: 1, name: 'same', position: null },
    ];
    expect([...rows].sort(compareAutomatic).map((r) => r.id)).toEqual([1, 2, 3]);
    expect(inDocumentOrder(rows).map((r) => r.id)).toEqual([1, 2, 3]);
  });
});

describe('document order: manual, Sort A–Z and Revert', () => {
  it('keeps the owner’s order exactly; new documents go at the end; Sort A–Z returns to automatic', () => {
    const { w, z } = orderWorld();
    const wanted = [
      'Hardcore Facts',
      'Appendix',
      'Character Core',
      'Book 10',
      'book 2',
      'Écrits',
      'Polity Core',
    ];
    const r = orderDocuments(w, WIKI, {
      entity: z,
      documents: withVersions(
        w,
        z,
        wanted.map((n) => uidOf(w, z, n)),
      ),
    });
    expect(r.message).toMatch(/Revert/);
    expect(names(w, z)).toEqual(wanted);
    expect(w.entity(WIKI, z).documentOrder).toBe('manual');

    // A new document goes at the end while the order is manual.
    w.edit(WIKI, OWNER, [{ op: 'create_document', entity: z, name: 'Aardvark Notes' }]);
    expect(names(w, z).at(-1)).toBe('Aardvark Notes');

    // Sort A–Z: automatic again, and a new document takes its place in it.
    const sorted = orderDocuments(w, WIKI, { entity: z, automatic: true });
    expect(w.entity(WIKI, z).documentOrder).toBe('automatic');
    expect(names(w, z).slice(0, 3)).toEqual(['Character Core', 'Polity Core', 'Aardvark Notes']);
    w.edit(WIKI, OWNER, [{ op: 'create_document', entity: z, name: 'Zeal' }]);
    expect(names(w, z).at(-1)).toBe('Zeal');
    expect(names(w, z)).toContain('Aardvark Notes');

    // Revert of Sort A–Z puts the manual order back (Zeal, made since, has no position: after them).
    w.revert(WIKI, sorted.revision, OWNER);
    expect(w.entity(WIKI, z).documentOrder).toBe('manual');
    expect(names(w, z)).toEqual([...wanted, 'Aardvark Notes', 'Zeal']);
  });

  it('refuses a stale version plainly, and an order that leaves a document out', () => {
    const { w, z } = orderWorld();
    const docs = withVersions(
      w,
      z,
      w.entity(WIKI, z).documents.map((d) => d.uid),
    ).reverse();
    w.edit(WIKI, OWNER, [{ op: 'update_document', document: docs[0]!.uid, scope: ['Elsewhere'] }]);
    expect(() => orderDocuments(w, WIKI, { entity: z, documents: docs })).toThrow(STALE_WORDS);
    expect(() =>
      orderDocuments(w, WIKI, {
        entity: z,
        documents: withVersions(
          w,
          z,
          docs.slice(1).map((d) => d.uid),
        ),
      }),
    ).toThrow(/Name every document/);
    expect(() => orderDocuments(w, WIKI, { entity: z, automatic: true })).toThrow(
      /already in automatic order/,
    );
  });

  it('orders a person’s documents and each life’s apart, and moves documents arriving at the end', () => {
    const w = freshWiki(5);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Tamamo', firstLife: '$l1' },
      { op: 'create_document', ref: '$a', entity: '$p', name: 'Zither' },
      { op: 'create_document', ref: '$b', entity: '$p', name: 'Character Core' },
      { op: 'create_document', ref: '$c', entity: '$l1', name: 'Youth' },
      { op: 'create_document', ref: '$d', entity: '$l1', name: 'Exile' },
      { op: 'create_entity', ref: '$o', type: 'place', name: 'Elsewhere' },
      { op: 'create_document', ref: '$e', entity: '$o', name: 'Moved' },
    ]).refs as Record<string, string>;
    const page = entityPage(w, WIKI, r.$p!, readDate(w, WIKI, '5A 931'), { onPerson: true });
    expect(page.documents.map((d) => d.name)).toEqual(['Exile', 'Youth', 'Character Core', 'Zither']);
    expect(page.documentOrder).toEqual({ [r.$p!]: 'automatic', [r.$l1!]: 'automatic' });
    orderDocuments(w, WIKI, { entity: r.$l1!, documents: withVersions(w, r.$l1!, [r.$c!, r.$d!]) });
    const after = entityPage(w, WIKI, r.$p!, readDate(w, WIKI, '5A 931'), { onPerson: true });
    expect(after.documents.map((d) => d.name)).toEqual(['Youth', 'Exile', 'Character Core', 'Zither']);
    expect(after.documentOrder[r.$l1!]).toBe('manual');
    // A document moved to the life goes at its end (manual); to the person, it takes its automatic place.
    w.edit(WIKI, OWNER, [{ op: 'rehome_document', document: r.$e!, to: r.$l1! }]);
    expect(names(w, r.$l1!)).toEqual(['Youth', 'Exile', 'Moved']);
  });
});

describe('renaming a document', () => {
  it('renames with the version read, keeps the old address, refuses a name taken, and reverts', () => {
    const { w, z } = orderWorld();
    const doc = uidOf(w, z, 'Book 10');
    const v = versions(w, z)[doc]!;
    expect(() => renameDocument(w, WIKI, { document: doc, version: v, name: 'APPENDIX' })).toThrow(
      /already has a document called “Appendix”/,
    );
    const r = renameDocument(w, WIKI, { document: doc, version: v, name: 'Book Ten' });
    expect(r.name).toBe('Book Ten');
    expect(names(w, z)).toContain('Book Ten');
    const page = entityPage(w, WIKI, z, readDate(w, WIKI, '5A 931'));
    expect(page.documents.find((d) => d.uid === doc)).toMatchObject({
      slug: 'book-ten',
      formerSlugs: ['book-10'],
    });
    // The version read is now stale.
    expect(() => renameDocument(w, WIKI, { document: doc, version: v, name: 'Book Eleven' })).toThrow(
      STALE_WORDS,
    );
    w.revert(WIKI, r.revision, OWNER);
    expect(names(w, z)).toContain('Book 10');
  });
});

describe('deleting a document', () => {
  it('lists the passages elsewhere that link into it, retires it with the version read, and reverts', () => {
    const w = freshWiki(7);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$a', type: 'place', name: 'Arka' },
      { op: 'create_document', ref: '$d', entity: '$a', name: 'Lore' },
      { op: 'insert_block', ref: '$b', document: '$d', content: p(t('The old lore.')) },
      { op: 'create_document', ref: '$o', entity: '$a', name: 'Other' },
    ]).refs as Record<string, string>;
    w.edit(WIKI, OWNER, [
      {
        op: 'insert_block',
        document: r.$o!,
        content: p({ type: 'text', text: 'See the lore', href: `/ui/w/arka/lore#${r.$b}` }, t(' and '), {
          type: 'text',
          text: 'again',
          href: `#${r.$b}`,
        }),
      },
    ]);
    expect(passageLinksTo(w, WIKI, r.$d!)).toEqual([
      { document: { uid: r.$o, name: 'Other' }, entity: { uid: r.$a, name: 'Arka' }, links: 2 },
    ]);
    const v = versions(w, r.$a!)[r.$d!]!;
    const x = retireDocument(w, WIKI, { document: r.$d!, version: v });
    expect(names(w, r.$a!)).toEqual(['Other']);
    w.revert(WIKI, x.revision, OWNER);
    expect(names(w, r.$a!)).toEqual(['Lore', 'Other']);
  });
});

// ------------------------------------------------------------------------------------------------ deleting an entity

const TABLES: Record<string, string> = {
  entities: 'SELECT uid, type_key, display_name, slug, person_id, deleted FROM entities ORDER BY id',
  facts:
    'SELECT uid, subject_id, property, value_kind, value_entity, value_text, side_entity, deleted FROM facts ORDER BY id',
  documents: 'SELECT uid, entity_id, name, position, deleted FROM documents ORDER BY id',
  blocks: 'SELECT uid, document_id, position, content, deleted FROM blocks ORDER BY id',
  refs: 'SELECT * FROM refs ORDER BY from_kind, from_id, to_kind, to_id, rel',
  links: 'SELECT * FROM links ORDER BY 1, 2, 3, 4',
  tags: 'SELECT * FROM tags ORDER BY 1, 2, 3',
  collections: 'SELECT uid, items, deleted FROM collections ORDER BY id',
  timelines: 'SELECT uid, lanes, deleted FROM timelines ORDER BY id',
  mapPlaces: 'SELECT map_id, place_id FROM map_places ORDER BY map_id, place_id',
  maps: 'SELECT entity_id, state, deleted FROM maps ORDER BY entity_id',
  features: 'SELECT uid, entity_id, state, deleted FROM map_features ORDER BY id',
  points: 'SELECT uid, entity_id, state FROM points ORDER BY id',
  addresses: 'SELECT * FROM addresses ORDER BY 1, 2',
};
const dump = (w: WikiService) =>
  Object.fromEntries(Object.entries(TABLES).map(([k, sql]) => [k, w.db.prepare(sql).all()]));

/** The frozen map world with more pointing at Tidegate. */
function tidegate() {
  const { svc: w } = mapWorld();
  const e = (name: string) =>
    w.db
      .prepare<[string], { uid: string }>('SELECT uid FROM entities WHERE display_name = ? AND deleted = 0')
      .get(name)!.uid;
  const x = {
    map: e('Ranalore - Map'),
    tidegate: e('Tidegate'),
    ranalore: e('Ranalore'),
    ashar: e('Kingdom of Ashar'),
    image: e('Image a116dce3b2e8'),
  };
  const doc = (entity: string, name: string) =>
    w.entity(WIKI, entity).documents.find((d) => d.name === name)!.uid;
  w.edit(WIKI, OWNER, [
    {
      op: 'insert_block',
      document: doc(x.ranalore, 'Continent Reference'),
      content: p(t('Ships put in at '), m(x.tidegate, 'Tidegate'), t(' and at '), m(x.tidegate, 'the port')),
    },
    {
      op: 'insert_block',
      document: doc(x.ranalore, 'Continent Reference'),
      content: p(t('Fog lay over '), {
        type: 'mention',
        entity: x.tidegate,
        words: 'Tidegate',
        marks: ['bold'],
      }),
    },
    {
      op: 'insert_block',
      document: doc(x.ashar, 'Polity Reference'),
      content: p(t('The crown taxed '), m(x.tidegate, 'Tidegate'), t('.')),
    },
    { op: 'change_map', map: x.map, places: [x.tidegate, x.ranalore] },
    { op: 'link', from: x.ranalore, property: 'contained_in', to: x.tidegate },
    { op: 'set_fact', subject: x.image, property: 'depicts', value: { entity: x.tidegate } },
    { op: 'set_link', from: x.ranalore, rel: 'related', to: x.tidegate },
    { op: 'create_collection', title: 'Ports', list: [{ entity: x.tidegate }, { entity: x.ranalore }] },
    { op: 'create_timeline', title: 'The coast', lanes: [{ kind: 'entity', entity: x.tidegate }] },
  ]);
  return { w, x };
}

describe('deleting an entity', () => {
  it('previews what goes with it and what refers to it, grouped, with the words for each choice', () => {
    const { w, x } = tidegate();
    const pv = entityDeletePreview(w, WIKI, x.tidegate);
    expect(pv.goes.documents.map((d) => d.name)).toEqual(['Settlement']);
    expect(pv.goes.names).toContain('Tidegate');
    expect(pv.referred).toBe(true);
    expect(pv.refers.mentions.map((r) => [r.document.name, r.count]).sort()).toEqual([
      ['Continent Reference', 3],
      ['Polity Reference', 1],
    ]);
    expect(pv.refers.facts).toContainEqual({
      subject: { uid: x.ranalore, name: 'Ranalore' },
      property: 'contained_in',
      count: 1,
    });
    expect(pv.refers.images.map((i) => i.uid)).toEqual([x.image]);
    expect(pv.refers.links.map((l) => l.from.name)).toEqual(['Ranalore']);
    expect(pv.refers.collections.map((c) => c.name)).toEqual(['Ports']);
    expect(pv.refers.timelines.map((c) => c.name)).toEqual(['The coast']);
    expect(pv.refers.features.map((f) => f.name).sort()).toEqual(['Port', 'Tidegate']);
    expect(pv.refers.maps.map((m) => m.name).sort()).toEqual(['Ranalore - Map', 'Ranalore - Map — Tidegate']);
    expect(pv.words.plain).toMatch(
      /^Deletes Tidegate with its 1 document; 4 mentions in 2 documents become plain text/,
    );
    expect(pv.words.send).toMatch(/are sent to the entity you choose\.$/);
  });

  it('keeps the words as plain text, in one revision, and Revert restores everything exactly', () => {
    const { w, x } = tidegate();
    const before = dump(w);
    const v = w.store.entity(x.tidegate).version;
    expect(() => deleteEntityOwner(w, WIKI, { entity: x.tidegate, version: v })).toThrow(/choose whether/);
    const r = deleteEntityOwner(w, WIKI, { entity: x.tidegate, version: v, references: 'plain' });
    expect(r.words).toMatch(/become plain text/);
    // The mentions are its words, unlinked, their marks kept.
    const texts = w.db
      .prepare<[], { content: string }>(
        "SELECT content FROM blocks WHERE deleted = 0 AND content LIKE '%Tidegate%'",
      )
      .all()
      .map((b) => b.content);
    expect(texts.some((c) => c.includes('"mention"') && c.includes(x.tidegate))).toBe(false);
    expect(texts.some((c) => c.includes('"text":"Tidegate","marks":["bold"]'))).toBe(true);
    const after = dump(w);
    expect(w.store.entity(x.tidegate).deleted).toBe(1);
    expect(
      w.db
        .prepare("SELECT json_extract(state,'$.places') AS places FROM maps WHERE entity_id=?")
        .get(w.store.entity(x.map).id),
    ).toEqual({ places: JSON.stringify([x.ranalore]) });
    expect(JSON.stringify(after.collections)).not.toContain(x.tidegate);
    expect(after.timelines!.every((t) => (t as { deleted: number }).deleted === 1)).toBe(true);
    expect(
      (after.features as { entity_id: number | null }[]).some(
        (f) => f.entity_id === w.store.entity(x.tidegate).id,
      ),
    ).toBe(false);
    // One revision, then Revert: every record as it was.
    const back = w.revert(WIKI, r.revision, OWNER);
    expect(back.revert?.questions ?? []).toEqual([]);
    expect(dump(w)).toEqual(before);
  });

  it('sends what refers to it to another entity, and Revert restores everything exactly', () => {
    const { w, x } = tidegate();
    const before = dump(w);
    const pv = entityDeletePreview(w, WIKI, x.tidegate, x.ranalore);
    expect(pv.words.send).toMatch(/are sent to Ranalore\.$/);
    const r = deleteEntityOwner(w, WIKI, {
      entity: x.tidegate,
      version: w.store.entity(x.tidegate).version,
      references: 'send',
      to: x.ranalore,
    });
    expect(
      w.db.prepare('SELECT map_id FROM map_places WHERE place_id=?').all(w.store.entity(x.ranalore).id),
    ).toHaveLength(2);
    expect(w.entity(WIKI, x.tidegate).uid).toBe(x.ranalore);
    expect(w.entity(WIKI, x.ranalore).documents.map((d) => d.name)).not.toContain('Settlement');
    w.revert(WIKI, r.revision, OWNER);
    expect(dump(w)).toEqual(before);
  });

  it('simply confirms when nothing refers to it, and refuses a stale version plainly', () => {
    const w = freshWiki(9);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$c', type: 'place', name: 'Ahd al-Shuala' },
    ]).refs;
    const pv = entityDeletePreview(w, WIKI, r.$c!);
    expect(pv.referred).toBe(false);
    expect(pv.words.simple).toBe('Deletes Ahd al-Shuala. Nothing refers to it.');
    const v = w.store.entity(r.$c!).version;
    w.edit(WIKI, OWNER, [
      { op: 'rename_entity', entity: r.$c!, name: 'Covenant of the Flame', start: yearOf(900) },
    ]);
    expect(() => deleteEntityOwner(w, WIKI, { entity: r.$c!, version: v })).toThrow(STALE_WORDS);
    const x = deleteEntityOwner(w, WIKI, { entity: r.$c!, version: w.store.entity(r.$c!).version });
    expect(w.store.entity(r.$c!).deleted).toBe(1);
    w.revert(WIKI, x.revision, OWNER);
    expect(w.store.entity(r.$c!).deleted).toBe(0);
  });

  it('deletes a person with their lives and documents (plain text), and reverts', () => {
    const w = freshWiki(11);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Tamamo', firstLife: '$l1' },
      { op: 'create_document', ref: '$d', entity: '$l1', name: 'Youth' },
      { op: 'create_entity', ref: '$o', type: 'place', name: 'Kyo' },
      { op: 'create_document', ref: '$k', entity: '$o', name: 'Kyo' },
    ]).refs as Record<string, string>;
    w.edit(WIKI, OWNER, [
      { op: 'insert_block', document: r.$k!, content: p(m(r.$l1!, 'Tamamo'), t(' slept.')) },
    ]);
    const before = dump(w);
    const pv = entityDeletePreview(w, WIKI, r.$p!);
    expect(pv.goes.lives.map((l) => l.uid)).toEqual([r.$l1]);
    expect(pv.goes.documents.map((d) => d.name)).toEqual(['Youth']);
    expect(pv.lifeReferences).toBe(1);
    expect(() =>
      deleteEntityOwner(w, WIKI, {
        entity: r.$p!,
        version: w.store.entity(r.$p!).version,
        references: 'send',
        to: r.$o!,
      }),
    ).toThrow(/lives/);
    const x = deleteEntityOwner(w, WIKI, {
      entity: r.$p!,
      version: w.store.entity(r.$p!).version,
      references: 'plain',
    });
    expect(w.store.entity(r.$l1!).deleted).toBe(1);
    w.revert(WIKI, x.revision, OWNER);
    expect(dump(w)).toEqual(before);
  });
});

describe('the once-only pass', () => {
  it('returns entities with stored positions to automatic order, in one revision, and logs its counts', () => {
    const { w, z } = orderWorld();
    w.db
      .prepare('UPDATE documents SET position = id WHERE entity_id = (SELECT id FROM entities WHERE uid = ?)')
      .run(z);
    expect(w.entity(WIKI, z).documentOrder).toBe('manual');
    const [run] = runUpgrades(w, [AUTOMATIC_DOCUMENT_ORDER]);
    expect(run?.counts).toMatchObject({ entities: 1, documents: 7, cleared: 1 });
    expect(w.entity(WIKI, z).documentOrder).toBe('automatic');
    expect(runUpgrades(w, [AUTOMATIC_DOCUMENT_ORDER])).toEqual([]);
  });
});
