import { expect, it } from 'vitest';
import { loadGraph } from '../../../../src/progression/skills/definitions.js';
import { digest } from '../../../../src/progression/core/values.js';
import { appendCheck } from '../../../../src/progression/core/ledger.js';
import {
  asc,
  condition,
  definition,
  divine,
  domain,
  faculty,
  feat,
  main,
  node,
  pillar,
  race,
  stage,
  technique,
  world,
} from './fixture.js';

it('A — inactive improvement transmits and later activates', () => {
  const w = world();
  w.buy(main, 'a');
  w.buy(main, 'b');
  expect(w.view(main, 'b')).toMatchObject({
    owned: true,
    reachable: true,
    effects: [{ active: false, reasons: ['ABILITY_REQUIRED'] }],
  });
  w.level(5n);
  expect(w.view(main, 'd').eligible).toBe(true);
  w.qualify(technique);
  expect(w.provider().abilities[0]).toMatchObject({
    abilityId: technique.id,
    target: { evolution: { outcome: 'additional-mode' } },
  });
  w.qualify(technique, 'absent');
  expect(w.provider().abilities).toHaveLength(0);
});
it('B — independent centre opens ten paid neighbours', () => {
  const g = loadGraph(
    definition({
      roots: main.roots,
      nodes: Array.from({ length: 10 }, (_, i) => node('n' + i)),
      edges: Array.from({ length: 10 }, (_, i) => ['centre', 'n' + i]),
    }),
  );
  const w = world([g]);
  w.qualify(pillar);
  for (const n of g.nodes)
    expect(w.view(g, n.nodeId)).toMatchObject({ owned: false, eligible: true, roots: ['centre'] });
  expect(w.s.currencies.ordinary.spent).toBe(0n);
});
it('C — dormant centre preserves paid generic effects and reports the lost route', () => {
  const w = world();
  w.qualify(pillar);
  w.buy(main, 'c');
  w.qualify(pillar, 'absent');
  expect(w.view(main, 'c')).toMatchObject({
    owned: true,
    reachable: false,
    effects: [{ active: false }, { active: true }],
  });
  expect(w.view(main, 'd').eligibilityReasons).toContain('NO_ROOTED_PATH');
  expect(w.s.currencies.ordinary.refunded).toBe(0n);
});
it('D — alternate class entry protects a shared branch and onward purchase', () => {
  const w = world();
  w.level(10n);
  w.qualify(pillar);
  w.buy(main, 'c');
  w.buy(main, 'd');
  w.buy(main, 'b');
  w.buy(main, 'a');
  w.qualify(pillar, 'absent');
  expect(w.view(main, 'c').roots).toEqual(['entry']);
  w.qualify(faculty);
  w.buy(main, 'e');
  expect(w.view(main, 'e').reachable).toBe(true);
});
it('E — restored centre reopens its branch without a second spend', () => {
  const w = world();
  w.qualify(pillar);
  w.buy(main, 'c');
  w.qualify(pillar, 'absent');
  w.qualify(pillar);
  expect(w.view(main, 'c')).toMatchObject({ reachable: true, effects: [{ active: true }, { active: true }] });
  expect(w.s.currencies.ordinary.spent).toBe(1n);
});
it('F — regression and regrowth retain investment, true replacement refunds only departed race', () => {
  const w = world();
  w.level(10n);
  w.qualify(stage);
  w.buy(race, 'a');
  w.buy(main, 'a');
  w.send({ type: 'condition.gain', conditionId: 'state-a' });
  w.buy(condition, 'a');
  w.qualify(stage, 'absent');
  expect(w.view(race, 'a')).toMatchObject({ owned: true, reachable: false, effects: [{ active: false }] });
  expect(w.s.currencies.racial.refunded).toBe(0n);
  w.qualify(stage);
  expect(w.view(race, 'a').effects[0]!.active).toBe(true);
  w.send({ type: 'race.replace', race: 'line-b', allocation: w.allocation });
  expect(w.s.currencies.racial.refunded).toBe(1n);
  expect(w.view(race, 'a').owned).toBe(false);
  expect(w.view(main, 'a').owned && w.view(condition, 'a').owned).toBe(true);
});
it('G — condition loss has its own scoped refund', () => {
  const w = world();
  w.level(10n);
  w.qualify(stage);
  w.buy(race, 'a');
  w.send({ type: 'condition.gain', conditionId: 'state-a' });
  w.buy(condition, 'a');
  w.send({ type: 'condition.lose', conditionId: 'state-a' });
  expect(w.view(condition, 'a')).toMatchObject({ owned: false, eligible: false });
  expect(w.view(race, 'a').owned).toBe(true);
  expect(w.s.currencies.racial.refunded).toBe(1n);
  expect(() => w.send({ type: 'condition.lose', conditionId: 'state-a' })).toThrow();
});
it('H — D13 preserves a second qualifier and refunds a severed branch exactly once', () => {
  const w = world();
  w.level(12n);
  w.complete();
  w.qualify(pillar);
  for (const id of ['a', 'b', 'd', 'c', 'f']) w.buy(main, id);
  w.buy(main, 'm', 'one');
  w.cut(main, 'a', 'a');
  expect(w.view(main, 'm').owned).toBe(true);
  expect(w.s.currencies.ordinary.refunded).toBe(2n);
  w.cut(main, 'b');
  expect(w.view(main, 'f').owned).toBe(false);
  expect(w.view(main, 'm').roots).toEqual(['centre']);
  w.cut(main, 'd');
  expect(w.view(main, 'm').owned).toBe(false);
  expect(w.view(main, 'c').owned).toBe(true);
  expect(w.s.currencies.ordinary.refunded).toBe(6n);
  expect(w.replay()).toEqual(w.snap);
});
it('I — owning its connector cannot waive a biological purchase gate', () => {
  const w = world();
  w.qualify(pillar);
  w.buy(main, 'c');
  w.buy(main, 'd');
  expect(() => w.buy(main, 'e')).toThrow('FACT_UNKNOWN:faculty');
  w.qualify(faculty);
  w.buy(main, 'e');
});
it('J — absence of a useful effect permits a rooted connector purchase', () => {
  const w = world();
  w.qualify(technique, 'absent');
  w.buy(main, 'a');
  expect(w.view(main, 'b').eligible).toBe(true);
  w.buy(main, 'b');
  expect(w.view(main, 'b').effects[0]!.active).toBe(false);
});
it('K — lapsed ongoing achievement pauses purchases but preserves the choice', () => {
  const w = world();
  w.level(50n);
  w.qualify(feat);
  w.buy(asc, 'a');
  w.qualify(feat, 'absent');
  expect(() => w.buy(asc, 'b')).toThrow('FACT_ABSENT:achievement');
  expect(w.view(asc, 'a')).toMatchObject({ owned: true, effects: [{ active: true }] });
  expect(w.s.investment!.choices).toEqual([asc.graphId]);
  expect(w.s.currencies.ascendant.unspent).toBe(3n);
  w.qualify(feat);
  w.buy(asc, 'b');
});
it('L — unresolved Domain suspends a permanent investment with a reason', () => {
  const g = divine('grid-v', ['field-a']),
    w = world([g]);
  w.complete();
  w.qualify(domain('field-a'));
  w.buy(g, 'a');
  w.qualify(domain('field-a'), 'unknown');
  expect(w.view(g, 'a')).toMatchObject({
    owned: true,
    effects: [{ active: false, reasons: ['FACT_UNKNOWN:domain:field-a'] }],
  });
  expect(w.s.currencies.divine.refunded).toBe(0n);
});
it('M — a new graph revision or a competing ledger head cannot rewrite a purchase', () => {
  const g = loadGraph(definition({ version: 'v2' })),
    w = world([main, g]),
    parallel = world([main, g]);
  w.buy(main, 'a');
  expect(() => w.buy(g, 'a')).toThrow('GRAPH_MIGRATION_REQUIRED');
  const stale = digest(parallel.snap.events.at(-1));
  expect(() =>
    w.send(
      { type: 'qualification.set', fact: pillar, status: 'present' },
      { eventId: 'competing', expectedHead: stale },
    ),
  ).toThrow('STALE_HEAD');
  expect(w.s.investment!.facts).toHaveLength(0);
  parallel.qualify(pillar);
  expect(() => appendCheck(w.snap, parallel.snap.events.at(-1)!)).toThrow();
  expect(w.s.investment!.purchases[0]).toMatchObject({
    price: 2n,
    version: 'v1',
    digest: main.digest,
    currency: 'ordinary',
  });
  expect(w.replay()).toEqual(w.snap);
});
