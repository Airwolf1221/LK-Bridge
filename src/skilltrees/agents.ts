/**
 * T2 (ADR 0092): what agents read of the Skill Tree Builder's drafts. The project's trees with their counts, a tree's
 * nodes (filtered, paged), and one node's whole context: its category's format and the engine's rules for it, the
 * owner's intent, its region and the owner's note for it, its neighbours and what lies a few steps away, the roots that
 * reach it and the cheapest cost from each, approved abilities and notables nearby, and every earlier suggestion with
 * the owner's rejection notes and answers. Everything is read from the bridge's own database: no LegendKeeper call.
 */
import type { Db } from '../db/open.js';
import { neighboursOf, pathsTo } from './check.js';
import { SkillTreeError } from './errors.js';
import {
  NODE_CATEGORIES,
  NODE_STATUSES,
  type Draft,
  type DraftNode,
  type NodeCategory,
  type NodeContent,
} from './model.js';
import type { SkillTreeStore } from './store.js';
import { emptyCounts, type NodeCounts, type SkillTreeSuggestions } from './suggestions.js';

/**
 * Each category's format and the engine rules that bind it (definitions.ts): what an agent reads in a node's context,
 * and what the bridge guide's "Skill trees" section sets out.
 */
export const CATEGORY_GUIDE: Record<
  NodeCategory,
  { readonly word: string; readonly format: string; readonly rules: readonly string[] }
> = {
  minor: {
    word: 'stat node',
    format:
      'effects: a list of { target, stackGroup, kind, value, applicability }; target one of STR, AGI, END, INT, MND (attributes), SKL_HP, SKL_AP, SKL_STA (pool maxima), apRate, staRate (recovery rates).',
    rules: [
      'A flat effect on an attribute or pool is a whole number (`integral flat required`); a rate may be fractional.',
      'Percentages on SKL_HP, SKL_AP or SKL_STA need a rule set with a rounding rule (skills-v2 has one; skills-v1 refuses them: `no approved rounding rule`).',
    ],
  },
  ability: {
    word: 'Ability',
    format:
      'effects: at least one { target: { type: "grant", abilityId }, stackGroup, kind, value, applicability }; ability: { abilityId (optional when one is granted), name, description, cost, duration, cooldown, upkeep, interruption, stackingStage } (each contract field optional, free text); name and description default to the ability’s.',
    rules: [
      'The ability’s own contract (cost, duration, cooldown, upkeep, interruption, a special stacking stage) belongs to the ability, never to the tree: write it in `ability`, not as a rule.',
      'The grant’s abilityId is a plain id (letters, digits, hyphens), the same as `ability.abilityId`.',
    ],
  },
  improvement: {
    word: 'Improvement',
    format:
      'effects: at least one { target: { type: "improvement", abilityIds: [..], change, evolution? { outcome: "replacement" | "additional-mode", abilityId } }, stackGroup, kind, value, applicability }; description: how the abilities are improved (required).',
    rules: [
      'Each improved ability is named once in abilityIds.',
      'An improvement only acts on an ability the character holds; improvements of the same change add up.',
    ],
  },
  mastery: {
    word: 'Mastery',
    format:
      'mastery: { options: [ { id, effect } ] } (at least one option); no effects of its own. Its qualifiers are the nodes linked to it on the canvas.',
    rules: [
      'A Mastery costs 1 point, is not transit, has no effects of its own and exists only in trees that spend ordinary points (`invalid mastery`).',
      'Option ids are unique within the Mastery.',
      'A Mastery is linked only to ordinary nodes, never to another Mastery or a System node (`invalid mastery qualifier`).',
    ],
  },
  signature: {
    word: 'Signature',
    format:
      'description (required); effects: a list of effects on stats or abilities (as above); name optional.',
    rules: ['A Signature is bought like any node: its effects follow the same stacking and rounding rules.'],
  },
  system: {
    word: 'System node',
    format:
      'description (required); effects: a list of effects on stats or abilities (as above); name optional.',
    rules: [
      'A System node belongs only in a Combat or Profession tree, is never transit and takes no links: it is granted, not bought (`invalid system node`, `invalid terminal edge`).',
      'Effects of a System node stack in group "system".',
    ],
  },
};

