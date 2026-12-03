/**
 * The Skill Tree Builder's live check (T1, ADR 0091). Every rule is the engine's own: the draft becomes a definition
 * (`toDefinition`), `inspectGraph` runs `loadGraph`'s checks and records each broken one, and reachability and path
 * costs use the engine's path rules (`structuralRoutes`, `cheapestPaths`). The builder adds only what the engine has no
 * notion of: blanks and drafts reported as incomplete, regions, and the owner-facing wording of each rule.
 */
import { resolveRules } from '../progression/core/skill-rules.js';
import { inspectGraph, type GraphIssue } from '../progression/skills/definitions.js';
import { cheapestPaths, structuralRoutes } from '../progression/skills/state.js';
import { NODE_STATUSES, type Draft, type DraftNode } from './model.js';

/** A placeholder Mastery option, used only while checking a Mastery with no options yet (never exported). */
const PLACEHOLDER_OPTION = {
  id: 'placeholder',
  effect: { target: 'STR', stackGroup: 'mastery', kind: 'flat', value: '0', applicability: [] },
};

const sortById = <T>(list: T[], key: (t: T) => string) =>
  [...list].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

/** Each element's neighbours by the draft's edges. */
export function neighboursOf(d: Pick<Draft, 'edges'>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [a, b] of d.edges) {
    out.set(a, [...(out.get(a) ?? []), b]);
    out.set(b, [...(out.get(b) ?? []), a]);
  }
  return out;
}

function engineNode(n: DraftNode, neighbours: Map<string, string[]>, check: boolean) {
  const c = n.content ?? {};
  const options = c.mastery?.options ?? [];
  return {
    nodeId: n.nodeId,
    category: n.category,
    price: n.price,
    transit: n.transit,
    ...(n.hiddenOffer ? { hiddenOffer: true as const } : {}),
    ...(n.lkRef ? { lkRef: n.lkRef } : {}),
    purchasePredicates: c.purchasePredicates ?? [],
    continuingPredicates: c.continuingPredicates ?? [],
    domains: c.domains ?? [],
    effects: c.effects ?? [],
    ...(n.category === 'mastery'
      ? {
          mastery: {
            // A Mastery's qualifiers are the nodes linked to it on the canvas (the engine reads the links as the same).
            qualifiers: [...new Set(neighbours.get(n.nodeId) ?? [])].sort(),
            options: options.length || !check ? options : [PLACEHOLDER_OPTION],
          },
        }
      : {}),
  };
}

/**
 * The engine's definition of a draft: only definition fields, in a canonical order (roots and nodes by id, each edge
 * with its ends sorted, edges sorted), so neither the layout nor the order things were placed in changes the digest.
 * `check`: a Mastery with no options yet gets a placeholder, so the rest of its rules can still be checked.
 */
export function toDefinition(d: Draft, o: { check?: boolean } = {}) {
  const neighbours = neighboursOf(d);
  const edges = d.edges
    .map(([a, b]) => (a <= b ? [a, b] : [b, a]))
    .sort((x, y) => (x.join('\u0000') < y.join('\u0000') ? -1 : x.join('\u0000') > y.join('\u0000') ? 1 : 0));
  return {
    graphId: d.graphId,
    version: d.version,
    kind: d.kind,
    currency: d.currency,
    ...(d.raceId ? { raceId: d.raceId } : {}),
    ...(d.conditionId ? { conditionId: d.conditionId } : {}),
    ...(d.achievement ? { achievement: { id: d.achievement.id, mode: d.achievement.mode } } : {}),
    domains: [...d.domains],
    roots: sortById(d.roots, (r) => r.rootId).map((r) => ({
      rootId: r.rootId,
      qualification: r.qualification,
      mode: r.mode,
    })),
    nodes: sortById(d.nodes, (n) => n.nodeId).map((n) => engineNode(n, neighbours, o.check === true)),
    edges,
  };
}

// ------------------------------------------------------------------------------------------------- the check

export type Severity = 'error' | 'warning' | 'incomplete';
export interface Problem {
  readonly severity: Severity;
  /** The engine's rule (`invalid mastery`, `schema`, ...) or the builder's own code (`unreachable`, `blank`, ...). */
  readonly code: string;
  readonly message: string;
  /** The roots and nodes it concerns (an edge's two ends for an edge). */
  readonly elements: readonly string[];
  readonly edge?: readonly [string, string];
}

