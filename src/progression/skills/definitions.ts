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

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

/**
 * One broken rule of a definition (T1, ADR 0090). `rule` is the engine's own reason, the same text `loadGraph` throws;
 * `schema` marks a shape the definition's schema refuses (its `message` and `path`). The subject says which element the
 * rule concerns, so the Skill Tree Builder can show it on the canvas.
 */
export interface GraphIssue {
  readonly rule: string;
  readonly message?: string;
  readonly path?: readonly (string | number)[];
  readonly node?: string;
  readonly root?: string;
  readonly edge?: readonly [string, string];
}
type Subject = Omit<GraphIssue, 'rule' | 'message' | 'path'>;
/** A rule check: true when it holds. The strict check throws the rule's reason instead of returning false. */
export type RuleCheck = (condition: unknown, reason: string, at?: Subject) => boolean;
const strict: RuleCheck = (condition, reason) => {
  requireRule(condition, reason);
  return true;
};

function duplicates(ids: readonly string[]) {
  const seen = new Set<string>(),
    twice = new Set<string>();
  for (const id of ids) (seen.has(id) ? twice : seen).add(id);
  return [...twice];
}
function unique(check: RuleCheck, ids: readonly string[], at: (id: string) => Subject = () => ({})) {
  const twice = duplicates(ids);
  for (const id of twice) check(false, 'duplicate id', at(id));
  return !twice.length;
}

type Parsed = z.output<typeof definition>;