/** The rules every node's content is bound by (D63, D64; the locked rule numbers). */
export const GENERAL_RULES: readonly string[] = [
  'D63: same-target percentages from every group (skill, system, mastery) add, then apply once to the base; flats are added afterwards and never scaled.',
  'D64: every quantity rounds down (effective attributes are floored at the end of the percentage stage, pool maxima before their flats); percentage bonuses to pool maxima are allowed; recovery rates are not rounded.',
  'Rule numbers are locked: a change to a rule is a decision the owner takes, proposed to them, never a node’s content.',
  'An effect: { target, stackGroup: "skill" | "system" | "mastery", kind: "flat" | "percent", value: a decimal string such as "1" or "12.5", applicability: [facts] (empty: always applies) }.',
];

const STEP_MAX = 4;
const NEARBY_MAX = 80;
const NOTABLE_REACH = 6;
const NOTABLE_MAX = 20;
const NOTABLE: ReadonlySet<NodeCategory> = new Set([
  'ability',
  'improvement',
  'signature',
  'mastery',
  'system',
]);

const TARGET_WORD: Record<string, string> = {
  SKL_HP: 'HP maximum',
  SKL_AP: 'AP maximum',
  SKL_STA: 'STA maximum',
  apRate: 'AP recovery rate',
  staRate: 'STA recovery rate',
};

function effectWord(e: unknown): string {
  if (!e || typeof e !== 'object') return '?';
  const x = e as { target?: unknown; kind?: unknown; value?: unknown };
  const v = typeof x.value === 'string' || typeof x.value === 'number' ? String(x.value) : '?';
  const amount = `${v.startsWith('-') ? '' : '+'}${v}${x.kind === 'percent' ? '%' : ''}`;
  const t = x.target;
  if (typeof t === 'string') return `${amount} ${TARGET_WORD[t] ?? t}`;
  if (t && typeof t === 'object') {
    const o = t as { type?: unknown; abilityId?: unknown; abilityIds?: unknown; change?: unknown };
    if (o.type === 'grant') return `grants ${String(o.abilityId)}`;
    if (o.type === 'improvement')
      return `improves ${Array.isArray(o.abilityIds) ? o.abilityIds.join(', ') : '?'} (${String(o.change)} ${amount})`;
  }
  return amount;
}

/** One line saying what a node's content is (its name, then its effects or options). */
export function summarise(content: NodeContent | null): string {
  if (!content) return '';
  const parts: string[] = [];
  const effects = (content.effects ?? []).map(effectWord);
  if (effects.length) parts.push(effects.join(', '));
  const options = content.mastery?.options ?? [];
  if (options.length)
    parts.push(
      `options: ${options
        .map((o) => {
          const x = o as { id?: unknown; effect?: unknown };
          return `${String(x.id)} (${effectWord(x.effect)})`;
        })
        .join('; ')}`,
    );
  const body = parts.join('; ');
  return content.name ? (body ? `${content.name}: ${body}` : content.name) : body;
}

export interface TreeRef {
  id: string;
  graphId: string;
  version: string;
}

export class SkillTreeAgents {
  constructor(
    private readonly db: Db,
    private readonly store: SkillTreeStore,
    private readonly suggestions: SkillTreeSuggestions,
  ) {}

  /** A tree by its bridge id (`st_…`), `graphId@version`, or a `graphId` held at one version only. */
  resolve(projectId: string, ref: string): TreeRef {
    const trees = this.store.list(projectId);
    const exact = trees.find((t) => t.id === ref || `${t.graphId}@${t.version}` === ref);
    if (exact) return exact;
    const byGraph = trees.filter((t) => t.graphId === ref);
    if (byGraph.length === 1) return byGraph[0]!;
    if (byGraph.length > 1)
      throw new SkillTreeError(
        400,
        'TREE_AMBIGUOUS',
        `“${ref}” is held at several versions: pass one of ${byGraph.map((t) => `${t.graphId}@${t.version}`).join(', ')}.`,
      );
    throw new SkillTreeError(
      404,
      'TREE_NOT_FOUND',
      `No skill tree “${ref}” in this project (skill_tree_list).`,
    );
  }

