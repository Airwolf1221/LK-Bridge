import { describe, it, expect } from 'vitest';
import { allocation, classprof, project, xiulian, strong } from '../../../src/progression/index.js';
import { stats, world, ordinary, level, training, proof, catalogue, abilities, defs } from './world.js';
describe('ordinary advancement', () => {
  it.each([
    ['Class', false, 7115n],
    ['Profession', false, 1365n],
    ['Class', true, 4615n],
    ['Profession', true, 2115n],
  ] as const)('%s shared=%s', (kind, shared, hp) => {
    const w = ordinary();
    w.send('classprof.entry', { id: kind === 'Class' ? 'Option A0' : 'Option B0' }, training);
    const checkpoints = kind === 'Class' ? [425n, 1565n, 3365n] : [375n, 565n, 865n];
    for (const [i, n] of [1, 20, 50].entries()) {
      level(w, 'primary', n);
      expect(w.s.hp.max).toBe(checkpoints[i]);
    }
    level(w, 'primary', 100, shared);
    expect(w.s.hp.max).toBe(hp);
    expect(w.s.model.primary?.kind).toBe(kind);
    expect(w.snap.events.filter((e) => e.type === 'core.replace')).toHaveLength(4);
    expect(project(w.snap, defs).values.progress.map((m) => m.current)).toEqual(['8', '4']);
  });
  it('separates the twenty exempt levels and banks a simultaneous gate once', () => {
    const w = ordinary();
    w.send('classprof.entry', { id: 'Option A0' }, training);
    level(w, 'primary', 60);
    w.send('classprof.secondary', { id: 'Option B0' }, training);
    level(w, 'secondary', 20);
    w.send('classprof.offer', { account: 'secondary', ids: ['Option B1'] }, training);
    const amount = { B: '100000', C: '1', S: '1', P: '1' };
    w.send(
      'classprof.awardBoth',
      { primary: amount, secondary: amount },
      proof('primary relevance', 'secondary relevance'),
    );
    expect(defs.model.xpCost(w.s, 'primary')).toBe(74420n);
    w.send('classprof.level', { account: 'primary' });
    expect(w.s.accounts.primary!.balance).toBe(25580n);
    expect(w.s.accounts.secondary).toEqual({ bank: 6615n, discarded: 3385n, balance: 0n });
    w.send('classprof.choose', { account: 'secondary', id: 'Option B1' }, training);
    expect(w.attempt('classprof.level', { account: 'secondary' }).event).toBeNull();
    level(w, 'primary', 63);
    w.send('classprof.level', { account: 'secondary' });
    expect(defs.model.levelTerm(w.s)).toBe(640n);
  });
  it('rebuilds through eligible choices and preserves Soul and the absolute deficit', () => {
    const w = ordinary();
    w.send('classprof.entry', { id: 'Option A0' }, training);
    level(w, 'primary', 90);
    w.send('classprof.secondary', { id: 'Option B0' }, training);
    level(w, 'secondary', 20);
    expect(w.s.hp.max).toBe(6365n);
    expect(defs.model.levelTerm(w.s)).toBe(900n);
    w.send('core.awaken', {}, proof('Soul awakening'));
    expect(w.s.ap?.max).toBe(250n);
    const change = { race: 'race B', spread: stats(5, 5, 5, 5, 5) };
    expect(w.attempt('core.raceChange', change).event).toBeNull();
    w.send('core.raceChange', change, proof('genuine race change'));
    expect(w.s.soul).toBe(true);
    w.send('core.damage', { amount: '1365' });
    const primary = ['Option A0', 'Option A1', 'Option A2'],
      secondary = ['Option B0', 'Option B1'];
    const list = (ids: string[], levels: number[]) =>
      ids.flatMap((id, i) =>
        Object.entries(catalogue.find((o) => o.id === id)!.grants)
          .filter(([k]) => Number(k) <= levels[i]!)
          .flatMap(([, v]) => v),
      );
    const used = { Passive: 0, Active: 0 };
    const decisions = [...list(primary, [20, 30, 35]), ...list(['Option B1'], [5])]
      .filter((id) => {
        const type = abilities.find((b) => b.id === id)!.type;
        return ++used[type] > (type === 'Passive' ? 8 : 4);
      })
      .map((id) => ({ id, forfeit: true }));
    const inputs = {
      primary: { ids: primary, levels: '85' },
      secondary: { ids: secondary, levels: '25' },
      decisions,
    };
    w.send('classprof.reconstitute', inputs, training);
    expect(w.s.model.primary?.level).toBe(85n);
    expect(w.s.hp).toEqual({ max: 6040n, current: 4675n });
    expect(w.s.accounts.primary!.balance).toBe(0n);
    expect(w.s.ap?.max).toBe(300n);
    expect(w.s.holdings).toHaveLength(16);
    expect(w.s.holdings.filter((h) => h.exempt)).toHaveLength(4);
    expect(w.attempt('classprof.reconstitute', inputs, training).event).toBeNull();
  });
  it.each([
    [80n, 30n],
    [100n, 10n],
  ])('rejects an invalid C90/E20 redistribution', (p, s) =>
    expect(() => allocation(90n, 20n, p, s)).toThrow(),
  );
  it('defers unused exempt credit', () => expect(allocation(90n, 20n, 90n, 0n)).toBe(20n));
  it('requires every declarative qualification', () => {
    const model = classprof([
      { ...catalogue[0]!, requirements: ['learned Buyu Dansi', 'compatible biology'] },
    ]);
    const w = world({ model, abilities });
    const all = ['genuine training', 'learned Buyu Dansi', 'compatible biology'];
    for (const missing of all)
      expect(
        w
          .attempt('classprof.entry', { id: 'Option A0' }, proof(...all.filter((r) => r !== missing)))
          .refusals.join(),
      ).toContain(missing);
  });
});
describe('cultivation', () => {
  // Test-only 40/30/30 allocation. No production split is supplied.
  const splits = Object.fromEntries(
    strong.map((n, i) => [
      String(i + 1),
      { ...stats(), STR: String((n * 4n) / 10n), AGI: String((n * 3n) / 10n), END: String((n * 3n) / 10n) },
    ]),
  );
  const opt = { id: 'Option A', splits, requirements: [] };
  it('awards eight packages and tracks both milestones and the ninth attempt', () => {
    const d = { model: xiulian([opt]), abilities: [] };
    const w = world(d);
    const att = proof('genuine training', 'pillar outcome');
    w.send('xiulian.attempt', { id: opt.id, success: false }, att);
    expect(w.s.model.pillars).toBe(0n);
    const hp = [4490n, 11090n, 20990n, 35840n, 56465n, 84515n, 122465n, 171965n, 171965n];
    let sum = 0n;
    for (let i = 1; i <= 9; i++) {
      w.send('xiulian.attempt', { id: opt.id, success: true }, att);
      sum += strong[i - 1] ?? 0n;
      expect(w.s.hp.max).toBe(5n * (7n * (7n + (sum * 3n) / 10n) + 3n * (8n + (sum * 4n) / 10n)));
      expect(w.s.hp.max).toBe(hp[i - 1]);
      expect(w.s.summary.counted).toBe(String(i < 9 ? 50 * i : 400));
      expect(w.s.ap?.max ?? 0n).toBe(i >= 3 ? 50n : 0n);
      expect(w.s.model.jinDan).toBe(i >= 5);
    }
    expect(w.attempt('xiulian.reconstitute', {}).event).toBeNull();
  });
  it.each([{}, { '1': stats(1) }])('refuses an undefined or incomplete split', (splits) => {
    const w = world({ model: xiulian([{ ...opt, splits: splits }]), abilities: [] });
    expect(
      w.attempt('xiulian.attempt', { id: opt.id, success: true }, proof('genuine training', 'pillar outcome'))
        .event,
    ).toBeNull();
  });
});

it('records failed First Transcendence without a Xiaolou or a pillar split', () => {
  const w = world({ model: xiulian([{ id: 'Unsplit', splits: {}, requirements: [] }]), abilities: [] });
  const att = proof('genuine training', 'pillar outcome');
  const before = structuredClone(w.s);
  w.send('xiulian.attempt', { success: false }, att);
  w.send('xiulian.attempt', { id: 'Unsplit', success: false }, att);
  expect(w.s).toEqual(before);
  expect(w.attempt('xiulian.attempt', { id: 'Unsplit', success: true }, att).event).toBeNull();
});