// Edges have local endpoints. A Mastery's qualifiers are implicit terminal links;
// explicitly drawing those links has the same meaning.
function examine(parsed: Parsed, rules: RuleSet, check: RuleCheck) {
  const { digest: supplied, ...g } = parsed;
  const hash = digest(g);
  check(!supplied || hash === supplied, 'graph digest mismatch');
  const ordinary = g.kind === 'combat' || g.kind === 'profession';
  const currency = ordinary ? 'ordinary' : g.kind === 'condition' ? 'racial' : g.kind;
  check(g.currency === currency, 'graph currency mismatch');
  check(
    (g.kind === 'racial') === !!g.raceId &&
      (g.kind === 'condition') === !!g.conditionId &&
      (g.kind === 'ascendant') === !!g.achievement &&
      (g.kind === 'divine' || !g.domains.length),
    'invalid tree scope',
  );
  const roots = g.roots.map((r) => r.rootId);
  const rootSet = new Set(roots);
  unique(check, [...roots, ...g.nodes.map((n) => n.nodeId)], (id) =>
    rootSet.has(id) ? { root: id } : { node: id },
  );
  unique(check, g.domains);
  const nodes = new Map(g.nodes.map((n) => [n.nodeId, n]));
  const adjacent = new Map([...roots, ...nodes.keys()].map((id) => [id, new Set<string>()]));
  for (const r of g.roots) {
    const at = { root: r.rootId };
    check(!ordinary || r.qualification.type !== 'tree', 'ordinary entry needs qualification', at);
    check(
      r.mode === 'continuing' || r.qualification.type === 'fact',
      'purchase-only entry needs an attested fact',
      at,
    );
  }
  for (const n of g.nodes) {
    const at = { node: n.nodeId };
    check(!n.domains.length || g.kind === 'divine', 'Domain junction outside Divine tree', at);
    unique(check, n.domains, () => at);
    check(n.category !== 'system' || (ordinary && !n.transit), 'invalid system node', at);
    check((n.category === 'mastery') === !!n.mastery, 'invalid mastery definition', at);
    if (n.mastery) {
      check(
        g.currency === 'ordinary' && n.price === 1n && !n.transit && !n.effects.length,
        'invalid mastery',
        at,
      );
      unique(check, n.mastery.qualifiers, () => at);
      unique(
        check,
        n.mastery.options.map((o) => o.id),
        () => at,
      );
      for (const q of n.mastery.qualifiers) {
        const qualifier = nodes.get(q);
        check(
          qualifier && !['mastery', 'system'].includes(qualifier.category),
          'invalid mastery qualifier',
          at,
        );
      }
    }
    for (const e of [...n.effects, ...(n.mastery?.options.map((o) => o.effect) ?? [])]) {
      if (typeof e.target === 'string' && !e.target.endsWith('Rate') && e.kind === 'flat')
        check(!e.value.includes('.'), 'integral flat required', at);
      if (typeof e.target === 'object' && e.target.type === 'improvement')
        unique(check, e.target.abilityIds, () => at);
    }
  }
  validateGraphRules(g, rules, check);
  for (const [a, b] of g.edges) {
    const edge = [a, b] as const;
    if (
      !check(
        a !== b && adjacent.has(a) && adjacent.has(b) && (nodes.has(a) || nodes.has(b)),
        'invalid local edge',
        { edge },
      )
    )
      continue;
    if (!check(!adjacent.get(a)!.has(b), 'duplicate edge', { edge })) continue;
    for (const [id, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const n = nodes.get(id);
      check(
        n?.category !== 'system' && (!n?.mastery || n.mastery.qualifiers.includes(other)),
        'invalid terminal edge',
        { edge, node: id },
      );
      adjacent.get(id)!.add(other);
    }
  }
  for (const n of g.nodes)
    for (const q of n.mastery?.qualifiers ?? []) {
      adjacent.get(q)?.add(n.nodeId);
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

export function loadGraph(input: unknown, rules = skillsV1) {
  return examine(definition.parse(input), rules, strict);
}
export type Graph = ReturnType<typeof loadGraph>;

/**
 * Every broken rule of a definition at once, for the Skill Tree Builder (T1, ADR 0090): the same checks as
 * `loadGraph`, run by the same code, but recorded instead of thrown. Where the schema refuses an element (a node, a
 * root or an edge), that element and the edges touching it are left out and the rest is still checked; the graph is
 * returned whenever the definition's own fields parse, so reachability can be worked out on what remains.
 */
export function inspectGraph(input: unknown, rules: RuleSet = skillsV1) {
  const issues: GraphIssue[] = [];
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const list = (key: string) => (Array.isArray(raw[key]) ? (raw[key] as unknown[]) : []);
  const idOf = (key: string, i: number) => {
    const item = list(key)[i] as Record<string, unknown> | undefined;
    const id = key === 'nodes' ? item?.nodeId : key === 'roots' ? item?.rootId : undefined;
    return typeof id === 'string' ? id : undefined;
  };
  let parsed = definition.safeParse(input);
  if (!parsed.success) {
    const dropped = { nodes: new Set<number>(), roots: new Set<number>(), edges: new Set<number>() };
    let fatal = false;
    for (const i of parsed.error.issues) {
      const [key, index] = i.path;
      const subject: Subject = {};
      if ((key === 'nodes' || key === 'roots' || key === 'edges') && typeof index === 'number') {
        dropped[key].add(index);
        const id = idOf(key, index);
        if (key === 'nodes' && id) Object.assign(subject, { node: id });
        if (key === 'roots' && id) Object.assign(subject, { root: id });
        const e = list('edges')[index];
        if (key === 'edges' && Array.isArray(e))
          Object.assign(subject, { edge: [String(e[0]), String(e[1])] });
      } else fatal = true;
      issues.push({
        rule: 'schema',
        message: i.message,
        path: i.path.map((p) => (typeof p === 'symbol' ? String(p) : p)),
        ...subject,
      });
    }
    if (fatal) return { issues, graph: undefined };
    const gone = new Set<string>();
    for (const key of ['nodes', 'roots'] as const)
      for (const i of dropped[key]) {
        const id = idOf(key, i);
        if (id) gone.add(id);
      }
    const kept = (key: 'nodes' | 'roots') => list(key).filter((_, i) => !dropped[key].has(i));
    parsed = definition.safeParse({
      ...raw,
      nodes: kept('nodes'),
      roots: kept('roots'),
      edges: list('edges').filter(
        (e, i) => !dropped.edges.has(i) && !(Array.isArray(e) && e.some((end) => gone.has(String(end)))),
      ),
    });
    if (!parsed.success) {
      // Nothing left to check by (no node or no root survived): the schema issues above are the report.
      return { issues, graph: undefined };
    }
  }
  const graph = examine(parsed.data, rules, (condition, reason, at = {}) => {
    if (!condition) issues.push({ rule: reason, ...at });
    return !!condition;
  });
  return { issues, graph };
}

export function validateGraphRules(g: { nodes: readonly Node[] }, rules: RuleSet, check: RuleCheck = strict) {
  if (rules.rounding?.poolMaximum === 'floor-once') return;
  for (const n of g.nodes)
    for (const e of [...n.effects, ...(n.mastery?.options.map((o) => o.effect) ?? [])])
      check(
        e.kind !== 'percent' || typeof e.target !== 'string' || !e.target.startsWith('SKL_'),
        'no approved rounding rule',
        { node: n.nodeId },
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
