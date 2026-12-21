import { expect, it, vi } from 'vitest';
import { Findings } from '../../src/wiki/checks/findings.js';
import { checkProse, vocabulary } from '../../src/wiki/checks/live.js';
import { recheckFindings } from '../../src/wiki/checks/recheck.js';
import type { DatePoint } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { importTypedWiki, WIKI } from './helpers.js';

it('FB-097: Dragon agrees with the approved earlier race and still contradicts the later Vitra fact', () => {
  const w = importTypedWiki(1, { liveChecks: false });
  const wiki = w.wiki(WIKI).id;
  const d = (s: string) => cleanTextDate(w.calendar(WIKI), s)!;
  const author = { author: 'importer' };
  const { refs } = w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$person', type: 'character', name: 'Mera', firstLife: '$life' },
    {
      op: 'set_fact',
      ref: '$early',
      subject: '$life',
      property: 'species',
      value: { text: 'True Dragon (Lung)' },
      end: d('3A 80'),
    },
    {
      op: 'set_fact',
      ref: '$late',
      subject: '$life',
      property: 'species',
      value: { text: 'Vitra' },
      start: d('3A 80'),
    },
    { op: 'create_entity', ref: '$other', type: 'character', name: 'Nelo', firstLife: '$otherLife' },
    { op: 'set_fact', subject: '$otherLife', property: 'species', value: { text: 'Dragon' } },
    { op: 'create_entity', ref: '$wyrm', type: 'character', name: 'Leto', firstLife: '$wyrmLife' },
    { op: 'set_fact', subject: '$wyrmLife', property: 'species', value: { text: 'Wyrm' } },
    { op: 'create_document', ref: '$doc', entity: '$person', name: 'Biography' },
  ]);
  const passage = (prefix: string, claim: string, verb = 'remains') =>
    w.store.block(
      w.edit(WIKI, author, [
        {
          op: 'insert_block',
          ref: '$b',
          document: refs.$doc!,
          content: {
            type: 'paragraph',
            content: [
              ...(prefix ? [{ type: 'text' as const, text: prefix }] : []),
              { type: 'mention', entity: refs.$person!, words: 'Mera' },
              { type: 'text', text: ' ' + verb + ' ' + claim + '.' },
            ],
          },
        },
      ]).refs.$b!,
    );
  const undated = passage('', 'Dragon');
  const early = passage('In 3A 70, ', 'Dragon');
  const late = passage('In 3A 90, ', 'Dragon');
  const check = (id: number) => checkProse(w.store, wiki, [id]).found;
  const facts = () => w.db.prepare('SELECT * FROM facts ORDER BY id').all();
  const before = facts();
  expect(check(early.id)).toEqual([]);
  expect(check(late.id).map((f) => f.details)).toEqual([
    {
      block: late.uid,
      sentence: 'In 3A 90, Mera remains Dragon.',
      written: 'Dragon',
      date: '3A 90',
      property: 'species',
      facts: [{ value: 'Vitra', fact: refs.$late }],
    },
  ]);
  expect(check(undated.id)).toEqual([]);
  expect(check(passage('In 3A 90, ', 'Vitra').id)).toEqual([]);
  expect(check(passage('In 3A 70, ', 'Vitra').id).map((f) => f.details)).toEqual([
    expect.objectContaining({ facts: [{ value: 'True Dragon (Lung)', fact: refs.$early }] }),
  ]);
  expect(check(passage('In 3A 70, ', 'Wyrm').id).map((f) => f.details)).toEqual([
    expect.objectContaining({ written: 'Wyrm', facts: [{ value: 'True Dragon (Lung)', fact: refs.$early }] }),
  ]);
  expect(check(passage('In 3A 90, ', 'Wyrmling').id)).toEqual([]);

  const findings = new Findings(w.store);
  const [wrong] = check(late.id);
  const { raised } = findings.reconcile(wiki, null, { kinds: [], items: new Set() }, [
    {
      ...wrong!,
      key: `prose:${undated.uid}:${refs.$person}:species:dragon`,
      item: { kind: 'block', id: undated.id },
    },
    wrong!,
  ]);
  expect(recheckFindings(w.store, raised, 'Race claim checked again').resolved.map((f) => f.item_id)).toEqual(
    [undated.id],
  );
  expect(findings.finding(raised[1]!.uid).state).toBe('open');
  expect(facts()).toEqual(before);
  const current = passage('At the present day, ', 'Dragon', 'is now');
  w.setPresent(WIKI, null);
  expect(check(current.id)).toEqual([]);
  w.setPresent(WIKI, d('3A 90') as DatePoint);
  for (const block of [current, passage('', 'Dragon', 'is now'), passage('At the present day, ', 'Dragon')]) {
    expect(check(block.id).map((f) => f.details)).toEqual([
      expect.objectContaining({
        date: '3A 90',
        written: 'Dragon',
        facts: [{ value: 'Vitra', fact: refs.$late }],
      }),
    ]);
  }
  expect(check(passage('In 3A 70, ', 'Dragon', 'is now').id)).toEqual([]);
  const mixed = passage('In 3A 70, Mera was Dragon; at the present day, ', 'Dragon', 'is now');
  expect(check(mixed.id).map((f) => f.details)).toEqual([
    expect.objectContaining({ date: '3A 90', facts: [{ value: 'Vitra', fact: refs.$late }] }),
  ]);
  expect(check(undated.id)).toEqual([]);
  // Ordered without dates, neither phase is certain in the past. Only Vitra holds at the present.
  w.setPresent(WIKI, d('3A 90') as DatePoint);
  w.edit(WIKI, author, [
    { op: 'set_fact', fact: refs.$early!, end: null },
    { op: 'set_fact', fact: refs.$late!, start: null },
    { op: 'set_fact', subject: refs.$life!, property: 'born', value: { date: d('3A 50') } },
    { op: 'order_names', entity: refs.$life!, field: 'species', names: ['True Dragon (Lung)', 'Vitra'] },
  ]);
  const state = (date: string) =>
    Object.fromEntries(
      w
        .asOf(WIKI, refs.$person!, d(date), { includeFalse: true })
        .incarnations[0]!.facts.filter((f) => f.property === 'species')
        .map((f) => [f.fact, f.truth] as const),
    );
  expect(state('3A 70')).toEqual({ [refs.$early!]: 'possibly', [refs.$late!]: 'possibly' });
  expect(state('3A 90')).toEqual({ [refs.$early!]: 'false', [refs.$late!]: 'true' });
  expect(check(early.id)).toEqual([]);
  expect(check(late.id)).toEqual([wrong]);
  expect(check(passage('In 3A 40, ', 'Wyrm').id)).toEqual([]);
  w.close();
});

