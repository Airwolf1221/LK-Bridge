import { expect, it } from 'vitest';
import { loadGraph, type Fact } from '../../../../src/progression/skills/definitions.js';
import {
  asc,
  condition,
  definition,
  divine,
  domain,
  feat,
  faculty,
  grant,
  node,
  main,
  pillar,
  race,
  stage,
  tree,
  world,
} from './fixture.js';

it('requires both the mirror class and vocational evidence', () => {
  const g = loadGraph(
    definition({
      kind: 'profession',
      roots: [
        {
          rootId: 'entry',
          mode: 'continuing',
          qualification: { type: 'mirror', classId: 'track-a', vocation: 'trade-a' },
        },
      ],
    }),
  );
  const w = world([g]),
    f: Fact = { kind: 'vocation', id: 'trade-a' };
  expect(() => w.buy(g, 'a')).toThrow('FACT_UNKNOWN:vocation');
  w.qualify(f);
  w.buy(g, 'a');
  const other = world([g], 'track-b');
  other.qualify(f);
  expect(() => other.buy(g, 'a')).toThrow('CLASS_MISMATCH');
});
it('requires actual first attainment or the designated starting class for the centre', () => {
  const w = world();
  w.qualify({ kind: 'discipline', id: pillar.id });
  expect(() => w.buy(main, 'c')).toThrow('FACT_UNKNOWN:pillar');
  w.qualify(pillar);
  w.buy(main, 'c');
  const adept = world([main], 'track-c');
  adept.buy(main, 'c');
});
it.each(['subrace', 'stage', 'faculty'] as const)(
  'requires attested %s as well as the current race',
  (kind) => {
    const fact = { kind, id: 'basis' },
      g = loadGraph(
        definition({
          kind: 'racial',
          currency: 'racial',
          raceId: 'line-a',
          roots: [{ ...tree, qualification: { type: 'fact', fact } }],
        }),
      );
    const w = world([g]);
    expect(() => w.buy(g, 'a')).toThrow('FACT_UNKNOWN:' + kind);
    w.qualify(fact);
    w.buy(g, 'a');
    w.send({ type: 'race.replace', race: 'line-b', allocation: w.allocation });
    expect(() => w.buy(g, 'a')).toThrow('RACE_MISMATCH');
  },
);
it('requires an attested condition gain', () => {
  const w = world();
  expect(() => w.buy(condition, 'a')).toThrow('CONDITION_UNKNOWN');
  w.qualify(stage);
  expect(() => w.buy(condition, 'a')).toThrow('CONDITION_UNKNOWN');
  w.send({ type: 'condition.gain', conditionId: 'state-a' });
  w.buy(condition, 'a');
});
it('banks points and chooses at first spend with a hard cap of two', () => {
  const other = (graphId: string) =>
    loadGraph(
      definition({
        kind: 'ascendant',
        currency: 'ascendant',
        graphId,
        roots: [tree],
        achievement: { id: graphId, mode: 'purchase-only' },
      }),
    );
  const b = other('u-b'),
    c = other('u-c'),
    w = world([asc, b, c]);
  w.level(50n);
  expect(w.s.investment!.choices).toEqual([]);
  expect(() => w.buy(asc, 'a')).toThrow('FACT_UNKNOWN:achievement');
  w.qualify(feat);
  w.buy(asc, 'a');
  w.qualify({ kind: 'achievement', id: b.graphId });
  expect(() => w.buy(b, 'a')).toThrow('ASCENDANT_CHOICE_LIMIT');
  w.level(200n);
  w.qualify({ kind: 'achievement', id: b.graphId }, 'absent');
  w.buy(b, 'a');
  w.qualify({ kind: 'achievement', id: c.graphId });
  expect(() => w.buy(c, 'a')).toThrow('ASCENDANT_CHOICE_LIMIT');
});
it('checks historical purchase-only root evidence independently of current effect conditions', () => {
  const g = loadGraph(
    definition({ roots: [{ ...tree, mode: 'purchase-only', qualification: { type: 'fact', fact: feat } }] }),
  );
  const w = world([g]);
  expect(() => w.buy(g, 'a')).toThrow('FACT_UNKNOWN');
  w.qualify(feat);
  w.qualify(feat, 'absent');
  w.buy(g, 'a');
});
it('requires completed apotheosis and genuine Domain ownership', () => {
  const g = divine('grid-v', ['field-a']),
    w = world([g, race]);
  w.qualify(domain('field-a'));
  w.send({ type: 'ascension.begin' });
  expect(() => w.buy(g, 'a')).toThrow('APOTHEOSIS_REQUIRED');
  w.qualify(domain('field-a'), 'unknown');
  w.send({ type: 'ascension.complete' });
  expect(() => w.buy(g, 'a')).toThrow('FACT_UNKNOWN:domain');
  w.qualify(domain('field-a'));
  w.buy(g, 'a');
});

it('refuses an ambiguous pruning refund atomically until the alternate entry is resolved', () => {
  const w = world();
  w.level(10n);
  w.qualify(pillar);
  for (const id of ['a', 'b', 'd', 'c']) w.buy(main, id);
  w.complete();
  w.qualify(pillar, 'unknown');
  const before = w.snap;
  expect(() => w.cut(main, 'a')).toThrow('PRUNING_QUALIFICATION_UNKNOWN');
  expect(w.snap).toBe(before);
  w.qualify(pillar, 'absent');
  w.cut(main, 'a');
  expect(w.s.currencies.ordinary.refunded).toBe(5n);
});

it('requires both learned discipline and compatible biology, retaining ownership on faculty loss', () => {
  const discipline: Fact = { kind: 'discipline', id: 'method-a' };
  const g = loadGraph(
    definition({
      nodes: [
        node('a', {
          purchasePredicates: [discipline, faculty],
          continuingPredicates: [faculty],
          effects: [grant],
        }),
      ],
    }),
  );
  for (const [present, missing] of [
    [discipline, faculty],
    [faculty, discipline],
  ] as const) {
    const w = world([g]);
    w.qualify(present);
    expect(() => w.buy(g, 'a')).toThrow('FACT_UNKNOWN:' + missing.kind + ':' + missing.id);
    w.qualify(missing);
    w.buy(g, 'a');
    w.qualify(faculty, 'absent');
    expect(w.view(g, 'a')).toMatchObject({ owned: true, effects: [{ active: false }] });
    expect(w.provider().abilities).toEqual([]);
    expect(w.s.currencies.ordinary.refunded).toBe(0n);
    expect(w.replay()).toEqual(w.snap);
  }
});
