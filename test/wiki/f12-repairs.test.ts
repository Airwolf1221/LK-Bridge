import { expect, it } from 'vitest';
import { importTypedWiki, day, yearOf, WIKI } from './helpers.js';
import { IMPORT, AGENT, OWNER } from './w5a-tools.js';
import { runUpgrades } from '../../src/wiki/upgrades.js';
import * as upgrades from '../../src/wiki/upgrades.js';
const when = day(5400, 'jan', 20);
function setup() {
  const w = importTypedWiki();
  w.setPresent(WIKI, when);
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', type: 'event', name: 'Founding', ref: '$a' },
    { op: 'create_entity', type: 'event', name: 'Proclamation', ref: '$b' },
    { op: 'create_entity', type: 'place', name: 'Vulniras', ref: '$city' },
    { op: 'create_entity', type: 'character', name: 'Xuanyi', ref: '$x', firstLife: '$life' },
    { op: 'set_fact', subject: '$a', property: 'date', value: { date: when }, ref: '$precise' },
    { op: 'set_fact', subject: '$b', property: 'date', value: { date: yearOf(5400) } },
    ...['$a', '$b'].flatMap((subject) =>
      ['participant', 'place'].map((property) => ({
        op: 'set_fact',
        subject,
        property,
        value: { entity: property === 'place' ? '$city' : '$x' },
        ...(subject === '$b' ? { role: 'authorising' } : {}),
      })),
    ),
  ]).refs;
  const facts = (uid: string, property: string) =>
    w.asOf(WIKI, uid, when).facts.filter((f) => f.property === property);
  return { w, r, a: r.$a!, b: r.$b!, facts };
}
for (const reverse of [false, true]) {
  it(
    'FB-085 and FB-088 fold participation and place roles and retain the precise event date, reverse=' +
      reverse,
    () => {
      const { w, a, b, facts } = setup();
      const into = reverse ? b : a;
      const edit = w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: reverse ? a : b, into }]);
      for (const property of ['participant', 'place'])
        expect(facts(into, property)).toMatchObject([{ role: 'authorising' }]);
      expect(facts(into, 'date')).toMatchObject([{ truth: 'true', value: { date: when } }]);
      w.revert(WIKI, edit.revision, OWNER);
      expect(facts(a, 'participant')[0]?.role).toBeFalsy();
      expect(facts(b, 'participant')[0]?.role).toBe('authorising');
    },
  );
}
it('keeps different event dates contested', () => {
  const { w, a, b, facts } = setup();
  w.edit(WIKI, AGENT, [
    { op: 'set_fact', fact: facts(b, 'date')[0]!.fact, value: { date: yearOf(5401) } },
    { op: 'merge_entities', from: b, into: a },
  ]);
  expect(facts(a, 'date').map((x) => x.truth)).toEqual(['contested', 'contested']);
});
it('repairs old duplicates and compatible contests once, with Revert', () => {
  const { w, r, a, facts } = setup();
  w.edit(WIKI, IMPORT, [
    ...['authorising', 'authorising Empress'].map((role) => ({
      op: 'set_fact',
      subject: a,
      property: 'participant',
      value: { entity: r.$x },
      role,
    })),
    { op: 'set_fact', subject: a, property: 'date', value: { date: yearOf(5400) }, ref: '$year' },
    {
      op: 'open_contest',
      subject: a,
      property: 'date',
      facts: [r.$precise, '$year'],
      description: 'Conflicting date',
    },
  ]);
  const passes = [upgrades.EVENT_ROLES, upgrades.EVENT_DATES];
  const reports = runUpgrades(w, passes);
  expect(reports.map((r) => r.counts.combined)).toEqual([2, 1]);
  expect(facts(a, 'participant')).toMatchObject([{ role: 'authorising Empress' }]);
  expect(facts(a, 'date')).toMatchObject([{ truth: 'true' }]);
  expect(runUpgrades(w, passes)).toEqual([]);
  for (const rep of reports.reverse()) w.revert(WIKI, (rep.counts.revisions as string[])[0]!, OWNER);
  expect(facts(a, 'participant')).toHaveLength(3);
  expect(facts(a, 'date')).toMatchObject([{ truth: 'contested' }, { truth: 'contested' }]);
});