it('FB-097: the approval is specific to the stored race and follows vocabulary rollback', () => {
  const w = importTypedWiki();
  const wiki = w.wiki(WIKI).id;
  const author = { author: 'importer' };
  const { refs } = w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$e', type: 'character', name: 'Mera', firstLife: '$life' },
    {
      op: 'set_fact',
      ref: '$f',
      subject: '$life',
      property: 'species',
      value: { text: 'Unknown Dragon (perhaps Lung)' },
    },
    { op: 'set_fact', subject: '$life', property: 'culture', value: { text: 'True Dragon (Lung)' } },
  ]);
  const doc = w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$person', type: 'character', name: 'Leto', firstLife: '$other' },
    { op: 'set_fact', subject: '$other', property: 'species', value: { text: 'Vitra' } },
    { op: 'create_document', ref: '$doc', entity: '$person', name: 'Biography' },
  ]).refs;
  const claim = (words: string) => {
    const block = w.edit(WIKI, author, [
      {
        op: 'insert_block',
        ref: '$b',
        document: doc.$doc!,
        content: {
          type: 'paragraph',
          content: [
            { type: 'mention', entity: doc.$person!, words: 'Leto' },
            { type: 'text', text: ' is a ' + words + '.' },
          ],
        },
      },
    ]).refs.$b!;
    return checkProse(w.store, wiki, [w.store.block(block).id]).found;
  };
  const hasDragon = () => vocabulary(w.store, wiki).phrases.has('dragon');
  expect(hasDragon()).toBe(false);
  const change = (text: string) =>
    w.edit(WIKI, author, [{ op: 'set_fact', fact: refs.$f!, value: { text } }]);
  expect(
    w.db.transaction(() => {
      change('True Dragon (Lung)');
      expect(hasDragon()).toBe(true);
      throw new Error('discard preview');
    }),
  ).toThrow('discard preview');
  change('True Dragon (Other)');
  expect(hasDragon()).toBe(false);
  change('True Dragon (Lung)');
  expect(claim('Dragon rider')).toEqual([]);
  expect(claim('Dragon historian')).toEqual([]);
  expect(claim('Dragon/Roc rider')).toEqual([]);
  expect(claim('Dragon and Roc rider')).toEqual([]);
  expect(claim('Dragon and lives nearby').map((f) => f.details)).toEqual([
    expect.objectContaining({ property: 'species', written: 'Dragon' }),
  ]);
  expect(claim('Dragon (cavalry) officer')).toEqual([]);
  expect(claim('“Dragon” historian')).toEqual([]);
  expect(claim('Dragon').map((f) => f.details)).toEqual([
    expect.objectContaining({ property: 'species', written: 'Dragon' }),
  ]);
  const checkCoordination = () => {
    expect(claim('Dragon rider')).toEqual([]);
    expect(claim('Dragon and Roc rider')).toEqual([]);
    expect(claim('Dragon and rides horses').map((f) => f.details)).toEqual([
      expect.objectContaining({ property: 'species', written: 'Dragon' }),
    ]);
  };
  checkCoordination();
  w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$unrelated', type: 'character', name: 'Kira', firstLife: '$otherLife' },
    { op: 'set_fact', subject: '$otherLife', property: 'species', value: { text: 'Dragon' } },
  ]);
  checkCoordination();
  w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$roc', type: 'character', name: 'Roc', firstLife: '$rocLife' },
  ]);
  checkCoordination();
  const date = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  w.setPresent(WIKI, date('3A 90') as DatePoint);
  w.edit(WIKI, author, [
    { op: 'set_fact', fact: refs.$f!, end: date('3A 80') },
    {
      op: 'set_fact',
      subject: refs.$life!,
      ref: '$late',
      property: 'species',
      value: { text: 'Vitra' },
      start: date('3A 80'),
    },
  ]);
  for (const prefix of ['At the present day, ', 'In 3A 90, ']) {
    const block = w.edit(WIKI, author, [
      {
        op: 'insert_block',
        ref: '$b',
        document: doc.$doc!,
        content: {
          type: 'paragraph',
          content: [
            { type: 'text', text: prefix },
            { type: 'mention', entity: refs.$e!, words: 'Mera' },
            { type: 'text', text: ' is now Dragon and lives nearby.' },
          ],
        },
      },
    ]).refs.$b!;
    expect(checkProse(w.store, wiki, [w.store.block(block).id]).found.map((f) => f.details)).toEqual([
      expect.objectContaining({ written: 'Dragon', date: '3A 90' }),
    ]);
  }
  const { refs: repeated } = w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$e', type: 'character', name: 'Daro', firstLife: '$life' },
    { op: 'set_fact', subject: '$life', property: 'species', value: { text: 'True Dragon (Lung)' } },
  ]);
  const samples = Array.from(
    { length: 12 },
    (_, i) =>
      w.store.block(
        w.edit(WIKI, author, [
          {
            op: 'insert_block',
            ref: '$b',
            document: doc.$doc!,
            content: {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'In 3A ' + (70 + i) + ', ' },
                { type: 'mention', entity: repeated.$e!, words: 'Daro' },
                { type: 'text', text: ' remains Dragon.' },
              ],
            },
          },
        ]).refs.$b!,
      ).id,
  );
  const lifeId = w.store.entity(repeated.$life!).id;
  const lookups = vi.spyOn(w.store, 'entity');
  const readsFor = (blocks: number[]) => {
    lookups.mockClear();
    expect(checkProse(w.store, wiki, blocks).found).toEqual([]);
    return lookups.mock.calls.filter(([id]) => id === lifeId).length;
  };
  const once = readsFor(samples.slice(0, 1));
  expect(once).toBeGreaterThan(0);
  expect(readsFor(samples)).toBe(once);
  lookups.mockRestore();
  w.close();
});

