import type { SkillCharacter } from '../core/skill-character.js';
import type { Currency } from '../core/skill-xp.js';
import { requireRule } from '../core/values.js';
import type { Graph, Root, Fact, GraphRef, GraphResolver } from './definitions.js';

export interface Purchase extends GraphRef {
  nodeId: string;
  eventId: string;
  currency: Currency;
  price: bigint;
  choice?: string;
  basis?: 'skill-dependent' | 'independent';
}
export interface Evidence extends Fact {
  status: 'present' | 'absent' | 'unknown';
  ever: boolean;
  eventId: string;
}
export interface Investment {
  classId?: string;
  lives: string[];
  usedLives: string[];
  facts: Evidence[];
  conditions: { id: string; gain: string; used: boolean; present: boolean }[];
  purchases: Purchase[];
  removals: { purchase: Purchase; eventId: string; reason?: 'ROOTLESS' }[];
  revisions: GraphRef[];
  choices: string[];
}
export const emptyInvestment = (): Investment => ({
  lives: [],
  usedLives: [],
  facts: [],
  conditions: [],
  purchases: [],
  removals: [],
  revisions: [],
  choices: [],
});
export function checkRevision(s: SkillCharacter, g: GraphRef) {
  const pin = s.investment?.revisions.find((p) => p.graphId === g.graphId);
  requireRule(!pin || (pin.version === g.version && pin.digest === g.digest), 'GRAPH_MIGRATION_REQUIRED');
}
export function factRace(s: SkillCharacter, f: Fact) {
  return f.raceId ?? (f.kind === 'stage' || f.kind === 'subrace' ? s.race : undefined);
}
export function evidence(s: SkillCharacter, f: Fact) {
  const raceId = factRace(s, f);
  return s.investment?.facts.find((x) => x.kind === f.kind && x.id === f.id && x.raceId === raceId);
}
export function factReason(s: SkillCharacter, f: Fact, historical = false, possible = false) {
  if (f.raceId && s.race !== f.raceId) return ['RACE_MISMATCH'];
  const record = evidence(s, f);
  if (record?.status === 'present' || (historical && record?.ever)) return [];
  if (possible && (!record || record.status === 'unknown')) return [];
  const code = !record || record.status === 'unknown' ? 'FACT_UNKNOWN' : 'FACT_ABSENT';
  return [code + ':' + f.kind + ':' + f.id];
}
function classReasons(s: SkillCharacter, id: string, possible = false) {
  if (possible && !s.investment?.classId) return [];
  return s.investment?.classId === id ? [] : [s.investment?.classId ? 'CLASS_MISMATCH' : 'CLASS_UNKNOWN'];
}
function rootReasons(s: SkillCharacter, r: Root, possible: boolean) {
  const q = r.qualification;
  switch (q.type) {
    case 'tree':
      return [];
    case 'fact':
      return factReason(s, q.fact, r.mode === 'purchase-only', possible);
    case 'class':
      return classReasons(s, q.classId, possible);
    case 'mirror':
      return [
        ...classReasons(s, q.classId, possible),
        ...factReason(s, { kind: 'vocation', id: q.vocation }, false, possible),
      ];
    case 'centre': {
      const adept = classReasons(s, q.adeptClass, possible),
        pillar = factReason(s, { kind: 'pillar', id: q.firstPillar }, false, possible);
      return adept.length && pillar.length ? [...adept, ...pillar] : [];
    }
  }
}
function domainReasons(s: SkillCharacter, ids: string[], possible = false) {
  return ids.flatMap((id) => factReason(s, { kind: 'domain', id }, false, possible));
}
function treeReasons(s: SkillCharacter, g: Graph, possible: boolean) {
  switch (g.kind) {
    case 'racial':
      return s.race === g.raceId ? [] : ['RACE_MISMATCH'];
    case 'condition': {
      const c = s.investment?.conditions.find((c) => c.id === g.conditionId);
      return c?.present || (!c && possible) ? [] : [c ? 'CONDITION_ABSENT' : 'CONDITION_UNKNOWN'];
    }
    case 'ascendant':
      return factReason(
        s,
        { kind: 'achievement', id: g.achievement!.id },
        g.achievement!.mode === 'purchase-only',
        possible,
      );
    case 'divine':
      return [...(s.completed ? [] : ['APOTHEOSIS_REQUIRED']), ...domainReasons(s, g.domains, possible)];
    default:
      return [];
  }
}

