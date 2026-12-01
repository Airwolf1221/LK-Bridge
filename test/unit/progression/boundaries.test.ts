import { it, expect } from 'vitest';
import {
  classprof,
  allocation,
  disclosedAbilities,
  project,
  replay,
  plan,
  diff,
  xiulian,
} from '../../../src/progression/index.js';
import { award, awardInput } from '../../../src/progression/core/values.js';
import {
  world,
  ordinary,
  level,
  stats,
  ability,
  abilities,
  catalogue,
  defs,
  training,
  proof,
  relevant,
} from './world.js';
it.each([
  ['0.01', '1', '1'],
  ['3.1', '1', '1'],
  ['1', '0.4', '1'],
  ['1', '5.1', '1'],
  ['1', '1', '1.1'],
  ['1e0', '1', '1'],
])('rejects invalid XP factors', (C, S, P) => {
  expect(() => award(awardInput.parse({ B: '100', C, S, P }))).toThrow();
});
it('discounts only the remainder crossing a boundary and combines subsequent awards in one reserve', () => {
  const w = ordinary();
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 19);
  const give = (B: string) =>
    w.send('classprof.award', { account: 'primary', amount: { B, C: '1', S: '1', P: '1' } }, relevant);
  give('6000');
  w.send('classprof.level', { account: 'primary', offers: ['Option A1'] }, training);
  expect(w.s.accounts.primary!.bank).toBe(200n);
  give('40000');
  expect(w.s.accounts.primary!.bank).toBe(4200n);
  give('5000');
  expect(w.s.accounts.primary).toEqual({ balance: 0n, bank: 4410n, discarded: 290n });
});
it('reports all five rarity costs from the attained account level', () => {
  for (const [rarity, rate] of [
    ['Common', 10n],
    ['Uncommon', 15n],
    ['Rare', 20n],
    ['Very Rare', 30n],
    ['Legendary', 50n],
  ] as const) {
    const d = { model: classprof([{ ...catalogue[0]!, rarity }]), abilities };
    const w = world(d);
    w.send('classprof.entry', { id: 'Option A0' }, training);
    expect(d.model.xpCost(w.s, 'primary')).toBe(4n * rate);
  }
});
it('charges the destination type and an exempt descendant continues to use its original exemption', () => {
  const hidden = proof('hidden mastery feat', 'System offer');
  const make = (id: string, from: string) => ability(id, 'Active', { hidden: true, from: [from] });
  const d = {
    ...defs,
    abilities: [...abilities, make('Ability X', 'Ability A0-2'), make('Ability Y', 'Ability B0-0')],
  };
  const w = world(d);
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 50);
  expect(w.s.holdings.filter((h) => h.type === 'Active')).toHaveLength(4);
  expect(w.attempt('core.accept', { id: 'Ability X' }, hidden).event).toBeNull();
  expect(disclosedAbilities(w.snap, d).some((b) => b.id === 'Ability X')).toBe(false);
  w.send('core.accept', { id: 'Ability X', replace: 'Ability A0-1' }, hidden);
  w.send('classprof.secondary', { id: 'Option B0' }, training);
  w.send('core.accept', { id: 'Ability Y' }, hidden);
  expect(w.s.holdings.find((h) => h.id === 'Ability Y')?.exempt).toBe(true);
  expect(project(w.snap, d).values.progress.find((p) => p.key === 'Active')?.current).toBe('4');
});
it('refuses an out-of-type replacement and preserves the outstanding choice', () => {
  const w = ordinary();
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 50);
  w.send('classprof.offer', { account: 'primary', ids: ['Option A2'] }, training);
  w.send('classprof.choose', { account: 'primary', id: 'Option A2' }, training);
  expect(w.s.pending).toHaveLength(1);
  const id = w.s.pending[0]!.id;
  expect(w.attempt('core.replace', { id, replace: 'Ability A0-0' }).event).toBeNull();
  w.send('core.forfeit', { id });
  expect(w.s.holdings.some((b) => b.id === id)).toBe(false);
});
it('requires per-pillar evidence, for failed outcomes as well as successful ones', () => {
  const d = {
    model: xiulian([{ id: 'Option A', requirements: ['condition A'], splits: { '1': stats(100, 75, 75) } }]),
    abilities: [],
  };
  const w = world(d),
    all = ['genuine training', 'pillar outcome', 'condition A'];
  for (const r of all)
    expect(
      w
        .attempt('xiulian.attempt', { id: 'Option A', success: false }, proof(...all.filter((q) => q !== r)))
        .refusals.join(),
    ).toContain(r);
  expect(w.attempt('classprof.entry', { id: 'Option A0' }, training).event).toBeNull();
});
it('checks racial bounds and refuses an unauthorised adult allocation', () => {
  const none = replay([], defs);
  const act = {
    eventId: 'a',
    type: 'core.create',
    kumikanDate: 'fixture',
    inputs: { race: 'race A', spread: stats(1, 6, 6, 6, 6) },
  };
  expect(plan(none, act, [], defs).event).toBeNull();
  const s = plan(
    none,
    { ...act, inputs: { race: 'race A', spread: stats(5, 5, 5, 5, 5) } },
    [],
    defs,
  ).newState;
  const adult = { ...act, eventId: 'b', type: 'core.adulthood', inputs: stats(3, 2, 2) };
  expect(plan(s, adult, [], defs).event).toBeNull();
  expect(plan(s, { ...adult, inputs: stats(4, 1, 2) }, proof('biological adulthood'), defs).event).toBeNull();
  expect(
    plan(s, adult, [{ requirement: 'biological adulthood', decidedBy: 'owner', evidence: [] }], defs).event,
  ).toBeNull();
});
it.each([
  [80n, 0n, 80n, 20n],
  [90n, 15n, 90n, 20n],
  [90n, 19n, 85n, 25n],
  [100n, 20n, 100n, 21n],
])('rejects creation or conversion of E', (c, e, p, s) => expect(() => allocation(c, e, p, s)).toThrow());
it('refuses incomplete definitions and broken projection stamps', () => {
  expect(() => classprof([{ ...catalogue[0]!, grants: {} }])).toThrow();
  const w = world({ model: classprof(catalogue), abilities: [] });
  expect(w.attempt('classprof.entry', { id: 'Option A0' }, training).event).toBeNull();
  const a = project(w.snap, defs);
  expect(diff({ ...a, seq: 'unknown' }, a)).toBe('drift');
  expect(diff(null, a)).toBe('drift');
  expect(diff({ seq: '1', hash: 'x' }, a)).toBe('drift');
});