it('FB-097: the broader word licenses no reverse claim or alias of its own', () => {
  const w = importTypedWiki(1, { liveChecks: false });
  const wiki = w.wiki(WIKI).id;
  const author = { author: 'importer' };
  const { refs } = w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$precise', type: 'species', name: 'True Dragon (Lung)' },
    { op: 'create_entity', ref: '$broad', type: 'species', name: 'Dragon' },
    { op: 'set_fact', subject: '$broad', property: 'alias', value: { text: 'Sky Wyrm' } },
    { op: 'create_entity', ref: '$a', type: 'character', name: 'Mera', firstLife: '$al' },
    {
      op: 'set_fact',
      ref: '$preciseFact',
      subject: '$al',
      property: 'species',
      value: { text: 'True Dragon (Lung)' },
    },
    { op: 'create_entity', ref: '$b', type: 'character', name: 'Nelo', firstLife: '$bl' },
    { op: 'set_fact', ref: '$broadFact', subject: '$bl', property: 'species', value: { text: 'Dragon' } },
    { op: 'create_document', ref: '$doc', entity: '$a', name: 'Biography' },
  ]);
  const claim = (subject: string, species: string, words: string) => {
    const block = w.edit(WIKI, author, [
      {
        op: 'insert_block',
        ref: '$block',
        document: refs.$doc!,
        content: {
          type: 'paragraph',
          content: [
            { type: 'mention', entity: subject, words: w.store.entity(subject).display_name },
            { type: 'text', text: ' is a ' },
            { type: 'mention', entity: species, words },
          ],
        },
      },
    ]).refs.$block!;
    return checkProse(w.store, wiki, [w.store.block(block).id]).found.map((f) => f.details);
  };
  expect(claim(refs.$a!, refs.$precise!, 'True Dragon (Lung)')).toEqual([]);
  expect(claim(refs.$a!, refs.$broad!, 'Dragon')).toEqual([]);
  expect(claim(refs.$b!, refs.$precise!, 'True Dragon (Lung)')).toEqual([
    expect.objectContaining({
      written: 'True Dragon (Lung)',
      facts: [{ value: 'Dragon', fact: refs.$broadFact }],
    }),
  ]);
  expect(claim(refs.$a!, refs.$broad!, 'Sky Wyrm')).toEqual([
    expect.objectContaining({
      written: 'Sky Wyrm',
      facts: [{ value: 'True Dragon (Lung)', fact: refs.$preciseFact }],
    }),
  ]);
  w.close();
});

