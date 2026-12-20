import { it, expect } from 'vitest';
import { checkedWiki, day, WIKI } from './helpers.js';
import { AGENT, IMPORT, OWNER } from './w5a-tools.js';
import { NAME_PARTS, runUpgrades } from '../../src/wiki/upgrades.js';
const start = day(5400, 'jan', 2);
function world(name: string, surname: string | null, unresolved = false) {
  const w = checkedWiki();
  w.defineType(
    WIKI,
    'persona',
    {
      label: 'Persona',
      fields: [
        { key: 'given_name', label: 'Given name', value: 'text' },
        { key: 'surname', label: 'Surname', value: 'text' },
      ],
    },
    { approved: true },
  );
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$x', type: 'persona', name, nameStart: start },
    { op: 'set_fact', subject: '$x', property: 'given_name', value: { text: 'Ann' }, start },
    { op: 'record_point', entity: '$x', ref: '$p', text: 'Which surname?' },
    ...(surname
      ? [
          {
            op: 'set_fact',
            subject: '$x',
            property: 'surname',
            ref: '$s',
            value: { text: surname },
            start,
            ...(unresolved ? { status: 'unresolved', point: '$p' } : {}),
          },
        ]
      : []),
  ]).refs;
  const open = () => w.findings(WIKI, { kind: 'name', state: 'open' }).findings;
  return { w, r, open };
}
it('checks the co-held parts, closes the finding on correction and checks again on Revert', () => {
  const { w, r, open } = world('Ann al-Misir', 'al-Awal');
  const rev = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$s, value: { text: 'Reed' } }]);
  expect(open()).toHaveLength(1);
  expect(open()[0]!.text).toContain('Reed');
  const fix = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$s, value: { text: 'al-Misir' } }]);
  expect(open()).toEqual([]);
  w.revert(WIKI, fix.revision, OWNER);
  expect(open()).toHaveLength(1);
  expect(rev.revision).toBeTruthy();
});
it.each([
  ['Ann al-Awál', 'AL AWAL', false, 0],
  ['Al-Awal Ann', 'al-Awal', false, 0],
  ['Ann', null, false, 0],
  ['Kulu Menkhet', 'Not applicable - no second name', false, 0],
  ['Kulu Menkhet', 'None - unknown', false, 0],
  ['Kulu Menkhet', 'None established (mononym)', false, 0],
  ['Ann', 'no surname (mononym)', false, 0],
  ['Ann', 'Reed', true, 0],
  ['Anna Reed', 'Reed', false, 1],
  ['Ann al-Misir', 'al-Awal', false, 1],
] as const)('runs the name pass once for %s and %s', (name, surname, unresolved, raised) => {
  const { w, open } = world(name, surname, unresolved);
  const counts = runUpgrades(w, [NAME_PARTS])[0]!.counts;
  expect(counts.raised).toBe(raised);
  expect(open()).toHaveLength(raised);
  expect(runUpgrades(w, [NAME_PARTS])).toEqual([]);
  if (raised) {
    const rev = (counts.revisions as string[])[0]!;
    const undo = w.revert(WIKI, rev, OWNER);
    expect(open()).toEqual([]);
    w.revert(WIKI, undo.revision, OWNER);
    expect(open()).toHaveLength(raised);
  }
});
it('never uses a surname from another day, including after its last certain day', () => {
  const { w, r, open } = world('Ann Reed', 'Reed');
  const until = day(5400, 'jan', 4);
  w.edit(WIKI, AGENT, [
    { op: 'set_fact', fact: r.$s, end: { kind: 'unknown', after: until } },
    { op: 'rename_entity', entity: r.$x, name: 'Ann West', start: day(5400, 'jan', 5) },
  ]);
  expect(open()).toEqual([]);
  w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: r.$s, end: { kind: 'unknown', after: day(5400, 'jan', 5) } }]);
  expect(open()).toHaveLength(1);
});
