import { expect, it } from 'vitest';
import { appendSkill, replaySkills } from '../../../../src/progression/core/skill-ledger.js';
import { graphRegistry, loadGraph } from '../../../../src/progression/skills/definitions.js';
import { definition, divine, domain, main, node, tree, world } from './fixture.js';
const a = divine('v-a', ['field-a']),
  b = divine('v-b', ['field-b']);
it('A — completion awards 50 without a purchase', () => {
  const w = world([a]);
  w.complete();
  expect(w.s.currencies.divine.unspent).toBe(50n);
  expect(w.s.investment!.purchases).toEqual([]);
});
it('B — milestones at 400 and 500 each award exactly 50 more', () => {
  const w = world([a]);
  w.complete();
  w.level(399n);
  expect(w.s.currencies.divine.earned).toBe(50n);
  w.level(400n);
  expect(w.s.currencies.divine.earned).toBe(100n);
  w.level(500n);
  expect(w.s.currencies.divine.earned).toBe(150n);
});
it('C — two independently qualified trees share all 150 points', () => {
  const w = world([a, b]);
  w.complete();
  w.level(500n);
  w.qualify(domain('field-a'));
  w.qualify(domain('field-b'));
  w.buy(a, 'a');
  w.buy(b, 'b');
  expect(w.s.currencies.divine).toMatchObject({ earned: 150n, spent: 150n, unspent: 0n });
  expect(() => w.buy(b, 'a')).toThrow('INSUFFICIENT_POINTS');
});
it('D — missing Domain and insufficient funds independently refuse a purchase', () => {
  const w = world([a]);
  w.complete();
  expect(() => w.buy(a, 'a')).toThrow('FACT_UNKNOWN:domain');
  w.qualify(domain('field-a'));
  expect(() => w.buy(a, 'b')).toThrow('INSUFFICIENT_POINTS');
});
it('E — full and selective non-divine respecs preserve divine investment', () => {
  const w = world([a, main]);
  w.complete();
  w.qualify(domain('field-a'));
  w.buy(main, 'a');
  w.buy(a, 'a');
  const old = w.s.currencies.divine;
  expect(() => w.cut(a, 'a')).toThrow('NOT_REMOVABLE');
  w.send({ type: 'respec.divine-free' });
  expect(w.s.currencies.divine).toEqual(old);
  expect(w.view(a, 'a').owned).toBe(true);
  expect(w.view(main, 'a').owned).toBe(false);
});
it('F — a junction checks every named Domain', () => {
  const g = divine('self'),
    w = world([g]);
  w.complete();
  w.qualify(domain('field-b'));
  expect(() => w.buy(g, 'j')).toThrow('FACT_UNKNOWN:domain:field-a');
  w.qualify(domain('field-a'));
  w.qualify(domain('field-b'), 'absent');
  expect(() => w.buy(g, 'j')).toThrow('FACT_ABSENT:domain:field-b');
  w.qualify(domain('field-b'));
  w.buy(g, 'j');
});
it('G — duplicate awards and purchases are idempotent through append and replay', () => {
  const w = world([a]);
  const { eventId, at, source, ruleVersion, body } = w.complete();
  w.qualify(domain('field-a'));
  const p = w.buy(a, 'a');
  const resolve = graphRegistry(a);
  expect(appendSkill(w.snap, { eventId, at, source, ruleVersion, body }, undefined, resolve)).toBe(w.snap);
  expect(
    appendSkill(w.snap, { eventId: p.eventId, at, source, ruleVersion, body: p.body }, undefined, resolve),
  ).toBe(w.snap);
  expect(replaySkills([...w.snap.events, w.snap.events[2]!, p], undefined, resolve)).toEqual(w.snap);
  expect(w.s.currencies.divine).toMatchObject({ earned: 50n, spent: 50n });
});
it('H — a divine development grants only its declared modifier and cannot assert a faculty', () => {
  const w = world([a, b]);
  w.complete();
  w.qualify(domain('field-a'));
  const facts = structuredClone(w.s.investment!.facts),
    max = w.s.pools.sta.max;
  w.buy(a, 'a');
  expect(w.s.investment!.facts).toEqual(facts);
  expect(w.s.pools.sta.max).toBe(max + 4n);
  expect(w.provider().abilities).toEqual([]);
  expect(() => w.buy(b, 'a')).toThrow('FACT_UNKNOWN:domain');
});

it('F — a paid junction cannot open a new route while a named Domain is unresolved', () => {
  const g = loadGraph(
    definition({
      kind: 'divine',
      currency: 'divine',
      roots: [tree],
      nodes: [node('j', { domains: ['field-a', 'field-b'] }), node('b')],
      edges: [
        ['entry', 'j'],
        ['j', 'b'],
      ],
    }),
  );
  const w = world([g]);
  w.complete();
  w.qualify(domain('field-a'));
  w.qualify(domain('field-b'));
  w.buy(g, 'j');
  expect(w.view(g, 'b').eligible).toBe(true);
  w.qualify(domain('field-a'), 'unknown');
  expect(w.view(g, 'j').owned).toBe(true);
  expect(() => w.buy(g, 'b')).toThrow('NO_ROOTED_PATH');
  expect(w.s.currencies.divine.refunded).toBe(0n);
});