it('defers E20 on a P90/S0 rebuild, archives XP, and spends deferred credit only on a qualified secondary', () => {
  const w = ordinary();
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 90);
  w.send('classprof.secondary', { id: 'Option B0' }, training);
  level(w, 'secondary', 20);
  const give = (account: string, B: string) =>
    w.send('classprof.award', { account, amount: { B, C: '1', S: '1', P: '1' } }, relevant);
  give('primary', '5200');
  w.send('classprof.offer', { account: 'secondary', ids: ['Option B1'] }, training);
  give('secondary', '5000');
  w.send('core.raceChange', { race: 'race A', spread: stats(5, 5, 5, 5, 5) }, proof('genuine race change'));
  const active = abilities.filter(
    (b) => b.id.startsWith('Ability A') && b.type === 'Active' && b.id !== 'Ability A2-6',
  );
  const decisions = active.slice(4).map((b) => ({ id: b.id, forfeit: true }));
  w.send(
    'classprof.reconstitute',
    { primary: { ids: ['Option A0', 'Option A1', 'Option A2'], levels: '90' }, decisions },
    training,
  );
  expect(w.s.summary).toMatchObject({ C: '90', E: '20', deferred: '20' });
  expect(w.s.model.secondary).toBeNull();
  expect(w.s.model.archive[0]!.accounts.primary!.balance).toBe(5200n);
  expect(w.s.model.archive[0]!.accounts.secondary!.bank).toBe(500n);
  expect(w.s.accounts.primary!.balance).toBe(0n);
  w.send('classprof.secondary', { id: 'Option B0' }, training);
  for (let n = 2; n <= 20; n++) w.send('classprof.useDeferred', { account: 'secondary' });
  expect(w.s.summary).toMatchObject({ C: '90', E: '20', deferred: '0' });
  expect(w.attempt('classprof.useDeferred', { account: 'secondary' }).event).toBeNull();
});
it('retains credit when a separately established lower cap makes reconstruction unresolved', () => {
  const w = ordinary();
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 3);
  w.send('core.raceChange', { race: 'race A', spread: stats(5, 5, 5, 5, 5) }, proof('genuine race change'));
  w.send('core.observe', { key: 'independent cap', value: '2' }, proof('observed independent cap'));
  expect(w.s.cap).toBe(2n);
  expect(
    w.attempt(
      'classprof.reconstitute',
      { primary: { ids: ['Option A0'], levels: '3' }, decisions: [] },
      training,
    ).event,
  ).toBeNull();
  expect(w.s.summary.C).toBe('3');
  expect(w.s.raceChange).toBeTruthy();
});
it('rebuilds the second ordinary numerical scenario including the magical pool', () => {
  const options = catalogue.map((o) => (o.id === 'Option B2' ? { ...o, growth: stats(0, 1, 0, 1, 2) } : o));
  const w = world({ model: classprof(options), abilities });
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 70);
  w.send('classprof.secondary', { id: 'Option B0' }, training);
  level(w, 'secondary', 20);
  w.send('core.awaken', {}, proof('Soul awakening'));
  w.send('core.raceChange', { race: 'race A', spread: stats(5, 5, 5, 5, 5) }, proof('genuine race change'));
  const active = abilities.filter(
    (b) =>
      b.id.startsWith('Ability B') &&
      b.type === 'Active' &&
      !['Ability B2-4', 'Ability B2-5', 'Ability B2-6'].includes(b.id),
  );
  w.send(
    'classprof.reconstitute',
    {
      primary: { ids: ['Option B0', 'Option B1', 'Option B2'], levels: '70' },
      secondary: { ids: ['Option A0'], levels: '20' },
      decisions: active.slice(4).map((b) => ({ id: b.id, forfeit: true })),
    },
    training,
  );
  expect(w.s.hp.max).toBe(2065n);
  expect(w.s.ap?.max).toBe(830n);
  expect(w.s.holdings).toHaveLength(15);
});
it('computes the optional Soul pool at each ordinary stage', () => {
  const w = ordinary();
  w.send('core.awaken', {}, proof('Soul awakening'));
  w.send('classprof.entry', { id: 'Option B0' }, training);
  for (const [n, ap] of [
    [1, 60n],
    [20, 250n],
    [50, 550n],
    [100, 1050n],
  ] as const) {
    level(w, 'primary', n);
    expect(w.s.ap?.max).toBe(ap);
  }
  expect(w.s.cap).toBe(300n);
  w.send('core.observe', { key: 'divine completion', value: true }, proof('observed divine completion'));
  expect(w.s.cap).toBe(500n);
});
it('refuses partial simultaneous evidence without crediting either account', () => {
  const w = ordinary();
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 3);
  w.send('classprof.secondary', { id: 'Option B0' }, training);
  const amount = { B: '500', C: '1', S: '1', P: '1' };
  for (const r of ['primary', 'secondary'])
    expect(
      w.attempt('classprof.awardBoth', { primary: amount, secondary: amount }, proof(r + ' relevance')).event,
    ).toBeNull();
  expect(w.s.accounts.primary!.balance).toBe(0n);
});
it('opens the next qualified stage at 100 only after the counted cap increases', () => {
  const id = 'Option C',
    old = 'Option A2';
  const chain = catalogue.map((o) => (o.id === old ? { ...o, successors: [id] } : o));
  const next = {
    ...catalogue[2]!,
    id,
    stage: '3',
    growth: stats(2, 2, 2),
    predecessors: [old],
    successors: [],
    grants: Object.fromEntries(
      Object.entries(catalogue[2]!.grants).map(([k, ids]) => [k, ids.map((v) => 'extra ' + v)]),
    ),
  };
  const extra = Object.values(next.grants)
    .flat()
    .map((id) => ability(id));
  const d = { model: classprof([...chain, next]), abilities: [...abilities, ...extra] };
  const w = world(d);
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 100);
  expect(w.attempt('classprof.offer', { account: 'primary', ids: [id] }, training).event).toBeNull();
  w.send('classprof.award', { account: 'primary', amount: { B: '2000', C: '1', S: '1', P: '1' } }, relevant);
  expect(w.s.accounts.primary!.bank).toBe(0n);
  expect(w.s.accounts.primary!.discarded).toBe(2000n);
  w.send('core.awaken', {}, proof('Soul awakening'));
  w.send('classprof.offer', { account: 'primary', ids: [id] }, training);
  w.send('classprof.choose', { account: 'primary', id }, training);
  expect(w.s.model.primary?.local).toBe(0n);
  expect(w.s.hp.max).toBe(7115n);
});
it('accumulates earned ordinary growth through all eight comparison milestones', () => {
  const splits = [
    [1, 1, 1],
    [1, 1, 1],
    [2, 1, 1],
    [2, 2, 2],
    [3, 3, 2],
    [4, 3, 3],
    [4, 4, 4],
    [5, 5, 4],
    [6, 5, 5],
  ] as const;
  const totals = [150n, 350n, 650n, 1050n, 1550n, 2150n, 2850n, 3650n];
  const options = splits.map(([a, b, c], i) => {
    const template = catalogue[Math.min(i, 2)]!;
    return {
      ...template,
      id: 'Option ' + i,
      stage: String(i),
      rarity: 'Common' as const,
      growth: stats(a, b, c),
      predecessors: i ? ['Option ' + (i - 1)] : [],
      successors: ['Option ' + (i + 1)],
      grants: Object.fromEntries(
        Object.entries(template.grants).map(([k, ids]) => [
          k,
          ids.map((_, j) => ['Ability', i, k, j].join(' ')),
        ]),
      ),
    };
  });
  const d = {
    model: classprof(options),
    abilities: options.flatMap((o) =>
      Object.values(o.grants)
        .flat()
        .map((id) => ability(id)),
    ),
  };
  const w = world(d);
  w.send(
    'core.observe',
    { key: 'divine completion', value: true, scope: 'person' },
    proof('observed divine completion'),
  );
  w.send('classprof.entry', { id: 'Option 0' }, training);
  const settle = () => {
    while (w.s.pending.length) w.send('core.forfeit', { id: w.s.pending[0]!.id });
  };
  for (const [i, o] of options.entries()) {
    if (i) {
      w.send('classprof.offer', { account: 'primary', ids: [o.id] }, training);
      w.send('classprof.choose', { account: 'primary', id: o.id }, training);
      settle();
    }
    const start = w.s.model.primary!.level;
    const end = start + BigInt(o.stageLength) - w.s.model.primary!.local;
    let budget = 0n;
    for (let n = start + 1n; n <= end; n++) budget += 10n * n * n;
    w.send(
      'classprof.award',
      { account: 'primary', amount: { B: String(budget), C: '1', S: '1', P: '1' } },
      relevant,
    );
    while (w.s.model.primary!.level < end) {
      w.send('classprof.level', { account: 'primary' });
      settle();
    }
    if (i) expect(Object.values(w.s.stats).reduce((a, b) => a + b) - 32n).toBe(totals[i - 1]);
  }
  expect(w.s.summary.C).toBe('400');
});