/** The owner's wording of each engine rule (presentation only: the rule itself is the engine's). */
const EXPLAIN: Record<string, string> = {
  'graph digest mismatch': 'The digest given does not match the definition.',
  'graph currency mismatch':
    'The currency does not match the kind of tree: Combat and Profession trees spend ordinary points, Racial and Condition trees racial points, Ascendant and Divine trees their own.',
  'invalid tree scope':
    'The scope does not match the kind: a Racial tree needs its race, a Condition tree its condition, an Ascendant tree its achievement, and only a Divine tree has Domains.',
  'duplicate id': 'Two elements share this id.',
  'ordinary entry needs qualification':
    'A root of a Combat or Profession tree needs a qualification (class, mirror, centre or fact), not “tree”.',
  'purchase-only entry needs an attested fact': 'A purchase-only root must be qualified by an attested fact.',
  'Domain junction outside Divine tree': 'Only a Divine tree’s nodes may carry Domains.',
  'invalid system node': 'A System node belongs only in a Combat or Profession tree and is never transit.',
  'invalid mastery definition': 'A Mastery must carry Mastery options, and only a Mastery may.',
  'invalid mastery':
    'A Mastery costs 1 point, is not transit, has no effects of its own, and exists only in trees that spend ordinary points.',
  'invalid mastery qualifier':
    'A Mastery may be linked only to ordinary nodes, never to a Mastery or a System node.',
  'integral flat required': 'A flat effect on an attribute or pool must be a whole number.',
  'no approved rounding rule': 'This rule set has no rounding rule for a percentage of a pool maximum.',
  'invalid local edge':
    'This link must join two different elements of this tree, at least one of them a node.',
  'duplicate edge': 'These two elements are linked twice.',
  'invalid terminal edge':
    'A System node takes no links, and a Mastery is linked only to the nodes that qualify it.',
};

export function describeIssue(issue: GraphIssue): Problem {
  const elements = [
    ...(issue.root ? [issue.root] : []),
    ...(issue.node ? [issue.node] : []),
    ...(issue.edge ? issue.edge.filter((e) => e !== issue.node) : []),
  ];
  const message =
    issue.rule === 'schema'
      ? `The definition’s shape is refused at ${issue.path?.join('.') ?? 'the top'}: ${issue.message ?? ''}`
      : (EXPLAIN[issue.rule] ?? issue.rule);
  return {
    severity: 'error',
    code: issue.rule,
    message,
    elements,
    ...(issue.edge ? { edge: issue.edge } : {}),
  };
}

const CATEGORY_WORD: Record<string, string> = {
  minor: 'stat node',
  ability: 'Ability',
  improvement: 'Improvement',
  mastery: 'Mastery',
  signature: 'Signature',
  system: 'System node',
};

export interface RegionTotals {
  total: number;
  blank: number;
  drafted: number;
  approved: number;
}
export interface CheckResult {
  readonly problems: Problem[];
  readonly counts: { errors: number; warnings: number; incomplete: number };
  readonly totals: {
    nodes: number;
    roots: number;
    edges: number;
    byStatus: Record<string, number>;
    byCategory: Record<string, number>;
    /** By region id; nodes with no region under `''`. */
    byRegion: Record<string, RegionTotals>;
  };
  /** True when nothing is wrong and nothing is incomplete: the definition could be published (T3). */
  readonly complete: boolean;
  /** The definition's digest, once complete (layout never changes it). */
  readonly digest: string | null;
}

