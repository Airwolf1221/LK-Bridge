import { z } from 'zod';
import { skillsV1, type RuleSet } from '../core/skill-rules.js';
import { digest, name, nat, requireRule, statKeys } from '../core/values.js';

export const fact = z.strictObject({
  kind: z.enum([
    'vocation',
    'pillar',
    'achievement',
    'subrace',
    'stage',
    'faculty',
    'domain',
    'ability',
    'discipline',
  ]),
  id: name,
  raceId: name.optional(),
});
export type Fact = z.infer<typeof fact>;
const mode = z.enum(['continuing', 'purchase-only']);
const qualification = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('class'), classId: name }),
  z.strictObject({ type: z.literal('mirror'), classId: name, vocation: name }),
  z.strictObject({ type: z.literal('centre'), adeptClass: name, firstPillar: name }),
  z.strictObject({ type: z.literal('fact'), fact }),
  z.strictObject({ type: z.literal('tree') }),
]);
const ability = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('grant'), abilityId: name }),
  z.strictObject({
    type: z.literal('improvement'),
    abilityIds: z.array(name).min(1),
    change: name,
    evolution: z
      .strictObject({ outcome: z.enum(['replacement', 'additional-mode']), abilityId: name })
      .optional(),
  }),
]);
const target = z.union([z.enum([...statKeys, 'SKL_HP', 'SKL_AP', 'SKL_STA', 'apRate', 'staRate']), ability]);
const effect = z.strictObject({
  target,
  stackGroup: z.enum(['skill', 'system', 'mastery']),
  kind: z.enum(['flat', 'percent']),
  value: z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d{1,12})?$/),
  applicability: z.array(fact),
});
export type Effect = z.infer<typeof effect>;
const node = z.strictObject({
  nodeId: name,
  category: z.enum(['minor', 'ability', 'improvement', 'mastery', 'signature', 'system']),
  price: z.union([nat, z.int().transform(BigInt)]).refine((n) => n > 0n),
  transit: z.boolean(),
  hiddenOffer: z.literal(true).optional(),
  lkRef: z
    .string()
    .regex(/^[a-z](?:[a-z0-9]{7}|[a-z0-9]{23})$/)
    .optional(),
  purchasePredicates: z.array(fact),
  continuingPredicates: z.array(fact),
  domains: z.array(name).default([]),
  effects: z.array(effect),
  mastery: z
    .strictObject({
      qualifiers: z.array(name).min(1),
      options: z.array(z.strictObject({ id: name, effect })).min(1),
    })
    .optional(),
});
export const graphRef = z.strictObject({
  graphId: name,
  version: name,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
export type GraphRef = z.infer<typeof graphRef>;
const definition = z.strictObject({
  graphId: name,
  version: name,
  digest: graphRef.shape.digest.optional(),
  kind: z.enum(['combat', 'profession', 'racial', 'condition', 'ascendant', 'divine']),
  currency: z.enum(['ordinary', 'racial', 'ascendant', 'divine']),
  raceId: name.optional(),
  conditionId: name.optional(),
  achievement: z.strictObject({ id: name, mode }).optional(),
  domains: z.array(name).default([]),
  roots: z.array(z.strictObject({ rootId: name, qualification, mode })).min(1),
  nodes: z.array(node).min(1),
  edges: z.array(z.tuple([name, name])),
});
export type GraphInput = z.input<typeof definition>;
export type Node = z.output<typeof node>;
export type Root = z.output<typeof definition>['roots'][number];

function unique(ids: string[]) {
  requireRule(new Set(ids).size === ids.length, 'duplicate id');
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

// Edges have local endpoints. A Mastery's qualifiers are implicit terminal links;
// explicitly drawing those links has the same meaning.
export function loadGraph(input: unknown, rules = skillsV1) {
  const { digest: supplied, ...g } = definition.parse(input);
  const hash = digest(g);
  requireRule(!supplied || hash === supplied, 'graph digest mismatch');
  const ordinary = g.kind === 'combat' || g.kind === 'profession';
  const currency = ordinary ? 'ordinary' : g.kind === 'condition' ? 'racial' : g.kind;
  requireRule(g.currency === currency, 'graph currency mismatch');
  requireRule(
    (g.kind === 'racial') === !!g.raceId &&
      (g.kind === 'condition') === !!g.conditionId &&
      (g.kind === 'ascendant') === !!g.achievement &&
      (g.kind === 'divine' || !g.domains.length),
    'invalid tree scope',
  );
  const roots = g.roots.map((r) => r.rootId);
  unique([...roots, ...g.nodes.map((n) => n.nodeId)]);
  unique(g.domains);
  const nodes = new Map(g.nodes.map((n) => [n.nodeId, n]));
  const adjacent = new Map([...roots, ...nodes.keys()].map((id) => [id, new Set<string>()]));
  for (const r of g.roots) {
    requireRule(!ordinary || r.qualification.type !== 'tree', 'ordinary entry needs qualification');
    requireRule(
      r.mode === 'continuing' || r.qualification.type === 'fact',
      'purchase-only entry needs an attested fact',
    );
  }
  for (const n of g.nodes) {
    requireRule(!n.domains.length || g.kind === 'divine', 'Domain junction outside Divine tree');
    unique(n.domains);
    requireRule(n.category !== 'system' || (ordinary && !n.transit), 'invalid system node');
    requireRule((n.category === 'mastery') === !!n.mastery, 'invalid mastery definition');
    if (n.mastery) {
      requireRule(
        g.currency === 'ordinary' && n.price === 1n && !n.transit && !n.effects.length,
        'invalid mastery',
      );
      unique(n.mastery.qualifiers);
      unique(n.mastery.options.map((o) => o.id));
      for (const q of n.mastery.qualifiers) {
        const qualifier = nodes.get(q);
        requireRule(
          qualifier && !['mastery', 'system'].includes(qualifier.category),
          'invalid mastery qualifier',
        );
      }
    }
    for (const e of [...n.effects, ...(n.mastery?.options.map((o) => o.effect) ?? [])]) {
      if (typeof e.target === 'string' && !e.target.endsWith('Rate') && e.kind === 'flat')
        requireRule(!e.value.includes('.'), 'integral flat required');
      if (typeof e.target === 'object' && e.target.type === 'improvement') unique(e.target.abilityIds);
    }
  }
  validateGraphRules(g, rules);
  for (const [a, b] of g.edges) {
    requireRule(
      a !== b && adjacent.has(a) && adjacent.has(b) && (nodes.has(a) || nodes.has(b)),
      'invalid local edge',
    );
    requireRule(!adjacent.get(a)!.has(b), 'duplicate edge');
    for (const [id, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const n = nodes.get(id);
      requireRule(
        n?.category !== 'system' && (!n?.mastery || n.mastery.qualifiers.includes(other)),
        'invalid terminal edge',
      );
      adjacent.get(id)!.add(other);
    }
  }
  for (const n of g.nodes)
    for (const q of n.mastery?.qualifiers ?? []) {
      adjacent.get(q)!.add(n.nodeId);
      adjacent.get(n.nodeId)!.add(q);
    }
  const lists = new Map([...adjacent].map(([id, ends]) => [id, Object.freeze([...ends])]));
  return freeze({
    ...g,
    digest: hash,
    node: (id: string) => {
      const n = nodes.get(id);
      requireRule(n, 'unknown node');
      return n;
    },
    neighbours: (id: string) => lists.get(id) ?? [],
  });
}
export type Graph = ReturnType<typeof loadGraph>;
export function validateGraphRules(g: { nodes: readonly Node[] }, rules: RuleSet) {
  if (rules.rounding?.poolMaximum === 'floor-once') return;
  for (const n of g.nodes)
    for (const e of [...n.effects, ...(n.mastery?.options.map((o) => o.effect) ?? [])])
      requireRule(
        e.kind !== 'percent' || typeof e.target !== 'string' || !e.target.startsWith('SKL_'),
        'no approved rounding rule',
      );
}
export function graphRegistry(...graphs: Graph[]) {
  const key = (g: Pick<GraphRef, 'graphId' | 'version'>) => JSON.stringify([g.graphId, g.version]);
  const byRevision = new Map(graphs.map((g) => [key(g), g]));
  requireRule(graphs.length === byRevision.size, 'duplicate graph revision');
  return (ref: GraphRef) => {
    const g = byRevision.get(key(ref));
    requireRule(g && g.digest === ref.digest, 'unknown graph revision or digest');
    return g;
  };
}
export type GraphResolver = ReturnType<typeof graphRegistry>;
export const noGraphs = graphRegistry();