// Each traversal records its originating root. An unowned neighbour is on the
// purchase frontier; only an owned transmitting node can extend it.
export function purchasePaths(s: SkillCharacter, g: Graph, possible = false) {
  checkRevision(s, g);
  const purchases = new Map(
    s.investment?.purchases.filter((p) => p.graphId === g.graphId).map((p) => [p.nodeId, p]),
  );
  const tree = treeReasons(s, g, possible);
  const roots = g.roots.map((r) => ({
    rootId: r.rootId,
    reasons: [...tree, ...rootReasons(s, r, possible)],
  }));
  const routes = new Map<string, string[]>();
  const rootIds = new Set(roots.map((r) => r.rootId));
  for (const r of roots) {
    if (r.reasons.length) continue;
    const queue = [r.rootId],
      visited = new Set(queue);
    function visit(id: string) {
      if (visited.has(id)) return;
      visited.add(id);
      const n = g.node(id);
      const via = routes.get(id) ?? [];
      via.push(r.rootId);
      routes.set(id, via);
      if (purchases.has(id) && n.category !== 'mastery' && !domainReasons(s, n.domains, possible).length)
        queue.push(id);
    }
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]!;
      for (const next of g.neighbours(id)) {
        if (rootIds.has(next)) continue;
        if (id === r.rootId || g.node(id).transit || g.node(next).mastery?.qualifiers.includes(id))
          visit(next);
      }
    }
  }
  function nodeState(id: string) {
    const n = g.node(id),
      purchase = purchases.get(id),
      via = routes.get(id) ?? [];
    const routeReasons = via.length ? [] : ['NO_ROOTED_PATH', ...new Set(roots.flatMap((r) => r.reasons))];
    const blocked = [
      ...(purchase ? ['ALREADY_OWNED'] : []),
      ...routeReasons,
      ...(n.category === 'system' ? ['SYSTEM_GRANT_ONLY'] : []),
      ...(s.currencies[g.currency].unspent < n.price ? ['INSUFFICIENT_POINTS'] : []),
      ...n.purchasePredicates.flatMap((f) => factReason(s, f)),
      ...domainReasons(s, n.domains),
    ];
    const choices = s.investment?.choices ?? [];
    if (
      g.kind === 'ascendant' &&
      !choices.includes(g.graphId) &&
      (choices.length >= 2 || BigInt(choices.length) >= s.treeChoices)
    )
      blocked.push('ASCENDANT_CHOICE_LIMIT');
    const ongoing = n.continuingPredicates.flatMap((f) => factReason(s, f));
    if (g.kind === 'divine') ongoing.push(...tree, ...domainReasons(s, n.domains));
    const selected = n.mastery?.options.find((o) => o.id === purchase?.choice);
    const effects = [...n.effects, ...(selected ? [selected.effect] : [])].map((effect) => {
      const reasons = [
        ...(purchase ? [] : ['NOT_OWNED']),
        ...ongoing,
        ...effect.applicability.flatMap((f) => factReason(s, f)),
      ];
      return { effect, active: !reasons.length, reasons: reasons.length ? reasons : ['ACTIVE'] };
    });
    const removal = s.investment?.removals.findLast(
      (row) => row.purchase.graphId === g.graphId && row.purchase.nodeId === id,
    );
    return {
      owned: !!purchase,
      ownershipReason: purchase ? 'OWNED' : removal ? 'REMOVED' : 'NOT_OWNED',
      purchase,
      removal,
      reachable: !!via.length,
      roots: via,
      reachabilityReasons: via.length ? ['ROOTED_PATH'] : routeReasons,
      eligible: !blocked.length,
      eligibilityReasons: blocked.length ? blocked : ['ELIGIBLE'],
      effects,
    };
  }
  return { roots, routes, nodeState };
}

// Build every pinned graph once before resolving improvements. An active grant
// can satisfy an ability target across trees, but cannot attest an owner fact.
export function graphViews(s: SkillCharacter, resolve: GraphResolver, inspect?: Graph) {
  const graphs = new Map((s.investment?.revisions ?? []).map((ref) => [ref.graphId, resolve(ref)]));
  if (inspect) {
    checkRevision(s, inspect);
    graphs.set(inspect.graphId, inspect);
  }
  const views = new Map([...graphs].map(([id, g]) => [id, purchasePaths(s, g)]));
  const abilities = new Set(
    s.investment?.facts.filter((f) => f.kind === 'ability' && f.status === 'present').map((f) => f.id),
  );
  for (const p of s.investment?.purchases ?? []) {
    for (const { effect, active } of views.get(p.graphId)!.nodeState(p.nodeId).effects)
      if (active && typeof effect.target === 'object' && effect.target.type === 'grant')
        abilities.add(effect.target.abilityId);
  }
  return (graphId: string) => {
    const view = views.get(graphId);
    requireRule(view, 'unknown graph');
    return {
      ...view,
      nodeState(id: string) {
        const state = view.nodeState(id);
        for (const row of state.effects) {
          const t = row.effect.target;
          if (
            row.active &&
            typeof t === 'object' &&
            t.type === 'improvement' &&
            !t.abilityIds.some((id) => abilities.has(id))
          ) {
            row.active = false;
            row.reasons = ['ABILITY_REQUIRED'];
          }
        }
        return state;
      },
      abilities,
    };
  };
}
export function graphView(s: SkillCharacter, g: Graph, resolve: GraphResolver) {
  return graphViews(s, resolve, g)(g.graphId);
}