/** Checks a draft: every engine rule, reachability, and what is still blank or awaiting approval. */
export function checkDraft(d: Draft): CheckResult {
  const problems: Problem[] = [];
  const { issues, graph } = inspectGraph(toDefinition(d, { check: true }), resolveRules(d.ruleVersion));
  // An empty list of roots or nodes is said once, in the builder's words, not again as the schema's minimum.
  const said = (i: GraphIssue) =>
    i.rule === 'schema' &&
    i.path?.length === 1 &&
    ((i.path[0] === 'roots' && !d.roots.length) || (i.path[0] === 'nodes' && !d.nodes.length));
  problems.push(...issues.filter((i) => !said(i)).map(describeIssue));

  if (!d.roots.length)
    problems.push({
      severity: 'error',
      code: 'no_root',
      message: 'The tree has no root to start from.',
      elements: [],
    });
  if (!d.nodes.length)
    problems.push({
      severity: 'error',
      code: 'no_node',
      message: 'The tree has no nodes yet.',
      elements: [],
    });

  if (graph) {
    const routes = structuralRoutes(graph);
    // A node the schema refused is reported for that already; reachability is judged on the rest.
    const checked = new Set(graph.nodes.map((n) => n.nodeId));
    for (const n of d.nodes) {
      if (n.category === 'system' || routes.has(n.nodeId) || !checked.has(n.nodeId)) continue;
      problems.push({
        severity: 'error',
        code: 'unreachable',
        message: 'No root reaches this node: link it, or make the nodes on its way transit.',
        elements: [n.nodeId],
      });
    }
  }

  const regions = new Set(d.regions.map((r) => r.id));
  for (const el of [
    ...d.roots.map((r) => ({ id: r.rootId, region: r.region })),
    ...d.nodes.map((n) => ({ id: n.nodeId, region: n.region })),
  ])
    if (el.region !== null && !regions.has(el.region))
      problems.push({
        severity: 'warning',
        code: 'unknown_region',
        message: `Its region “${el.region}” is not one of this tree’s regions.`,
        elements: [el.id],
      });

  for (const n of d.nodes) {
    const word = CATEGORY_WORD[n.category] ?? n.category;
    const empty =
      n.category === 'mastery'
        ? !(n.content?.mastery?.options?.length ?? 0)
        : n.category === 'minor'
          ? !(n.content?.effects?.length ?? 0)
          : false;
    if (n.status === 'blank')
      problems.push({
        severity: 'incomplete',
        code: 'blank',
        message:
          n.category === 'minor'
            ? 'A stat node with no effect configured.'
            : `A blank ${word}, waiting for its content.`,
        elements: [n.nodeId],
      });
    else if (n.status === 'drafted')
      problems.push({
        severity: 'incomplete',
        code: 'awaiting_approval',
        message: `A drafted ${word}${n.author ? ` by ${n.author}` : ''}, waiting for the owner’s approval.`,
        elements: [n.nodeId],
      });
    else if (empty)
      problems.push({
        severity: 'incomplete',
        code: 'empty',
        message:
          n.category === 'mastery'
            ? 'An approved Mastery with no options yet.'
            : 'An approved stat node with no effect configured.',
        elements: [n.nodeId],
      });
  }

  const byStatus = Object.fromEntries(NODE_STATUSES.map((s) => [s, 0])) as Record<string, number>;
  const byCategory: Record<string, number> = {};
  const byRegion: Record<string, RegionTotals> = {};
  for (const r of d.regions) byRegion[r.id] = { total: 0, blank: 0, drafted: 0, approved: 0 };
  for (const n of d.nodes) {
    byStatus[n.status] = (byStatus[n.status] ?? 0) + 1;
    byCategory[n.category] = (byCategory[n.category] ?? 0) + 1;
    const r = (byRegion[n.region ?? ''] ??= { total: 0, blank: 0, drafted: 0, approved: 0 });
    r.total++;
    r[n.status]++;
  }
  const counts = {
    errors: problems.filter((p) => p.severity === 'error').length,
    warnings: problems.filter((p) => p.severity === 'warning').length,
    incomplete: problems.filter((p) => p.severity === 'incomplete').length,
  };
  const complete = problems.length === 0 && !!graph;
  return {
    problems,
    counts,
    totals: {
      nodes: d.nodes.length,
      roots: d.roots.length,
      edges: d.edges.length,
      byStatus,
      byCategory,
      byRegion,
    },
    complete,
    digest: complete ? graph.digest : null,
  };
}

/**
 * The cheapest cost of `nodeId` from each root that can reach it (the points of every node on the way, the node
 * included), by the engine's path rules. Empty when the definition cannot be built or no root reaches it.
 */
export function pathsTo(d: Draft, nodeId: string) {
  const { graph } = inspectGraph(toDefinition(d, { check: true }), resolveRules(d.ruleVersion));
  if (!graph || !graph.nodes.some((n) => n.nodeId === nodeId)) return [];
  return cheapestPaths(graph, nodeId)
    .map((p) => ({ rootId: p.rootId, cost: p.cost.toString(), path: p.path }))
    .sort((a, b) => Number(BigInt(a.cost) - BigInt(b.cost)));
}
