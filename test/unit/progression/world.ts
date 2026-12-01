import { expect } from 'vitest';
import { classprof, plan, replay } from '../../../src/progression/index.js';
import type { Ability, Definitions, Json, Option } from '../../../src/progression/index.js';
export const stats = (STR = 0, AGI = 0, END = 0, INT = 0, MND = 0) => ({
  STR: String(STR),
  AGI: String(AGI),
  END: String(END),
  INT: String(INT),
  MND: String(MND),
});
export const proof = (...requirements: string[]) =>
  requirements.map((requirement) => ({ requirement, decidedBy: 'owner', evidence: ['fixture record'] }));
export const training = proof('genuine training');
export const relevant = proof('path relevance');
export function world<M>(d: Definitions<M>) {
  let snap = replay([], d);
  function attempt(type: string, inputs: Json, attestations = proof(), supersedes?: string) {
    return plan(
      snap,
      {
        eventId: 'event-' + String(snap.events.length + 1),
        type,
        inputs,
        kumikanDate: 'fixture date',
        ...(supersedes ? { supersedes } : {}),
      },
      attestations,
      d,
    );
  }
  function send(...args: Parameters<typeof attempt>) {
    const result = attempt(...args);
    expect(result.refusals).toEqual([]);
    snap = result.newState;
    return result.event!;
  }
  send('core.create', { race: 'human' });
  send('core.adulthood', stats(3, 2, 2), proof('biological adulthood'));
  return {
    attempt,
    send,
    get snap() {
      return snap;
    },
    get s() {
      return snap.state;
    },
  };
}
export function ability(
  id: string,
  type: Ability['type'] = 'Passive',
  extra: Partial<Ability> = {},
): Ability {
  return {
    id,
    type,
    costs: { ap: '0', stamina: '0' },
    hidden: false,
    from: [],
    exclusiveWith: [],
    requirements: [],
    ...extra,
  };
}
export const catalogue: Option[] = [];
export const abilities: Ability[] = [];
for (const [index, kind] of (['Class', 'Profession'] as const).entries()) {
  for (let stage = 0; stage < 3; stage++) {
    const label = index === 0 ? 'A' : 'B';
    const id = 'Option ' + label + stage,
      prefix = 'Ability ' + label + stage + '-';
    const types = ['PAPA', 'PAPPA', 'APPAAPP'][stage]!.split('');
    // Across the three fixtures there are nine passive and seven active offers.
    const ids = types.map((t, n) => {
      const id = prefix + n;
      abilities.push(ability(id, t === 'P' ? 'Passive' : 'Active'));
      return id;
    });
    const grants: Record<string, string[]> = { [stage === 0 ? '1' : '0']: ids.slice(0, 2) };
    ids.slice(2).forEach((v, i) => (grants[String((i + 1) * 10)] = [v]));
    catalogue.push({
      id,
      kind,
      stage: String(stage),
      stageLength: String([20, 30, 50][stage]),
      rarity: index === 1 && stage === 1 ? 'Uncommon' : stage === 2 ? 'Rare' : 'Common',
      soulRequired: false,
      requirements: [],
      growth: index === 0 ? stats(stage === 2 ? 2 : 1, 1, 1) : stats(0, stage === 2 ? 2 : 1, 0, 1, 1),
      grants,
      predecessors: stage ? ['Option ' + label + (stage - 1)] : [],
      successors: stage === 2 ? [] : ['Option ' + label + (stage + 1), ...(stage === 1 ? ['Option B'] : [])],
    });
  }
}
catalogue.push({
  ...catalogue[2]!,
  id: 'Option B',
  kind: 'Shared',
  growth: stats(1, 2, 0, 0, 1),
  predecessors: ['Option A1', 'Option B1'],
});
export const defs = { model: classprof(catalogue), abilities };
export function ordinary() {
  return world(defs);
}
export type World = ReturnType<typeof ordinary>;
export function resolve(w: World) {
  while (w.s.pending.length) {
    const offer = w.s.pending[0]!,
      ability = abilities.find((b) => b.id === offer.id)!;
    const old = w.s.holdings.find((h) => h.exempt === offer.exempt && h.type === ability.type)!;
    w.send('core.replace', { id: offer.id, replace: old.id });
  }
}
export function level(w: World, r: 'primary' | 'secondary', target: number, shared = false) {
  let p = w.s.model[r]!;
  while (p.level < BigInt(target)) {
    const opt = catalogue.find((o) => o.id === p.id)!;
    if (p.local === BigInt(opt.stageLength)) {
      const id = shared && opt.stage === '1' ? 'Option B' : opt.successors[0]!;
      w.send('classprof.offer', { account: r, ids: [id] }, training);
      w.send('classprof.choose', { account: r, id }, training);
    }
    resolve(w);
    const price = defs.model.xpCost(w.s, r);
    const need = price - w.s.accounts[r]!.balance - w.s.accounts[r]!.bank;
    if (need > 0n)
      w.send(
        'classprof.award',
        { account: r, amount: { B: String(need), C: '1', S: '1', P: '1' } },
        relevant,
      );
    w.send('classprof.level', { account: r });
    resolve(w);
    p = w.s.model[r]!;
  }
}