  /** The project's trees: identity, kind, currency, rule set, node counts by category and status, open work. */
  list(projectId: string) {
    const rows = this.db
      .prepare(
        `SELECT id, graph_id, version, title, description, kind, currency, rule_version, revision, updated_at
           FROM skill_trees WHERE project_id = ? ORDER BY title COLLATE NOCASE, graph_id, version`,
      )
      .all(projectId) as {
      id: string;
      graph_id: string;
      version: string;
      title: string;
      description: string;
      kind: string;
      currency: string;
      rule_version: string;
      revision: number;
      updated_at: number;
    }[];
    const counts = this.db.prepare(
      'SELECT category, status, count(*) AS n FROM skill_tree_nodes WHERE tree_id = ? GROUP BY category, status',
    );
    const open = this.suggestions.openByTree(projectId);
    return rows.map((t) => {
      const byCategory: Record<string, Record<string, number>> = {};
      const byStatus: Record<string, number> = Object.fromEntries(NODE_STATUSES.map((s) => [s, 0]));
      let nodes = 0;
      for (const c of counts.all(t.id) as { category: string; status: string; n: number }[]) {
        const row = (byCategory[c.category] ??= Object.fromEntries(NODE_STATUSES.map((s) => [s, 0])));
        row[c.status] = (row[c.status] ?? 0) + c.n;
        byStatus[c.status] = (byStatus[c.status] ?? 0) + c.n;
        nodes += c.n;
      }
      const o = open.get(t.id) ?? { suggestions: 0, questions: 0 };
      return {
        id: t.id,
        graphId: t.graph_id,
        version: t.version,
        name: t.title || t.graph_id,
        description: t.description,
        kind: t.kind,
        currency: t.currency,
        ruleVersion: t.rule_version,
        nodes,
        byStatus,
        byCategory,
        openSuggestions: o.suggestions,
        openQuestions: o.questions,
        updatedAt: t.updated_at,
      };
    });
  }

  /** A tree's nodes, filtered and paged (by id). */
  nodes(
    projectId: string,
    ref: string,
    f: {
      region?: string | undefined;
      category?: NodeCategory | undefined;
      status?: (typeof NODE_STATUSES)[number] | undefined;
      hasSuggestions?: boolean | undefined;
      hasRejections?: boolean | undefined;
      hasQuestions?: boolean | undefined;
      limit: number;
      offset: number;
    },
  ) {
    const t = this.resolve(projectId, ref);
    const { draft } = this.store.get(projectId, t.id);
    const counts = this.suggestions.countsByNode(t.id);
    const yes = (want: boolean | undefined, has: boolean) => want === undefined || want === has;
    const matched = [...draft.nodes]
      .sort((a, b) => (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0))
      .filter((n) => {
        const c = counts.get(n.nodeId) ?? emptyCounts();
        return (
          (f.region === undefined || (f.region === '' ? n.region === null : n.region === f.region)) &&
          (f.category === undefined || n.category === f.category) &&
          (f.status === undefined || n.status === f.status) &&
          yes(f.hasSuggestions, c.open > 0) &&
          yes(f.hasRejections, c.rejected > 0) &&
          yes(f.hasQuestions, c.openQuestions + c.answeredQuestions > 0)
        );
      });
    const page = matched.slice(f.offset, f.offset + f.limit);
    return {
      tree: { id: t.id, graphId: t.graphId, version: t.version },
      total: matched.length,
      offset: f.offset,
      nextOffset: f.offset + page.length < matched.length ? f.offset + page.length : null,
      nodes: page.map((n) => ({
        id: n.nodeId,
        category: n.category,
        region: n.region,
        label: draft.layout.nodes[n.nodeId]?.label ?? '',
        status: n.status,
        intent: n.intent,
        ...(n.content ? { summary: summarise(n.content) } : {}),
        suggestions: countsView(counts.get(n.nodeId)),
      })),
    };
  }

