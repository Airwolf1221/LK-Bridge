/**
 * W4c.2 (ADR 0123): the owner's facts in place, and new pages, through the store (src/wiki/owner-facts.ts), on the
 * reader's fixture world (test/wiki/reader-world.ts) with the live checks on. Nothing here touches a live system.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import {
  changeLink,
  factForm,
  FactConflictError,
  fieldsFor,
  formDate,
  newDocument,
  newEntity,
  readDateInput,
  renameEntity,
  saveFacts,
  vocabularyOf,
  type DateInput,
} from '../../src/wiki/owner-facts.js';
import { editorDocument } from '../../src/wiki/owner-edit.js';
import { entityPage, questionsTab, readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;

beforeEach(() => {
  let t = Date.UTC(2026, 11, 15);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(11), liveChecks: true });
  x = buildReaderWorld(svc, W);
});

/** A fact of an entity by its field (the first, by id). */
const factOf = (entity: string, property: string): string =>
  svc.db
    .prepare<[string, string], { uid: string }>(
      `SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id LIMIT 1`,
    )
    .get(entity, property)!.uid;

const authorOf = (rev: string) => svc.revisionOf(W, rev).author;

/** A person's first life. */
const lifeOf = (person: string): string =>
  svc.db
    .prepare<[string], { uid: string }>(
      'SELECT l.uid FROM entities l JOIN entities p ON p.id = l.person_id WHERE p.uid = ? ORDER BY l.ordinal LIMIT 1',
    )
    .get(person)!.uid;

describe('dates in a form', () => {
  it('reads every precision and says it back in the calendar’s words', () => {
    const say = (input: DateInput) => readDateInput(svc, W, input).words;
    expect(say({ kind: 'point', text: '5A 910' })).toBe('5A 910');
    expect(say({ kind: 'point', text: 'Isar 5A 910' })).toBe('Isar 5A 910');
    expect(say({ kind: 'approximate', text: '5A 910', amount: 2, unit: 'years' })).toBe(
      'c. 5A 910 (± 2 years)',
    );
    expect(say({ kind: 'bounded', from: '5A 900', to: '5A 910' })).toBe('between 5A 900 and 5A 910');
    expect(say({ kind: 'event', event: 'Battle of Red Ford' })).toBe('at Battle of Red Ford');
    expect(say({ kind: 'relative', after: ['Coronation of Ashar'], before: ['Battle of Red Ford'] })).toBe(
      'after Coronation of Ashar, before Battle of Red Ford',
    );
    expect(say({ kind: 'unknown' })).toBe('unknown');
    expect(say({ kind: 'unknown', by: '5A 931' })).toBe('unknown (by 5A 931)');
  });

  it('refuses in words what it cannot read', () => {
    const refused = (input: DateInput) => {
      try {
        readDateInput(svc, W, input);
      } catch (e) {
        return (e as Error).message;
      }
      return null;
    };
    expect(refused({ kind: 'point', text: 'the spring after the flood' })).toMatch(
      /^I can’t read “the spring after the flood” as a date\. Try a year such as “5A 910”/,
    );
    expect(refused({ kind: 'point', text: '' })).toMatch(/^Give a date\./);
    expect(refused({ kind: 'event', event: 'Kingdom of Ashar' })).toBe(
      'Kingdom of Ashar is a polity, not an event: a date can be tied only to an event.',
    );
    expect(refused({ kind: 'bounded', from: '5A 920', to: '5A 910' })).toMatch(
      /^The earliest \(5A 920\) is after/,
    );
    expect(refused({ kind: 'relative' })).toBe('Choose at least one event it comes after or before.');
  });

  it('shows a stored date as a form input that reads back to the same date', () => {
    const inputs: DateInput[] = [
      { kind: 'point', text: 'Isar 3rd, 5A 910' },
      { kind: 'point', text: 'Isar 5A 910' },
      { kind: 'point', text: '5A 910' },
      { kind: 'approximate', text: 'Isar 5A 910', amount: 10, unit: 'days' },
      { kind: 'bounded', from: '5A 900', to: 'Isar 5A 910' },
      { kind: 'event', event: x.battle },
      { kind: 'relative', after: [x.coronation] },
      { kind: 'unknown', by: '5A 931' },
    ];
    for (const i of inputs) {
      const d = readDateInput(svc, W, i).date;
      const shown = formDate(svc, W, d);
      expect(readDateInput(svc, W, shown.input).date).toEqual(d);
    }
    expect(formDate(svc, W, { kind: 'event', event: x.battle }).events).toEqual([
      { uid: x.battle, name: 'Battle of Red Ford' },
    ]);
  });
});

