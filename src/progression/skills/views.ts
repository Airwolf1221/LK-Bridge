import { ledgerRules, type SkillSnapshot } from '../core/skill-ledger.js';
import { project, spendable } from '../core/skill-resources.js';
import type { Graph, GraphResolver } from './definitions.js';
import { skillEffectProvider } from './effects.js';
import { graphView } from './state.js';

export function skillProjection(
  snap: SkillSnapshot,
  graphs: readonly Graph[],
  resolve: GraphResolver,
  rules = ledgerRules(snap),
) {
  const s = snap.state;
  if (!s) return null;
  const provider = skillEffectProvider(s, resolve, rules);
  const nodes = graphs.flatMap((g) => {
    const view = graphView(s, g, resolve);
    return g.nodes.map((n) => ({ graphId: g.graphId, nodeId: n.nodeId, ...view.nodeState(n.nodeId) }));
  });
  function resource(pool: 'hp' | 'ap' | 'sta') {
    const anchor = s!.pools[pool];
    try {
      const exact = project(pool, anchor, s!.now, () => rules);
      return {
        ...exact,
        ...(rules.rounding?.currentPool === 'floor-once'
          ? { value: spendable(exact.value, rules), remainder: 0n }
          : {}),
        unresolved: null,
      };
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !['UNKNOWN_ENVIRONMENT', 'DIVINE_RECOVERY_UNAVAILABLE'].includes(error.message)
      )
        throw error;
      return { max: anchor.max, value: null, unresolved: error.message };
    }
  }
  return {
    now: s.now,
    race: s.race,
    ...(s.variant ? { variant: s.variant } : {}),
    classId: s.investment?.classId,
    lives: s.investment?.lives ?? [],
    usedLives: s.investment?.usedLives ?? [],
    facts: s.investment?.facts ?? [],
    conditions: s.investment?.conditions ?? [],
    xp: s.xp,
    balances: s.currencies,
    purchases: s.investment?.purchases ?? [],
    removals: s.investment?.removals ?? [],
    nodes,
    stats: s.stats,
    attributeBonuses: provider.stats,
    effects: {
      base: s.effects,
      modifiers: provider.modifiers,
      abilities: provider.abilities,
      resources: provider.effects(),
    },
    resources: { hp: resource('hp'), ap: resource('ap'), sta: resource('sta') },
    actions: s.actions,
    soul: s.soul,
    completed: s.completed,
    treeChoices: s.treeChoices,
    choices: s.investment?.choices ?? [],
    awards: s.awards,
  };
}
export type SkillProjection = ReturnType<typeof skillProjection>;

// Build both holder surfaces from the same allowlist. Author reasons, predicates,
// evidence sources and unselected evolution definitions never enter this DTO.
export function holderView(projection: SkillProjection, graphs: readonly Graph[]) {
  if (!projection) return null;
  const nodes = projection.nodes
    .filter((n) => n.owned || !graphs.find((g) => g.graphId === n.graphId)!.node(n.nodeId).hiddenOffer)
    .map((n) => ({
      graphId: n.graphId,
      nodeId: n.nodeId,
      owned: n.owned,
      eligible: n.eligible,
      reachable: n.reachable,
      activeEffects: n.effects.filter((e) => e.active).length,
    }));
  return {
    xp: projection.xp,
    balances: Object.fromEntries(Object.entries(projection.balances).map(([c, a]) => [c, a.unspent])),
    resources: projection.resources,
    nodes,
  };
}
export function holderSearch(view: ReturnType<typeof holderView>) {
  return view?.nodes.map(({ graphId, nodeId }) => ({ graphId, nodeId })) ?? [];
}