  /** One node's whole context, for an agent about to suggest its content. */
  node(projectId: string, ref: string, nodeId: string, steps = 2) {
    const t = this.resolve(projectId, ref);
    const { draft } = this.store.get(projectId, t.id);
    const node = draft.nodes.find((n) => n.nodeId === nodeId);
    if (!node) {
      const root = draft.roots.some((r) => r.rootId === nodeId);
      throw new SkillTreeError(
        404,
        root ? 'ROOT_NOT_SUGGESTABLE' : 'NODE_NOT_FOUND',
        root ? `“${nodeId}” is a root (the owner’s), not a node.` : `No node “${nodeId}” in this tree.`,
      );
    }
    const depth = Math.max(1, Math.min(STEP_MAX, steps));
    const adjacent = neighboursOf(draft);
    const distance = bfs(adjacent, nodeId, Math.max(depth, NOTABLE_REACH));
    const byId = new Map(draft.nodes.map((n) => [n.nodeId, n]));
    const describe = (id: string) => describeElement(draft, byId, id);
    const neighbours = [...new Set(adjacent.get(nodeId) ?? [])].sort().map(describe);
    const within = [...distance]
      .filter(([, k]) => k >= 2 && k <= depth)
      .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
    const nearbyApproved = [...distance]
      .filter(([id, k]) => {
        const n = byId.get(id);
        return k >= 1 && !!n && n.status === 'approved' && NOTABLE.has(n.category);
      })
      .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, NOTABLE_MAX)
      .map(([id, k]) => {
        const n = byId.get(id)!;
        return {
          ...describe(id),
          distance: k,
          ...(n.content?.description ? { description: n.content.description } : {}),
          ...(n.content?.ability ? { ability: n.content.ability } : {}),
        };
      });
    const region = node.region ? draft.regions.find((r) => r.id === node.region) : undefined;
    const history = this.suggestions.list(t.id, { node: nodeId });
    return {
      tree: {
        id: t.id,
        graphId: draft.graphId,
        version: draft.version,
        name: draft.title || draft.graphId,
        description: draft.description,
        kind: draft.kind,
        currency: draft.currency,
        ruleVersion: draft.ruleVersion,
      },
      node: {
        id: node.nodeId,
        category: node.category,
        status: node.status,
        label: draft.layout.nodes[node.nodeId]?.label ?? '',
        intent: node.intent,
        price: node.price,
        transit: node.transit,
        content: node.content,
        ...(node.content ? { summary: summarise(node.content) } : {}),
        author: node.author,
        approvedBy: node.approvedBy,
      },
      region: region ? { id: region.id, label: region.label, note: region.note } : node.region,
      format: CATEGORY_GUIDE[node.category].format,
      rules: [...CATEGORY_GUIDE[node.category].rules, ...GENERAL_RULES],
      neighbours,
      within: {
        steps: depth,
        elements: within.slice(0, NEARBY_MAX).map(([id, k]) => ({ ...describe(id), distance: k })),
        ...(within.length > NEARBY_MAX ? { more: within.length - NEARBY_MAX } : {}),
      },
      roots: pathsTo(draft, nodeId).map((p) => ({ rootId: p.rootId, cost: p.cost, path: p.path })),
      nearbyApproved,
      suggestions: history.filter((s) => s.kind === 'content').map(suggestionView),
      questions: history.filter((s) => s.kind === 'question').map(suggestionView),
    };
  }
}

function countsView(c: NodeCounts | undefined) {
  const x = c ?? emptyCounts();
  return {
    open: x.open,
    rejected: x.rejected,
    approved: x.approved,
    questions: x.openQuestions + x.answeredQuestions,
    openQuestions: x.openQuestions,
  };
}

/** What an agent is shown of a suggestion or question. */
export function suggestionView(s: ReturnType<SkillTreeSuggestions['get']>) {
  return {
    id: s.id,
    kind: s.kind,
    status: s.status,
    agent: s.agent.label,
    createdAt: new Date(s.createdAt).toISOString(),
    ...(s.kind === 'content'
      ? {
          content: s.content,
          summary: summarise(s.content),
          rationale: s.rationale,
          ...(s.revision ? { revision: true } : {}),
          ...(s.replaces ? { replaces: s.replaces } : {}),
          ...(s.status === 'rejected' ? { rejectionNote: s.note } : {}),
          ...(s.status === 'approved' && s.edited ? { approvedWithEdits: true } : {}),
        }
      : { question: s.question, ...(s.status === 'answered' ? { answer: s.note } : {}) }),
  };
}

function bfs(adjacent: Map<string, string[]>, from: string, reach: number): Map<string, number> {
  const distance = new Map<string, number>([[from, 0]]);
  const queue = [from];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!;
    const k = distance.get(at)!;
    if (k >= reach) continue;
    for (const next of adjacent.get(at) ?? [])
      if (!distance.has(next)) {
        distance.set(next, k + 1);
        queue.push(next);
      }
  }
  return distance;
}

function describeElement(d: Draft, byId: ReadonlyMap<string, DraftNode>, id: string) {
  const label = d.layout.nodes[id]?.label ?? '';
  const n = byId.get(id);
  const root = n ? undefined : d.roots.find((r) => r.rootId === id);
  if (root) return { id, kind: 'root' as const, label, qualification: root.qualification.type };
  if (!n) return { id, kind: 'unknown' as const, label };
  return {
    id,
    kind: n.category,
    label,
    status: n.status,
    region: n.region,
    ...(n.content ? { summary: summarise(n.content) } : {}),
  };
}

export { NODE_CATEGORIES };