describe('a fact’s form', () => {
  it('shows its level, field, value, canon status with its sources, and the levels it can move to', () => {
    const f = factForm(svc, W, factOf(x.life2, 'species'));
    expect(f.subject).toMatchObject({ uid: x.life2, kind: 'life', name: 'Mehrana' });
    expect(f.levels.map((l) => l.kind)).toEqual(['person', 'life', 'life']);
    expect(f.field).toMatchObject({
      key: 'species',
      label: 'Race',
      kind: 'text',
      vocabulary: true,
      level: 'incarnation',
    });
    expect(f.value).toEqual({ text: 'Djinn' });
    expect(f.status).toBe('deduction');
    expect(f.sources).toEqual([
      { fact: factOf(x.life1, 'species'), words: 'Mehrana al-Khalid’s race: Human' },
    ]);
    expect(f.words).toBe('Mehrana’s race: Djinn');
  });

  it('lists an entity’s fields, and a vocabulary’s values in use, most used first', () => {
    const fs = fieldsFor(svc, W, 'Tarek Voss');
    expect(fs.entity).toMatchObject({ uid: x.tarek, type: 'character' });
    expect(fs.fields.map((f) => f.key)).toContain('species');
    expect(fs.fields[0]).toMatchObject({ key: 'name', kind: 'name' });
    expect(vocabularyOf(svc, W, 'species')).toEqual([
      { value: 'Human', uses: 2 },
      { value: 'Djinn', uses: 1 },
    ]);
    expect(vocabularyOf(svc, W, 'species', 'dj')).toEqual([{ value: 'Djinn', uses: 1 }]);
  });
});