it('FB-097: an explicitly started race stops supplying evidence when its life ends', () => {
  const w = importTypedWiki(1, { liveChecks: false });
  const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
  const author = { author: 'importer' };
  const { refs } = w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$one', type: 'character', name: 'Mera', firstLife: '$first' },
    {
      op: 'set_fact',
      subject: '$first',
      property: 'species',
      value: { text: 'True Dragon (Lung)' },
      start: d('3A 51'),
    },
    { op: 'set_fact', subject: '$first', property: 'died', value: { date: d('3A 75') } },
    { op: 'create_entity', ref: '$second', type: 'incarnation', name: 'Nelo', person: '$one' },
    { op: 'set_fact', subject: '$second', property: 'born', value: { date: d('3A 80') } },
    {
      op: 'set_fact',
      ref: '$vitra',
      subject: '$second',
      property: 'species',
      value: { text: 'Vitra' },
      start: d('3A 80'),
    },
    { op: 'create_document', ref: '$doc', entity: '$one', name: 'Biography' },
  ]);
  const check = (date: string, subject = refs.$one!) => {
    const block = w.edit(WIKI, author, [
      {
        op: 'insert_block',
        ref: '$b',
        document: refs.$doc!,
        content: {
          type: 'paragraph',
          content: [
            ...(date ? [{ type: 'text' as const, text: 'In ' + date + ', ' }] : []),
            { type: 'mention', entity: subject, words: w.store.entity(subject).display_name },
            { type: 'text', text: ' remains Dragon.' },
          ],
        },
      },
    ]).refs.$b!;
    return checkProse(w.store, w.wiki(WIKI).id, [w.store.block(block).id]).found.map((f) => f.details);
  };
  expect(check('3A 90')).toEqual([
    expect.objectContaining({
      date: '3A 90',
      written: 'Dragon',
      facts: [{ value: 'Vitra', fact: refs.$vitra }],
    }),
  ]);
  expect(check('', refs.$second)).toEqual([
    expect.objectContaining({ written: 'Dragon', facts: [{ value: 'Vitra', fact: refs.$vitra }] }),
  ]);
  expect(check('3A 90', refs.$first)).toEqual([]);
  w.edit(WIKI, author, [
    { op: 'set_fact', subject: refs.$second!, property: 'died', value: { date: d('3A 95') } },
  ]);
  expect(check('3A 100')).toEqual([]);
  w.close();
});
