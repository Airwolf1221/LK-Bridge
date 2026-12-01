import { z } from 'zod';
import { offerAbility } from '../../../src/progression/core/abilities.js';
import { contribute } from '../../../src/progression/core/mechanics.js';
import { flat } from '../../../src/progression/core/values.js';
import { expect } from 'vitest';
import { plan, replay } from '../../../src/progression/index.js';
import type { Ability, Definitions, Json, AdvancementModel } from '../../../src/progression/index.js';
export const stats = (STR = 0, AGI = 0, END = 0, INT = 0, MND = 0) => ({
  STR: String(STR),
  AGI: String(AGI),
  END: String(END),
  INT: String(INT),
  MND: String(MND),
});
export const proof = (...requirements: string[]) =>
  requirements.map((requirement) => ({ requirement, decidedBy: 'owner', evidence: ['fixture record'] }));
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
interface Tree {
  points: bigint;
  owned: string[];
  reset: boolean;
}
export const toy: AdvancementModel<Tree> = {
  id: 'toytree',
  actions: ['toytree.allocate', 'toytree.respec'],
  initial: () => ({ points: 2n, owned: [], reset: false }),
  levelTerm: () => 0n,
  cap: () => 2n,
  slots: () => ({ Passive: 2n, Active: 2n, exempt: 0n }),
  xpCost: () => 1n,
  gate: () => 'open',
  collections: (s) => ({ purchased: s.model.owned }),
  fields: (s) => ({ purchases: s.model.owned }),
  apply(ctx) {
    const { state: s, action: a, check } = ctx,
      t = s.model;
    if (a.type === 'toytree.respec') {
      check(!t.reset, 'already reset');
      s.contributions = s.contributions.filter((c) => c.source !== 'toytree');
      s.holdings = s.holdings.filter((h) => h.source !== 'toytree');
      s.model = { points: 2n, owned: [], reset: true };
      return;
    }
    check(s.adult, 'fixture allocation requires adulthood');
    const id = z.object({ id: z.enum(['A', 'B']) }).parse(a.inputs).id;
    check(t.points >= 1n && !t.owned.includes(id), 'insufficient points or duplicate');
    check(id === 'A' || t.owned.includes('A'), 'missing prerequisite');
    t.points--;
    t.owned.push(id);
    contribute(ctx, 'toytree', flat(1n));
    offerAbility(ctx, id, 'toytree', false);
  },
};

export const defs = { model: toy, abilities: [ability('A'), ability('B', 'Active')] };
export const baseWorld = () => world(defs);