describe('saving facts', () => {
  it('saves a changed value and period as one owner revision, which reverts', () => {
    const fact = factOf(x.life2, 'culture');
    const before = factForm(svc, W, fact);
    const r = saveFacts(svc, W, {
      changes: [
        {
          fact,
          version: before.version,
          value: { text: 'Ashari' },
          start: { kind: 'event', event: 'Battle of Red Ford' },
        },
      ],
    });
    expect(authorOf(r.revision)).toBe('owner');
    expect(r.message).toMatch(/^Saved as r_/);
    const after = factForm(svc, W, fact);
    expect(after.value).toEqual({ text: 'Ashari' });
    expect(after.start?.words).toBe('at Battle of Red Ford');
    svc.revert(W, r.revision, { author: 'owner' });
    expect(factForm(svc, W, fact).value).toEqual({ text: 'Mehrani' });
  });

  it('takes a vocabulary’s new value as it is (suggested, never refused)', () => {
    const fact = factOf(lifeOf(x.tarek), 'species');
    saveFacts(svc, W, { changes: [{ fact, value: { text: 'Ifrit' } }] });
    expect(factForm(svc, W, fact).value).toEqual({ text: 'Ifrit' });
    expect(vocabularyOf(svc, W, 'species').map((v) => v.value)).toContain('Ifrit');
  });

  it('gives a new fact only the period the owner gave, never the reader’s date', () => {
    const r = saveFacts(svc, W, {
      changes: [{ subject: x.life2, property: 'title', value: { text: 'Keeper of the Well' } }],
    });
    const f = factForm(svc, W, r.made[0]!);
    expect(f.start).toBeNull();
    expect(f.end).toBeNull();
    expect(f.subject.uid).toBe(x.life2);
  });

  it('asks a deduction for its sources, and an unresolved fact for its point, in words (W4c.6: a point, not a question)', () => {
    const fact = factOf(x.life2, 'culture');
    expect(() => saveFacts(svc, W, { changes: [{ fact, status: 'deduction', sources: [] }] })).toThrow(
      'A necessary deduction cites the facts it follows from: choose at least one.',
    );
    expect(() => saveFacts(svc, W, { changes: [{ fact, status: 'unresolved' }] })).toThrow(
      'Say what is not established: an explicitly unresolved fact cites an unresolved point (choose one, or record a new one).',
    );
    saveFacts(svc, W, {
      changes: [{ fact, status: 'deduction', sources: [factOf(x.life1, 'culture')] }],
    });
    expect(factForm(svc, W, fact).status).toBe('deduction');
    const openBefore = svc.questions(W).total;
    saveFacts(svc, W, {
      changes: [
        { fact, status: 'unresolved', pointText: 'Whether she kept the Mehrani naming in her second life.' },
      ],
    });
    const f = factForm(svc, W, fact);
    expect(f.status).toBe('unresolved');
    expect(f.point).toMatchObject({
      text: 'Whether she kept the Mehrani naming in her second life.',
      open: true,
    });
    // A point, on the entity's Unresolved tab; no question for the owner.
    const tab = questionsTab(svc, W, x.mehrana);
    expect(tab.points.map((p) => p.text)).toContain(
      'Whether she kept the Mehrani naming in her second life.',
    );
    expect(tab.questions.map((q) => q.text)).not.toContain(
      'Whether she kept the Mehrani naming in her second life.',
    );
    expect(svc.questions(W).total).toBe(openBefore);
    // Another unresolved fact may cite the same point: the form offers the open points of its levels.
    const other = factOf(x.life1, 'culture');
    expect(factForm(svc, W, other).points.map((p) => p.uid)).toContain(f.point!.uid);
    saveFacts(svc, W, { changes: [{ fact: other, status: 'unresolved', point: f.point!.uid }] });
    expect(factForm(svc, W, other).point?.uid).toBe(f.point!.uid);
  });

  it('moves a fact to another life (retracted where it was, made where it belongs)', () => {
    const fact = factOf(x.life2, 'culture');
    const r = saveFacts(svc, W, { changes: [{ fact, subject: x.life1, value: { text: 'Ashari' } }] });
    expect(() => factForm(svc, W, fact)).toThrow(/retracted/);
    const moved = factForm(svc, W, r.made[0]!);
    expect(moved.subject.uid).toBe(x.life1);
    expect(moved.value).toEqual({ text: 'Ashari' });
    // A person-level move of a life's field is refused by the store, in words.
    expect(() => saveFacts(svc, W, { changes: [{ fact: r.made[0]!, subject: x.mehrana }] })).toThrow(
      /belongs to one incarnation/,
    );
  });

  it('retracts a fact', () => {
    const fact = factOf(x.life2, 'culture');
    const r = saveFacts(svc, W, { changes: [{ fact, retract: true }] });
    expect(authorOf(r.revision)).toBe('owner');
    expect(() => factForm(svc, W, fact)).toThrow(/retracted/);
  });

  it('refuses a save over a fact someone else changed since the form opened it, saying what it says now', () => {
    const fact = factOf(x.life2, 'culture');
    const opened = factForm(svc, W, fact);
    svc.edit(W, { author: 'mcp:test/agent' }, [{ op: 'set_fact', fact, value: { text: 'Qoreshi' } }]);
    let err: unknown;
    try {
      saveFacts(svc, W, { changes: [{ fact, version: opened.version, value: { text: 'Ashari' } }] });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(FactConflictError);
    expect((err as FactConflictError).conflicts).toEqual([
      { fact, now: 'Mehrana’s cultural belonging: Qoreshi', by: 'mcp:test/agent' },
    ]);
    expect(factForm(svc, W, fact).value).toEqual({ text: 'Qoreshi' });
    // Saved again against what it says now: the owner's goes in.
    saveFacts(svc, W, {
      changes: [{ fact, version: factForm(svc, W, fact).version, value: { text: 'Ashari' } }],
    });
    expect(factForm(svc, W, fact).value).toEqual({ text: 'Ashari' });
  });

  it('flags prose that the changed fact now contradicts, as for agents', () => {
    // A passage saying what Tarek is; then the owner changes his race.
    newDocument(svc, W, { entity: x.tarek, name: 'Notes' });
    const notes = svc.db
      .prepare<[string], { uid: string }>(
        "SELECT d.uid FROM documents d JOIN entities e ON e.id = d.entity_id WHERE e.uid = ? AND d.name = 'Notes'",
      )
      .get(x.tarek)!.uid;
    const b = editorDocument(svc, W, notes).blocks[0]!;
    svc.edit(W, { author: 'owner' }, [
      {
        op: 'edit_block',
        block: b.uid,
        content: {
          type: 'paragraph',
          content: [
            { type: 'mention', entity: x.tarek, words: 'Tarek' },
            { type: 'text', text: ' is Human.' },
          ],
        },
      },
    ]);
    const fact = factOf(lifeOf(x.tarek), 'species');
    const r = saveFacts(svc, W, { changes: [{ fact, value: { text: 'Djinn' } }] });
    expect(r.findings.filter((f) => f.kind === 'prose').map((f) => f.text)).toEqual([
      expect.stringMatching(/Human/),
    ]);
    expect(r.message).toMatch(/the checks found \d+ things? to look at/);
  });
});

describe('renaming, links, new entities and documents', () => {
  it('renames from a date; the earlier name stays, and so do the words written with it', () => {
    const r = renameEntity(svc, W, {
      entity: x.tarek,
      name: 'Tarek the Red',
      from: { kind: 'point', text: '5A 925' },
    });
    expect(authorOf(r.revision)).toBe('owner');
    const page = entityPage(svc, W, x.tarek, readDate(svc, W, undefined));
    expect(page.name.name).toBe('Tarek the Red');
    expect(page.names.map((n) => n.name)).toEqual(['Tarek Voss', 'Tarek the Red']);
    expect(page.names.every((n) => n.fact?.startsWith('f_'))).toBe(true);
    const bio = editorDocument(svc, W, x.biography);
    expect(JSON.stringify(bio.blocks)).toContain('"words":"Tarek"');
  });

  it('adds and removes a sidebar link, each a revision that reverts', () => {
    const at = readDate(svc, W, undefined);
    const r = changeLink(svc, W, { entity: x.tarek, rel: 'related', to: 'Kingdom of Ashar' });
    expect(authorOf(r.revision)).toBe('owner');
    const links = () =>
      entityPage(svc, W, x.tarek, at).sidebar.links.filter((l) => l.direction === 'outgoing');
    expect(links()).toEqual([
      expect.objectContaining({
        rel: 'Related',
        name: 'Kingdom of Ashar',
        link: { rel: 'related', to: x.ashar },
      }),
    ]);
    svc.revert(W, r.revision, { author: 'owner' });
    expect(links()).toEqual([]);
    changeLink(svc, W, { entity: x.tarek, rel: 'depends_on', to: x.ashar });
    changeLink(svc, W, { entity: x.tarek, rel: 'depends_on', to: x.ashar, remove: true });
    expect(links()).toEqual([]);
  });

  it('records a link by its key, so reverts never touch another link that took its freed id', () => {
    // Links as the table holds them (outgoing from Tarek, by target), with their ids.
    const rows = () =>
      svc.db
        .prepare<[string], { id: number; to: string; rel: string }>(
          `SELECT l.id, t.uid AS "to", l.rel FROM links l JOIN entities f ON f.id = l.from_entity
             JOIN entities t ON t.id = l.to_entity WHERE f.uid = ? ORDER BY l.id`,
        )
        .all(x.tarek);
    const addA = changeLink(svc, W, { entity: x.tarek, rel: 'related', to: x.ashar });
    const idA = rows().find((l) => l.to === x.ashar)!.id;
    const removeA = changeLink(svc, W, { entity: x.tarek, rel: 'related', to: x.ashar, remove: true });
    changeLink(svc, W, { entity: x.tarek, rel: 'related', to: x.desert });
    // The case this guards: A had the highest id, so B, added after A was removed, took A's freed id.
    expect(rows()).toEqual([{ id: idA, to: x.desert, rel: 'related' }]);

    // Reverting the add of A: A is already gone, so nothing is deleted; B survives.
    svc.revert(W, addA.revision, { author: 'owner' });
    expect(rows()).toEqual([{ id: idA, to: x.desert, rel: 'related' }]);

    // Reverting the removal of A: A comes back once (with an id of SQLite's choosing), and B is untouched.
    svc.revert(W, removeA.revision, { author: 'owner' });
    const now = rows();
    expect(now.filter((l) => l.to === x.ashar)).toHaveLength(1);
    expect(now.filter((l) => l.to === x.desert)).toEqual([{ id: idA, to: x.desert, rel: 'related' }]);
    expect(now).toHaveLength(2);
  });

  it('asks about a close name first, then makes the entity (a stub) with its identity facts', () => {
    const asked = newEntity(svc, W, { type: 'character', name: 'Tarek Vos' });
    expect(asked).toMatchObject({ ask: [{ uid: x.tarek, name: 'Tarek Voss', type: 'character' }] });
    const made = newEntity(svc, W, {
      type: 'character',
      name: 'Tarek Vos',
      distinct: true,
      facts: [{ property: 'species', value: { text: 'Human' } }],
    });
    if (!('entity' in made)) throw new Error('not made');
    expect(authorOf(made.revision)).toBe('owner');
    const page = entityPage(svc, W, made.entity.uid, readDate(svc, W, undefined));
    expect(page.stub).toBe(true);
    expect(page.identity.map((f) => [f.label, f.value])).toContainEqual(['Race', 'Human']);
    // A name with nothing close goes straight through.
    expect(newEntity(svc, W, { type: 'place', name: 'Glass Harbour' })).toHaveProperty('entity');
  });

  it('makes a document on an entity, with one empty passage to write in', () => {
    const r = newDocument(svc, W, { entity: x.tarek, name: 'Early years', scope: ['First life'] });
    expect(authorOf(r.revision)).toBe('owner');
    const d = editorDocument(svc, W, r.document);
    expect(d.document).toMatchObject({ name: 'Early years', scope: ['First life'] });
    expect(d.blocks.map((b) => b.content)).toEqual([{ type: 'paragraph', content: [] }]);
    expect(entityPage(svc, W, x.tarek, readDate(svc, W, undefined)).stub).toBe(false);
    expect(() => newDocument(svc, W, { entity: x.tarek, name: 'early Years' })).toThrow(
      'Tarek Voss already has a document called “early Years”.',
    );
  });
});
