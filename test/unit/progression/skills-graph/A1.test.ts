import { expect, it } from 'vitest';
import { graphRegistry, loadGraph, type GraphInput } from '../../../../src/progression/skills/definitions.js';
import { definition, node, entry, fx, main, pillar, ref, world } from './fixture.js';

it('prices a rooted path once and requires exactly one offered terminal option', () => {
  const w = world();
  expect(() => w.buy(main, 'b')).toThrow('NO_ROOTED_PATH');
  w.level(12n);
  w.buy(main, 'a');
  w.buy(main, 'b');
  expect(() => w.buy(main, 'm')).toThrow('INVALID_MASTERY_CHOICE');
  expect(() => w.buy(main, 'm', 'both')).toThrow('INVALID_MASTERY_CHOICE');
  w.buy(main, 'm', 'two');
  expect(w.provider().stats).toMatchObject({ STR: 0n, INT: 2n, END: 2n });
  expect(() => w.buy(main, 'm', 'one')).toThrow('ALREADY_OWNED');
  expect(w.view(main, 'e').eligible).toBe(false);
  w.qualify(pillar);
  w.buy(main, 'c');
  w.buy(main, 'd');
  expect(w.view(main, 'm').roots.sort()).toEqual(['centre', 'entry']);
  expect(w.s.currencies.ordinary.spent).toBe(6n);
  expect(() =>
    w.send({ type: 'node.purchase', graph: ref(main), nodeId: 'f', price: '1', currency: 'racial' }),
  ).toThrow('PURCHASE_TERMS_MISMATCH');
  expect(() => w.send({ type: 'currency.refund', currency: 'ordinary', amount: '1' })).toThrow(
    'PURCHASE_REFUND_REQUIRES_REMOVAL',
  );
  expect(w.replay()).toEqual(w.snap);
});
const mastery = node('m', {
  category: 'mastery',
  transit: false,
  mastery: {
    qualifiers: ['a'],
    options: [
      { id: 'one', effect: fx('INT') },
      { id: 'two', effect: fx('STR') },
    ],
  },
});
const ordinary = definition({ nodes: [node('a'), mastery, node('b')] });
const invalid: [string, unknown][] = [
  ['duplicate nodes', { ...ordinary, nodes: [node('a'), node('a')] }],
  ['root collides with node', { ...ordinary, roots: [{ ...entry, rootId: 'a' }] }],
  ['duplicate roots', { ...ordinary, roots: [entry, entry] }],
  ['cross-graph endpoint', { ...ordinary, edges: [['a', 'other/b']] }],
  ['self-edge', { ...ordinary, edges: [['a', 'a']] }],
  [
    'reversed duplicate edge',
    {
      ...ordinary,
      edges: [
        ['entry', 'a'],
        ['a', 'entry'],
      ],
    },
  ],
  ['zero price', definition({ nodes: [node('a', { price: '0' })] })],
  ['fractional price', definition({ nodes: [node('a', { price: '1.5' })] })],
  [
    'unknown stack group',
    definition({ nodes: [node('a', { effects: [{ ...fx('STR'), stackGroup: 'bad' } as never] })] }),
  ],
  [
    'onward mastery',
    {
      ...ordinary,
      edges: [
        ['a', 'm'],
        ['m', 'b'],
      ],
    },
  ],
  ['transit mastery', { ...ordinary, nodes: [node('a'), { ...mastery, transit: true }] }],
  ['overpriced mastery', { ...ordinary, nodes: [node('a'), { ...mastery, price: '2' }] }],
  [
    'wrong mastery qualifier',
    {
      ...ordinary,
      nodes: [node('a'), { ...mastery, mastery: { ...mastery.mastery!, qualifiers: ['missing'] } }],
    },
  ],
  [
    'duplicate options',
    {
      ...ordinary,
      nodes: [
        node('a'),
        { ...mastery, mastery: { ...mastery.mastery!, options: Array(2).fill(mastery.mastery!.options[0]) } },
      ],
    },
  ],
  ['connected system', definition({ nodes: [node('a', { category: 'system', transit: false })] })],
  ['digest mismatch', { ...ordinary, digest: '0'.repeat(64) }],
];
for (const [kind, currency, scope] of [
  ['racial', 'racial', { raceId: 'r' }],
  ['condition', 'racial', { conditionId: 'c' }],
  ['ascendant', 'ascendant', { achievement: { id: 'a', mode: 'continuing' } }],
  ['divine', 'divine', {}],
] as const)
  invalid.push([kind + ' mastery', { ...ordinary, kind, currency, ...scope }]);
it.each(invalid)('refuses %s', (_label, data) => expect(() => loadGraph(data)).toThrow());
it('pins parsed definition content independently of mutable input', () => {
  const input: GraphInput = definition(),
    g = loadGraph(input);
  input.nodes[0]!.price = 1;
  expect(loadGraph(input).digest).toBe(g.digest);
  input.nodes[0]!.price = '5';
  expect(g.node('a').price).toBe(1n);
  expect(Object.isFrozen(g.nodes[0]!.effects)).toBe(true);
  expect(() => graphRegistry(g, g)).toThrow('duplicate graph revision');
  expect(loadGraph({ ...definition(), digest: g.digest }).digest).toBe(g.digest);
});
