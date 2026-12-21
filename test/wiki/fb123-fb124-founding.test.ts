import { describe, expect, it } from 'vitest';
import { Findings } from '../../src/wiki/checks/findings.js';
import { enrichmentTopic } from '../../src/wiki/schema-guide.js';
import { PRE_FOUNDING_FINDINGS, runUpgrades } from '../../src/wiki/upgrades.js';
import { checkedWiki, WIKI, yearOf } from './helpers.js';

const author = { author: 'owner' };
function world(type: 'polity' | 'institution' | 'character') {
  const w = checkedWiki();
  const refs = w.edit(WIKI, author, [
    {
      op: 'create_entity',
      ref: '$entity',
      type,
      name: 'Amber Assembly',
      ...(type === 'character' ? { firstLife: '$life' } : {}),
    },
  ]).refs;
  const entity = refs.$life ?? refs.$entity!;
  function event(name: string, year: number, role: string) {
    return w.edit(WIKI, author, [
      { op: 'create_entity', ref: '$event', type: 'event', name },
      { op: 'set_fact', subject: '$event', property: 'date', value: { date: yearOf(year) } },
      { op: 'set_fact', ref: '$fact', subject: '$event', property: 'participant', value: { entity }, role },
    ]);
  }
  if (type === 'character') {
    w.edit(WIKI, author, [
      { op: 'set_fact', subject: entity, property: 'born', value: { date: yearOf(5200) } },
      { op: 'set_fact', subject: entity, property: 'died', value: { date: yearOf(5300) } },
    ]);
  } else {
    event('First charter', 5200, type === 'institution' ? 'established' : 'founded');
    event('Closure', 5300, 'dissolved');
  }
  return { w, event };
}

describe.each([
  ['FB-123', 'institution'],
  ['FB-124', 'polity'],
] as const)('%s %s', (_, type) => {
  it.each(['conceived', 'planned'])('allows the explicit role %s before founding only', (role) => {
    const { event } = world(type);
    expect(event('Initial meeting', 5100, role).findings ?? []).toEqual([]);
    expect(event('Late meeting', 5400, role).findings).toMatchObject([
      { kind: 'lifespan', text: expect.stringMatching(/certainly after .*dissolution/) },
    ]);
  });

  it('rechecks the same fact when its role changes and keeps ordinary participation bounded', () => {
    const { w, event } = world(type);
    const before = event('Planned assembly', 5100, 'planned assembly');
    expect(before.findings).toMatchObject([
      { kind: 'lifespan', text: expect.stringMatching(/certainly before .*founding/) },
    ]);
    const uid = before.findings![0]!.uid;
    const fact = before.refs.$fact!;
    expect(w.edit(WIKI, author, [{ op: 'set_fact', fact, role: 'conceived' }]).resolved).toMatchObject([
      { uid },
    ]);
    expect(new Findings(w.store).finding(uid).state).toBe('resolved');
    expect(w.edit(WIKI, author, [{ op: 'set_fact', fact, role: 'observer' }]).findings).toMatchObject([
      { kind: 'lifespan', text: expect.stringMatching(/certainly before .*founding/) },
    ]);
    expect(event('Later meeting', 5400, 'observer').findings).toMatchObject([
      { kind: 'lifespan', text: expect.stringMatching(/certainly after .*dissolution/) },
    ]);
  });
});

it('keeps birth and death bounds for prospective roles on a life', () => {
  const { event } = world('character');
  expect(event('Early meeting', 5100, 'conceived').findings).toMatchObject([
    { text: expect.stringMatching(/certainly before .*birth/) },
  ]);
  expect(event('Late meeting', 5400, 'planned').findings).toMatchObject([
    { text: expect.stringMatching(/certainly after .*death/) },
  ]);
});

it('explains explicit pre-founding roles alongside a previously stored polity definition', () => {
  const w = checkedWiki();
  const wiki = w.wiki(WIKI).id;
  const def = w.store.typeDef(wiki, 'polity')!;
  expect(def.lifecycle).toEqual(['conceived', 'planned', 'founded', 'reformed', 'dissolved']);
  const legacy = {
    ...def,
    lifecycle: ['founded', 'reformed', 'dissolved'],
    checklist: 'Retain the original charter.',
  };
  w.defineType(WIKI, 'polity', legacy, { approved: true });
  expect(enrichmentTopic(w.store, wiki, 'polity').guide).toContain(
    'Before founding, use the participant role conceived or planned',
  );
  expect(w.store.typeDef(wiki, 'polity')).toEqual(legacy);
});

it('rechecks only stale prospective findings atomically and records the counts once', () => {
  const { w, event } = world('polity');
  const a = event('First proposal', 5100, 'observer');
  const b = event('Second proposal', 5101, 'observer');
  const ordinary = event('Visit', 5102, 'observer');
  const late = event('Late plan', 5400, 'planned');
  // Existing database as the previous checker left it: correct roles, open findings.
  const set = w.db.prepare('UPDATE facts SET role = ? WHERE uid = ?');
  set.run('conceived', a.refs.$fact);
  set.run('planned', b.refs.$fact);
  const finding = (revision: typeof a) => new Findings(w.store).finding(revision.findings![0]!.uid);
  const upgrade = () => runUpgrades(w, [PRE_FOUNDING_FINDINGS]);
  w.db.exec(
    `CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON wiki_upgrades BEGIN SELECT RAISE(ABORT, 'marker failed'); END`,
  );
  expect(upgrade).toThrow('marker failed');
  expect([finding(a).state, finding(b).state]).toEqual(['open', 'open']);
  w.db.exec('DROP TRIGGER fail_marker');
  expect(upgrade()).toEqual([
    {
      name: PRE_FOUNDING_FINDINGS.name,
      words: PRE_FOUNDING_FINDINGS.words,
      counts: { checked: 2, resolved: 2, stillOpen: 0 },
    },
  ]);
  expect([finding(a).state, finding(b).state, finding(ordinary).state, finding(late).state]).toEqual([
    'resolved',
    'resolved',
    'open',
    'open',
  ]);
  expect(upgrade()).toEqual([]);
});
