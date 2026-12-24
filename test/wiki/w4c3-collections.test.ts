/**
 * W4c.3 (ADR 0124): collections through the store (src/wiki/collection-store.ts, src/wiki/collections.ts), on the
 * reader's fixture world with the live checks on: lists in the owner's order with notes, saved queries that follow the
 * reader's date, every change one owner revision, reverts (alone, together, of a revert, and refused when the
 * collection changed since), no canon checks. Nothing here touches a live system.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addToCollection,
  changeCollection,
  collectionsOf,
  deleteCollection,
  listCollections,
  makeCollection,
  readCollection,
} from '../../src/wiki/collections.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';

const W = 'arkona';
const owner = { author: 'owner' };
let svc: WikiService;
let x: ReaderWorld;

beforeEach(() => {
  let t = Date.UTC(2026, 11, 15);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(13), liveChecks: true });
  x = buildReaderWorld(svc, W);
});

const now = () => readDate(svc, W, undefined);
const read = (uid: string, asOf?: string) => readCollection(svc, W, uid, readDate(svc, W, asOf));
const uids = (uid: string, asOf?: string) => read(uid, asOf).members.map((m) => m.uid);
const errorOf = (f: () => unknown): WikiError => {
  try {
    f();
  } catch (e) {
    if (e instanceof WikiError) return e;
    throw e;
  }
  throw new Error('no error');
};

describe('a list', () => {
  it('is made by the owner in one revision, and read in the owner’s order with notes and header facts', () => {
    const made = makeCollection(svc, W, {
      title: 'Mehrana’s circle',
      description: 'Who stood near her.',
      list: [{ entity: x.tarek, note: 'Her shield' }, { entity: x.mehrana }],
    });
    expect(svc.revisionOf(W, made.revision).author).toBe('owner');
    expect(svc.revisionInWords(made.revision).changes).toEqual([
      'makes the collection “Mehrana’s circle”, a list of 2',
    ]);
    const c = read(made.collection!.uid);
    expect(c).toMatchObject({
      title: 'Mehrana’s circle',
      description: 'Who stood near her.',
      kind: 'list',
      total: 2,
    });
    expect(c.members.map((m) => [m.uid, m.note ?? null])).toEqual([
      [x.tarek, 'Her shield'],
      [x.mehrana, null],
    ]);
    // Each with the facts its header shows (Tarek's race is his first life's).
    expect(c.members[0]!.identity.map((f) => [f.label, f.value])).toContainEqual(['Race', 'Human']);
    expect(listCollections(svc, W).collections).toEqual([
      expect.objectContaining({ uid: made.collection!.uid, kind: 'list', count: 2, words: null }),
    ]);
  });

  it('is reordered, noted and added to; a change on an old version is refused, never overwritten', () => {
    const made = makeCollection(svc, W, { title: 'Places', list: [{ entity: x.arka }, { entity: x.city }] });
    const uid = made.collection!.uid;
    const v1 = made.collection!.version;
    const changed = changeCollection(svc, W, {
      collection: uid,
      version: v1,
      list: [{ entity: x.city, note: 'The capital' }, { entity: x.arka }],
    });
    expect(svc.revisionInWords(changed.revision).changes).toEqual([
      'changes the collection “Places”: reordered; notes on Ashar City',
    ]);
    expect(uids(uid)).toEqual([x.city, x.arka]);
    expect(read(uid).items[0]).toEqual({ entity: x.city, note: 'The capital' });
    // Someone holding the first version is refused, in words.
    const e = errorOf(() => changeCollection(svc, W, { collection: uid, version: v1, title: 'Old' }));
    expect(e.code).toBe('CONFLICT');
    expect(e.message).toMatch(/was changed while you had it open/);
    // Added at the end; a second time is said, not written.
    const added = addToCollection(svc, W, { collection: uid, entity: x.desert, note: 'Sand' });
    expect('revision' in added && svc.revisionOf(W, added.revision).author).toBe('owner');
    expect(uids(uid)).toEqual([x.city, x.arka, x.desert]);
    expect(addToCollection(svc, W, { collection: uid, entity: 'Salahad Desert' })).toEqual({
      already: true,
      message: 'Salahad Desert is already in “Places”.',
    });
    // An entity is listed once.
    expect(
      errorOf(() =>
        changeCollection(svc, W, {
          collection: uid,
          version: read(uid).version,
          list: [{ entity: x.arka }, { entity: x.arka }],
        }),
      ).message,
    ).toMatch(/twice/);
    // The lists an entity is in, for "Add to collection".
    expect(collectionsOf(svc, W, x.arka).lists).toEqual([
      expect.objectContaining({ uid, has: true, count: 3 }),
    ]);
    expect(collectionsOf(svc, W, x.mehrana).lists).toEqual([expect.objectContaining({ uid, has: false })]);
  });

  it('shows an entity merged since as the one it went into', () => {
    const dunes = svc.edit(W, owner, [{ op: 'create_entity', ref: '$d', type: 'place', name: 'Red Dunes' }])
      .refs.$d!;
    const made = makeCollection(svc, W, { title: 'Sands', list: [{ entity: dunes, note: 'East' }] });
    svc.edit(W, owner, [{ op: 'merge_entities', from: dunes, into: x.desert }]);
    const c = read(made.collection!.uid);
    expect(c.members).toEqual([expect.objectContaining({ uid: x.desert, note: 'East', listed: dunes })]);
  });
});

describe('a saved query', () => {
  // DASH-10 changed it on purpose: Mehrana's page at the present shows her second life, a djinn, so the humans are
  // Tarek alone now; in her first life (5A 890) she is one of them.
  it('is Browse’s filters, said in words, and follows the reader’s date, as each page reads it', () => {
    const made = makeCollection(svc, W, {
      title: 'Humans',
      query: { type: 'character', species: 'Human', hideStubs: false },
    });
    const uid = made.collection!.uid;
    expect(read(uid).words).toBe('Character · race Human');
    expect(uids(uid)).toEqual([x.tarek]);
    expect(uids(uid, '5A 890').sort()).toEqual([x.mehrana, x.tarek].sort());
    // Words in any name.
    const voss = makeCollection(svc, W, { title: 'Voss', query: { type: 'character', text: 'voss' } })
      .collection!.uid;
    expect(uids(voss)).toEqual([x.tarek]);
    expect(read(voss).words).toBe('Character · names with “voss”');
    // Members of Ashar: Mehrana's second life joins in 5A 912, so not before.
    const ashar = makeCollection(svc, W, { title: 'Ashar’s', query: { memberOf: x.ashar } }).collection!.uid;
    expect(read(ashar).words).toBe('Every type · member of Kingdom of Ashar');
    expect(uids(ashar, '5A 915')).toEqual([x.mehrana]);
    expect(uids(ashar, '5A 905')).toEqual([]);
  });

  it('changes its filters, or becomes a list', () => {
    const uid = makeCollection(svc, W, { title: 'Places', query: { type: 'place' } }).collection!.uid;
    // The world's live places (Salahad Wastes was merged into the Desert).
    expect(uids(uid).sort()).toEqual([x.arka, x.city, x.desert].sort());
    changeCollection(svc, W, { collection: uid, version: 1, query: { type: 'place', text: 'Salahad' } });
    expect(uids(uid)).toEqual([x.desert]);
    changeCollection(svc, W, { collection: uid, version: 2, list: [{ entity: x.city }] });
    expect(read(uid)).toMatchObject({ kind: 'list', query: null, total: 1 });
  });
});

describe('revisions, not canon', () => {
  it('writes no canon changes and raises no findings', () => {
    const before = svc.db.prepare('SELECT COUNT(*) AS n FROM findings').get();
    const made = makeCollection(svc, W, { title: 'Any', list: [{ entity: x.tarek }] });
    const id = svc.revisionOf(W, made.revision).id;
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM changes WHERE revision_id = ?').get(id)).toEqual({
      n: 0,
    });
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM findings').get()).toEqual(before);
  });

  it('reverts a make, a change and a delete; a revert of the revert does it again', () => {
    const made = makeCollection(svc, W, { title: 'Order', list: [{ entity: x.arka }, { entity: x.city }] });
    const uid = made.collection!.uid;
    const changed = changeCollection(svc, W, {
      collection: uid,
      version: 1,
      title: 'Order (by size)',
      list: [{ entity: x.city }, { entity: x.arka }],
    });
    const rv = svc.revert(W, changed.revision, owner);
    expect(read(uid)).toMatchObject({ title: 'Order', items: [{ entity: x.arka }, { entity: x.city }] });
    svc.revert(W, rv.revision, owner);
    expect(read(uid)).toMatchObject({
      title: 'Order (by size)',
      items: [{ entity: x.city }, { entity: x.arka }],
    });

    const gone = deleteCollection(svc, W, { collection: uid, version: read(uid).version });
    expect(gone.collection).toBeNull();
    expect(listCollections(svc, W).collections).toEqual([]);
    expect(errorOf(() => read(uid)).code).toBe('NOT_FOUND');
    svc.revert(W, gone.revision, owner);
    expect(read(uid).title).toBe('Order (by size)');
  });

  it('refuses a revert when the collection changed since, naming the later revision; together they revert', () => {
    const made = makeCollection(svc, W, { title: 'Pair', list: [{ entity: x.arka }] });
    const uid = made.collection!.uid;
    const later = addToCollection(svc, W, { collection: uid, entity: x.city });
    if (!('revision' in later)) throw new Error('not added');
    const e = errorOf(() => svc.revert(W, made.revision, owner));
    expect(e.code).toBe('CONFLICT');
    expect(e.message).toContain(later.revision);
    expect(read(uid).total).toBe(2);
    // Reverting both together undoes the later first: the collection is gone.
    svc.revertTogether(W, [made.revision, later.revision], owner);
    expect(listCollections(svc, W).collections).toEqual([]);
  });

  it('is open to an agent’s revision too (the tool asks it to act only when the owner asked)', () => {
    const r = svc.edit(W, { author: 'mcp:claude-desktop/writer' }, [
      { op: 'create_collection', ref: '$c', title: 'Battles', query: { type: 'event' } },
    ]);
    expect(read(r.refs.$c!).members.map((m) => m.uid)).toContain(x.battle);
    expect(now()).toBeTruthy();
  });
});