it('retracts only unambiguous undated import titles in a single reversible housekeeping revision', () => {
  const w = importTypedWiki();
  const texts = [
    'Shan-Yuan - Journeys',
    'Shan-Yuan - Reference',
    'Shan-Yuan - Character Core',
    'Shan-Yuan - Index',
    'Shan-Yuan - River',
    'Shan-Yuan - Reference',
    'Other - Index',
  ];
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', type: 'place', name: 'Shan-Yuan', ref: '$e' },
    { op: 'create_document', entity: '$e', name: 'Journeys' },
    ...texts.map((text, i) => ({
      op: 'set_fact',
      subject: '$e',
      ref: '$f' + i,
      property: i === 2 ? 'alias' : 'name',
      value: { text },
      ...(i === 0 ? { start: { kind: 'unknown' }, end: { kind: 'unknown', by: when } } : {}),
      ...(i === 2 ? { start: { kind: 'unknown', by: when } } : {}),
      ...(i === 1 ? { role: 'alias' } : {}),
      ...(i === 5 ? { start: when } : {}),
    })),
  ]).refs;
  const manual = w.edit(WIKI, AGENT, [
    { op: 'set_fact', subject: r.$e, property: 'name', value: { text: 'Shan-Yuan - Index' }, ref: '$manual' },
  ]).refs.$manual!;
  const pass = [upgrades.PAGE_TITLES];
  const counts = runUpgrades(w, pass)[0]!.counts;
  expect(counts.first).toEqual(texts.slice(0, 4));
  const rev = (counts.revisions as string[])[0]!;
  expect(w.revisions.revision(rev).housekeeping).toBe(1);
  expect(w.store.fact(manual).deleted).toBe(0);
  expect(w.entity(WIKI, r.$e!).names.some((n) => n.name === 'Shan-Yuan')).toBe(true);
  expect(runUpgrades(w, pass)).toEqual([]);
  w.revert(WIKI, rev, OWNER);
  for (let i = 0; i < texts.length; i++) expect(w.store.fact(r['$f' + i]!).deleted).toBe(0);
});

it('recognises Reference, Index and Core only after a document name on the same entity', () => {
  const w = importTypedWiki();
  const titles = [
    'Realmship Nidhoggr - Realmship Reference',
    'Realmship Nidhoggr - Realmship Index',
    'Realmship Nidhoggr - Realmship Core',
  ];
  const keep = ['Realmship Nidhoggr - Other Reference', 'Realmship Nidhoggr - Realmship Notes'];
  const refs = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', type: 'place', name: 'Realmship Nidhoggr', ref: '$ship' },
    { op: 'create_document', entity: '$ship', name: 'Realmship' },
    { op: 'create_entity', type: 'place', name: 'Harbour', ref: '$port' },
    { op: 'create_document', entity: '$port', name: 'Other' },
    ...[...titles, ...keep].map((text, i) => ({
      op: 'set_fact',
      subject: '$ship',
      property: 'name',
      value: { text },
      start: { kind: 'unknown' },
      end: { kind: 'unknown', by: when },
      ref: '$f' + i,
    })),
  ]).refs;
  const counts = runUpgrades(w, [upgrades.PAGE_TITLES])[0]!.counts;
  expect(counts.first).toEqual(titles);
  expect([...titles, ...keep].map((_, i) => w.store.fact(refs['$f' + i]!).deleted)).toEqual([1, 1, 1, 0, 0]);
});

it('combines different roles, preserves both notes and leaves the other side alone', () => {
  const { w, r, a, b, facts } = setup();
  w.edit(WIKI, IMPORT, [
    {
      op: 'set_fact',
      fact: facts(a, 'participant')[0]!.fact,
      role: 'witness',
      note: 'Here at the beginning.',
    },
    { op: 'set_fact', fact: facts(b, 'participant')[0]!.fact, note: 'Here at the end.' },
    {
      op: 'set_fact',
      subject: b,
      property: 'participant',
      value: { entity: r.$x },
      side: { text: 'The south' },
    },
  ]);
  w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: b, into: a }]);
  expect(facts(a, 'participant')).toMatchObject([
    { role: 'witness / authorising', note: 'Here at the beginning.\nHere at the end.' },
    { side: { text: 'The south' } },
  ]);
});

it('keeps overlapping uncertain moments without inventing a conflict or a new date', () => {
  const { w, a, b, facts } = setup();
  const bound = (lo: number, hi: number) => ({
    kind: 'bounded',
    from: day(5400, 'jan', lo),
    to: day(5400, 'jan', hi),
  });
  w.edit(WIKI, AGENT, [
    { op: 'set_fact', fact: facts(a, 'date')[0]!.fact, value: { date: bound(1, 10) } },
    { op: 'set_fact', fact: facts(b, 'date')[0]!.fact, value: { date: bound(5, 15) } },
    { op: 'merge_entities', from: b, into: a },
  ]);
  expect(facts(a, 'date')).toMatchObject([
    { truth: 'true', value: { date: bound(1, 10) } },
    { truth: 'true', value: { date: bound(5, 15) } },
  ]);
});
