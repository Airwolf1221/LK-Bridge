/**
 * T2 (ADR 0092): agents' suggestions for a skill tree's nodes, kept apart from the tree's draft (migration 5620).
 *
 * - An agent submits content for a node (or a question about it). Content is checked first against the format of the
 *   node's category, then by the engine: the whole tree with that node filled must load under the tree's rule set, so
 *   any broken rule the content would add is refused with the engine's own reason. Nothing here touches the draft, its
 *   revision, its history or its digest.
 * - The owner approves in the builder by copying a suggestion into its node (an ordinary, undoable change, carried by
 *   the autosave). The node then names the suggestion (`suggestion`), and every write of the draft brings the
 *   suggestions in line (`reconcileSuggestions`): taken up → approved; dropped again (undo, cleared) → open; replaced
 *   by another suggestion → superseded.
 * - The owner's other decisions are recorded here: a rejection with its note, an answer to a question, a reopening.
 *   Agents never decide, at any scope: there is no tool for it.
 */
import { randomBytes } from 'node:crypto';
import * as z from 'zod';
import type { Db } from '../db/open.js';
import { resolveRules } from '../progression/core/skill-rules.js';
import { canonicalJson } from '../progression/core/values.js';
import { inspectGraph, type GraphIssue } from '../progression/skills/definitions.js';
import { describeIssue, toDefinition } from './check.js';
import { contentShape, type Draft, type DraftNode, type NodeCategory, type NodeContent } from './model.js';
import { SkillTreeError } from './errors.js';

export const SUGGESTION_STATUSES = ['open', 'approved', 'rejected', 'superseded', 'answered'] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];
export type SuggestionKind = 'content' | 'question';

/** The most items one submission may carry. */
export const SUGGEST_BATCH_MAX = 20;

export interface SuggestionSettings {
  /** The most open suggestions and questions one tree may hold. */
  readonly openMax: number;
}
export const DEFAULT_SUGGESTION_SETTINGS: SuggestionSettings = { openMax: 5_000 };

/** Who submitted: the principal resolved from the server-issued token. */
export interface Submitter {
  readonly principalId: string;
  readonly label: string;
}

export interface Suggestion {
  id: string;
  treeId: string;
  nodeId: string;
  kind: SuggestionKind;
  status: SuggestionStatus;
  agent: { id: string; label: string };
  category: string;
  content: NodeContent | null;
  rationale: string;
  question: string;
  revision: boolean;
  replaces: string | null;
  baseStatus: string;
  createdAt: number;
  decidedAt: number | null;
  decidedBy: string | null;
  /** The owner's rejection note, or answer to a question. */
  note: string;
  /** Approved with the owner's edits. */
  edited: boolean;
}

interface Row {
  id: string;
  tree_id: string;
  node_id: string;
  kind: SuggestionKind;
  status: SuggestionStatus;
  principal_id: string;
  principal_label: string;
  category: string;
  content: string | null;
  rationale: string;
  question: string;
  revision: number;
  replaces: string | null;
  base_status: string;
  created_at: number;
  decided_at: number | null;
  decided_by: string | null;
  note: string;
  edited: number;
}

const toSuggestion = (r: Row): Suggestion => ({
  id: r.id,
  treeId: r.tree_id,
  nodeId: r.node_id,
  kind: r.kind,
  status: r.status,
  agent: { id: r.principal_id, label: r.principal_label },
  category: r.category,
  content: r.content === null ? null : (JSON.parse(r.content) as NodeContent),
  rationale: r.rationale,
  question: r.question,
  revision: r.revision === 1,
  replaces: r.replaces,
  baseStatus: r.base_status,
  createdAt: r.created_at,
  decidedAt: r.decided_at,
  decidedBy: r.decided_by,
  note: r.note,
  edited: r.edited === 1,
});

const newId = () => `sg_${randomBytes(9).toString('base64url')}`;

// ------------------------------------------------------------------------------------------- the input

const text = (max: number) => z.string().trim().max(max);
/** An effect as the engine reads it; a number value is taken as its decimal string, a missing applicability as none. */
const effectInput = z
  .object({
    target: z.unknown(),
    stackGroup: z.unknown(),
    kind: z.unknown(),
    value: z.union([z.string(), z.number().transform(String)]),
    applicability: z.array(z.unknown()).max(64).default([]),
  })
  .strict();
/** The ability an Ability node grants: its own contract belongs to it, never to the tree's rules. */
export const abilitySpecShape = z
  .object({
    abilityId: text(120).min(1).optional(),
    name: text(200).min(1),
    description: text(8000).min(1),
    cost: text(500).optional(),
    duration: text(500).optional(),
    cooldown: text(500).optional(),
    upkeep: text(500).optional(),
    interruption: text(500).optional(),
    stackingStage: text(500).optional(),
  })
  .strict();
export type AbilitySpec = z.infer<typeof abilitySpecShape>;

export const suggestionContentShape = z
  .object({
    name: text(200).optional(),
    description: text(8000).optional(),
    effects: z.array(effectInput).max(64).optional(),
    mastery: z
      .object({ options: z.array(z.object({ id: z.unknown(), effect: effectInput }).strict()).max(64) })
      .strict()
      .optional(),
    ability: abilitySpecShape.optional(),
    purchasePredicates: z.array(z.unknown()).max(64).optional(),
    continuingPredicates: z.array(z.unknown()).max(64).optional(),
    domains: z.array(z.string()).max(64).optional(),
  })
  .strict();
export type SuggestionContent = z.input<typeof suggestionContentShape>;

export interface ContentItem {
  readonly node: string;
  readonly content: unknown;
  readonly rationale: string;
  readonly revision?: boolean | undefined;
  readonly replaces?: string | undefined;
}
export interface QuestionItem {
  readonly node: string;
  readonly question: string;
}
export type SubmissionItem = ContentItem | QuestionItem;
const isQuestion = (i: SubmissionItem): i is QuestionItem => 'question' in i;

export interface Refusal {
  readonly node: string;
  readonly code: string;
  readonly message: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const targetType = (e: { target: unknown }) => (isObject(e.target) ? e.target.type : 'stat');

/**
 * The format of a category's content (the bridge's, before the engine's rules): what each kind of node must carry.
 * Returns the refusals, empty when the content has the right parts.
 */
export function formatProblems(category: NodeCategory, c: z.output<typeof suggestionContentShape>): string[] {
  const out: string[] = [];
  const effects = c.effects ?? [];
  const types = effects.map(targetType);
  if (category !== 'mastery' && c.mastery) out.push('Only a Mastery carries Mastery options.');
  if (category !== 'ability' && c.ability) out.push('Only an Ability node carries an ability specification.');
  switch (category) {
    case 'minor':
      if (!effects.length) out.push('A stat node needs at least one effect.');
      if (types.some((t) => t !== 'stat'))
        out.push('A stat node’s effects target attributes, pools or rates, never an ability.');
      break;
    case 'ability': {
      const grants = effects.filter((e) => isObject(e.target) && e.target.type === 'grant');
      if (!grants.length)
        out.push(
          'An Ability node needs an effect granting the ability: target { type: "grant", abilityId }.',
        );
      if (!c.ability)
        out.push(
          'An Ability node needs its ability specification (`ability`: name, description and its own contract).',
        );
      else {
        const ids = grants.map((e) => (e.target as { abilityId?: unknown }).abilityId);
        if (c.ability.abilityId !== undefined && !ids.includes(c.ability.abilityId))
          out.push(
            `The specification’s abilityId “${c.ability.abilityId}” is not the ability the node grants.`,
          );
        if (c.ability.abilityId === undefined && ids.length > 1)
          out.push('The node grants several abilities: name the one specified (`ability.abilityId`).');
      }
      break;
    }
    case 'improvement':
      if (!types.includes('improvement'))
        out.push(
          'An Improvement needs an effect improving abilities: target { type: "improvement", abilityIds, change }.',
        );
      if (!c.description) out.push('An Improvement needs a description of how the abilities are improved.');
      break;
    case 'mastery':
      if (!c.mastery?.options.length)
        out.push('A Mastery needs its options (`mastery.options`: id and effect).');
      if (effects.length) out.push('A Mastery has no effects of its own; put them in its options.');
      break;
    case 'signature':
    case 'system':
      if (!c.description)
        out.push(`A ${category === 'system' ? 'System node' : 'Signature'} needs a description.`);
      break;
  }
  return out;
}

/** The content stored: the engine fields as given, the ability's id filled from its grant. */
function normalise(category: NodeCategory, c: z.output<typeof suggestionContentShape>): NodeContent {
  const out: Record<string, unknown> = {};
  if (c.name) out.name = c.name;
  else if (c.ability) out.name = c.ability.name;
  if (c.description) out.description = c.description;
  else if (c.ability) out.description = c.ability.description;
  if (c.effects?.length) out.effects = c.effects;
  if (c.mastery) out.mastery = c.mastery;
  if (c.purchasePredicates?.length) out.purchasePredicates = c.purchasePredicates;
  if (c.continuingPredicates?.length) out.continuingPredicates = c.continuingPredicates;
  if (c.domains?.length) out.domains = c.domains;
  if (category === 'ability' && c.ability) {
    const grant = (c.effects ?? []).find((e) => isObject(e.target) && e.target.type === 'grant');
    const abilityId = c.ability.abilityId ?? (grant?.target as { abilityId?: unknown }).abilityId;
    out.ability = { ...c.ability, ...(typeof abilityId === 'string' ? { abilityId } : {}) };
  }
  return contentShape.parse(out);
}

// --------------------------------------------------------------------------------------- engine check

const issueKey = (i: GraphIssue) =>
  JSON.stringify([i.rule, i.message ?? '', i.path ?? [], i.node, i.root, i.edge]);
const issuesOf = (d: Draft) =>
  inspectGraph(toDefinition(d, { check: true }), resolveRules(d.ruleVersion)).issues;

/** The engine's words for a broken rule, relative to the node for a shape it refuses. */
function engineMessage(issue: GraphIssue): string {
  if (issue.rule === 'schema') {
    const path = issue.path ?? [];
    const at = path[0] === 'nodes' ? path.slice(2).join('.') : path.join('.');
    return `the engine refuses the shape${at ? ` at ${at}` : ''}: ${issue.message ?? ''}`;
  }
  return `${issue.rule}: ${describeIssue(issue).message}`;
}

/**
 * The engine's check of one node filled with `content`: the broken rules the content adds to the tree as it is now
 * (a rule already broken elsewhere is not the content's doing). Empty when the tree still loads as well as before.
 */
export function engineRefusals(
  d: Draft,
  nodeId: string,
  content: NodeContent,
  before = issuesOf(d),
): string[] {
  const filled: Draft = {
    ...d,
    nodes: d.nodes.map((n) => (n.nodeId === nodeId ? { ...n, content, status: 'approved' as const } : n)),
  };
  const had = new Set(before.map(issueKey));
  return issuesOf(filled)
    .filter((i) => !had.has(issueKey(i)))
    .map(engineMessage);
}

// -------------------------------------------------------------------------------------------- the store

export class SkillTreeSuggestions {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
    private readonly settings: () => SuggestionSettings = () => DEFAULT_SUGGESTION_SETTINGS,
  ) {}

  /**
   * Records a submission on one tree, checked as a whole: every item is checked first and nothing is stored unless
   * all pass (`SUGGESTION_REFUSED` lists every refusal). The draft is never changed.
   */
  submit(tree: { id: string; draft: Draft }, items: readonly SubmissionItem[], by: Submitter) {
    if (!items.length) throw new SkillTreeError(400, 'INVALID_INPUT', 'Nothing to submit.');
    if (items.length > SUGGEST_BATCH_MAX)
      throw new SkillTreeError(400, 'INVALID_INPUT', `At most ${SUGGEST_BATCH_MAX} items in one submission.`);
    const d = tree.draft;
    const nodes = new Map(d.nodes.map((n) => [n.nodeId, n]));
    const refusals: Refusal[] = [];
    const ready: {
      item: SubmissionItem;
      node: DraftNode;
      content: NodeContent | null;
      replaces: string | null;
    }[] = [];
    let before: GraphIssue[] | undefined;
    const refuse = (node: string, code: string, message: string) => refusals.push({ node, code, message });
    for (const item of items) {
      const node = nodes.get(item.node);
      if (!node) {
        refuse(
          item.node,
          d.roots.some((r) => r.rootId === item.node) ? 'ROOT_NOT_SUGGESTABLE' : 'NODE_NOT_FOUND',
          d.roots.some((r) => r.rootId === item.node)
            ? 'A root is the owner’s; suggest content for nodes only.'
            : 'No such node in this tree.',
        );
        continue;
      }
      if (isQuestion(item)) {
        if (!item.question.trim()) refuse(item.node, 'INVALID_INPUT', 'The question is empty.');
        else ready.push({ item, node, content: null, replaces: null });
        continue;
      }
      if (!item.rationale.trim()) {
        refuse(item.node, 'RATIONALE_REQUIRED', 'Every suggestion carries its rationale.');
        continue;
      }
      if (node.status === 'approved' && item.revision !== true) {
        refuse(
          item.node,
          'NODE_APPROVED',
          'This node is approved: a suggestion for it must say it is a revision (`revision: true`).',
        );
        continue;
      }
      let replaces: string | null = null;
      if (item.replaces) {
        const earlier = this.row(tree.id, item.replaces);
        if (
          !earlier ||
          earlier.node_id !== item.node ||
          earlier.principal_id !== by.principalId ||
          earlier.kind !== 'content' ||
          earlier.status !== 'open'
        ) {
          refuse(
            item.node,
            'REPLACES_INVALID',
            '`replaces` names an open suggestion of yours for the same node; this one is not.',
          );
          continue;
        }
        replaces = earlier.id;
      }
      const parsed = suggestionContentShape.safeParse(item.content);
      if (!parsed.success) {
        refuse(
          item.node,
          'INVALID_CONTENT',
          parsed.error.issues
            .slice(0, 5)
            .map((i) => `${i.path.map(String).join('.') || 'content'}: ${i.message}`)
            .join('; '),
        );
        continue;
      }
      const format = formatProblems(node.category, parsed.data);
      if (format.length) {
        refuse(item.node, 'CONTENT_FORMAT', format.join(' '));
        continue;
      }
      const content = normalise(node.category, parsed.data);
      before ??= issuesOf(d);
      const engine = engineRefusals(d, node.nodeId, content, before);
      if (engine.length) {
        refuse(item.node, 'ENGINE_REFUSED', engine.join(' '));
        continue;
      }
      ready.push({ item, node, content, replaces });
    }
    if (refusals.length)
      throw new SkillTreeError(
        400,
        'SUGGESTION_REFUSED',
        `Nothing was stored: ${refusals.length} of ${items.length} refused. ${refusals
          .slice(0, 5)
          .map((r) => `${r.node}: ${r.message}`)
          .join(' ')}`,
        { refusals },
      );
    const open = this.openCount(tree.id);
    const max = this.settings().openMax;
    if (open + ready.length > max)
      throw new SkillTreeError(
        429,
        'TOO_MANY_OPEN',
        `This tree already holds ${open} open suggestions and questions (at most ${max}, SKILL_TREE_OPEN_SUGGESTIONS_MAX): wait for the owner to review them.`,
      );
    const at = this.now();
    const made: { node: string; id: string; kind: SuggestionKind; replaced: string | null }[] = [];
    const insert = this.db.prepare(
      `INSERT INTO skill_tree_suggestions (id, tree_id, node_id, kind, status, principal_id, principal_label, category,
         content, rationale, question, revision, replaces, base_status, created_at)
       VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.transaction(() => {
      for (const r of ready) {
        const id = newId();
        const question = isQuestion(r.item);
        insert.run(
          id,
          tree.id,
          r.node.nodeId,
          question ? 'question' : 'content',
          by.principalId,
          by.label,
          r.node.category,
          r.content === null ? null : JSON.stringify(r.content),
          question ? '' : (r.item as ContentItem).rationale.trim(),
          question ? (r.item as QuestionItem).question.trim() : '',
          !question && (r.item as ContentItem).revision === true ? 1 : 0,
          r.replaces,
          r.node.status,
          at,
        );
        if (r.replaces)
          this.db
            .prepare(
              "UPDATE skill_tree_suggestions SET status = 'superseded', decided_at = ?, decided_by = ? WHERE id = ? AND status = 'open'",
            )
            .run(at, by.principalId, r.replaces);
        made.push({ node: r.node.nodeId, id, kind: question ? 'question' : 'content', replaced: r.replaces });
      }
    })();
    return made;
  }

  private row(treeId: string, id: string): Row | undefined {
    return this.db
      .prepare('SELECT * FROM skill_tree_suggestions WHERE id = ? AND tree_id = ?')
      .get(id, treeId) as Row | undefined;
  }

  get(treeId: string, id: string): Suggestion {
    const r = this.row(treeId, id);
    if (!r) throw new SkillTreeError(404, 'SUGGESTION_NOT_FOUND', 'No such suggestion on this tree.');
    return toSuggestion(r);
  }

  private openCount(treeId: string): number {
    return (
      this.db
        .prepare("SELECT count(*) AS n FROM skill_tree_suggestions WHERE tree_id = ? AND status = 'open'")
        .get(treeId) as { n: number }
    ).n;
  }

  /** A tree's suggestions and questions, newest first, filtered. */
  list(
    treeId: string,
    f: {
      status?: readonly SuggestionStatus[] | undefined;
      node?: string | undefined;
      agent?: string | undefined;
      kind?: SuggestionKind | undefined;
    } = {},
  ): Suggestion[] {
    const where = ['tree_id = ?'];
    const args: unknown[] = [treeId];
    if (f.status?.length) {
      where.push(`status IN (${f.status.map(() => '?').join(', ')})`);
      args.push(...f.status);
    }
    const add = (clause: string, ...values: unknown[]) => {
      where.push(clause);
      args.push(...values);
    };
    if (f.node !== undefined) add('node_id = ?', f.node);
    if (f.agent !== undefined) add('(principal_id = ? OR principal_label = ?)', f.agent, f.agent);
    if (f.kind !== undefined) add('kind = ?', f.kind);
    return (
      this.db
        .prepare(
          `SELECT * FROM skill_tree_suggestions WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id`,
        )
        .all(...args) as Row[]
    ).map(toSuggestion);
  }

  /** Per node: how many suggestions and questions it has in each state. */
  countsByNode(treeId: string): Map<string, NodeCounts> {
    const out = new Map<string, NodeCounts>();
    for (const r of this.db
      .prepare(
        'SELECT node_id, kind, status, count(*) AS n FROM skill_tree_suggestions WHERE tree_id = ? GROUP BY node_id, kind, status',
      )
      .all(treeId) as { node_id: string; kind: SuggestionKind; status: SuggestionStatus; n: number }[]) {
      const c = out.get(r.node_id) ?? emptyCounts();
      if (r.kind === 'question') {
        if (r.status === 'open') c.openQuestions += r.n;
        else c.answeredQuestions += r.n;
      } else if (r.status === 'open') c.open += r.n;
      else if (r.status === 'rejected') c.rejected += r.n;
      else if (r.status === 'approved') c.approved += r.n;
      else c.superseded += r.n;
      out.set(r.node_id, c);
    }
    return out;
  }

  /** Per tree of a project: its open suggestions and open questions (on nodes that still exist). */
  openByTree(projectId: string): Map<string, { suggestions: number; questions: number }> {
    const out = new Map<string, { suggestions: number; questions: number }>();
    for (const r of this.db
      .prepare(
        `SELECT s.tree_id, s.kind, count(*) AS n FROM skill_tree_suggestions s
           JOIN skill_trees t ON t.id = s.tree_id
           JOIN skill_tree_nodes n ON n.tree_id = s.tree_id AND n.node_id = s.node_id
          WHERE t.project_id = ? AND s.status = 'open' GROUP BY s.tree_id, s.kind`,
      )
      .all(projectId) as { tree_id: string; kind: SuggestionKind; n: number }[]) {
      const c = out.get(r.tree_id) ?? { suggestions: 0, questions: 0 };
      if (r.kind === 'question') c.questions += r.n;
      else c.suggestions += r.n;
      out.set(r.tree_id, c);
    }
    return out;
  }

  /**
   * The owner's review list across a project's trees: open suggestions and questions on nodes that still exist, with
   * the tree and the node's region and category, filtered by tree, region and agent; newest first.
   */
  review(
    projectId: string,
    f: { tree?: string | undefined; region?: string | undefined; agent?: string | undefined } = {},
  ) {
    const where = ['t.project_id = ?', "s.status = 'open'"];
    const args: unknown[] = [projectId];
    const add = (clause: string, ...values: unknown[]) => {
      where.push(clause);
      args.push(...values);
    };
    if (f.tree) add('s.tree_id = ?', f.tree);
    if (f.region === '') add('n.region_id IS NULL');
    else if (f.region !== undefined) add('n.region_id = ?', f.region);
    if (f.agent) add('(s.principal_id = ? OR s.principal_label = ?)', f.agent, f.agent);
    const rows = this.db
      .prepare(
        `SELECT s.*, t.title AS tree_title, t.graph_id AS tree_graph, n.region_id AS node_region,
                n.category AS node_category, n.status AS node_status
           FROM skill_tree_suggestions s
           JOIN skill_trees t ON t.id = s.tree_id
           JOIN skill_tree_nodes n ON n.tree_id = s.tree_id AND n.node_id = s.node_id
          WHERE ${where.join(' AND ')} ORDER BY s.created_at DESC, s.id LIMIT 2000`,
      )
      .all(...args) as (Row & {
      tree_title: string;
      tree_graph: string;
      node_region: string | null;
      node_category: string;
      node_status: string;
    })[];
    const agents = this.db
      .prepare(
        `SELECT DISTINCT s.principal_id AS id, s.principal_label AS label FROM skill_tree_suggestions s
           JOIN skill_trees t ON t.id = s.tree_id WHERE t.project_id = ? ORDER BY s.principal_label`,
      )
      .all(projectId) as { id: string; label: string }[];
    return {
      items: rows.map((r) => ({
        ...toSuggestion(r),
        tree: { id: r.tree_id, title: r.tree_title, graphId: r.tree_graph },
        region: r.node_region,
        nodeCategory: r.node_category,
        nodeStatus: r.node_status,
      })),
      agents,
    };
  }

  private decide(
    treeId: string,
    id: string,
    kind: SuggestionKind,
    from: readonly SuggestionStatus[],
    to: SuggestionStatus,
    note: string,
    by: string,
  ): Suggestion {
    const r = this.row(treeId, id);
    if (!r) throw new SkillTreeError(404, 'SUGGESTION_NOT_FOUND', 'No such suggestion on this tree.');
    if (r.kind !== kind)
      throw new SkillTreeError(
        400,
        'WRONG_KIND',
        kind === 'question'
          ? 'That is a suggestion, not a question.'
          : 'That is a question, not a suggestion.',
      );
    if (!from.includes(r.status))
      throw new SkillTreeError(409, 'SUGGESTION_DECIDED', `It is ${r.status} already.`, { status: r.status });
    const at = to === 'open' ? null : this.now();
    this.db
      .prepare(
        'UPDATE skill_tree_suggestions SET status = ?, note = ?, decided_at = ?, decided_by = ? WHERE id = ?',
      )
      .run(to, note, at, to === 'open' ? null : by, id);
    return this.get(treeId, id);
  }

  /** The owner's rejection, with the note agents then read in the node's context. */
  reject(treeId: string, id: string, note: string, by: string) {
    if (!note.trim())
      throw new SkillTreeError(400, 'NOTE_REQUIRED', 'A rejection carries a note for the agent.');
    return this.decide(treeId, id, 'content', ['open'], 'rejected', note.trim(), by);
  }

  /** The owner's answer to a question (agents read it in the node's context). */
  answer(treeId: string, id: string, answer: string, by: string) {
    if (!answer.trim()) throw new SkillTreeError(400, 'NOTE_REQUIRED', 'The answer is empty.');
    return this.decide(treeId, id, 'question', ['open', 'answered'], 'answered', answer.trim(), by);
  }

  /** A rejection taken back: the suggestion is open again (its note cleared). */
  reopen(treeId: string, id: string, by: string) {
    return this.decide(treeId, id, 'content', ['rejected'], 'open', '', by);
  }
}

export interface NodeCounts {
  open: number;
  rejected: number;
  approved: number;
  superseded: number;
  openQuestions: number;
  answeredQuestions: number;
}
export const emptyCounts = (): NodeCounts => ({
  open: 0,
  rejected: 0,
  approved: 0,
  superseded: 0,
  openQuestions: 0,
  answeredQuestions: 0,
});

/**
 * Brings a tree's suggestions in line with a draft just written (inside the write's transaction), from which suggestion
 * each node's content came before (`prior`) and now. Never refuses: the owner's save is never held up by an agent's
 * record.
 *
 * - a node now naming a suggestion it did not before: that suggestion is approved (by `by`; `edited` when the node's
 *   content differs from it);
 * - a node no longer naming one (an undo, a cleared node): it is open again;
 * - a node naming another one instead: the earlier one is superseded, unless the one now named was itself superseded
 *   before (an undo back to it): then the earlier one is open again;
 * - a node gone: left as it was (an undo of the delete brings it back as it was).
 */
export function reconcileSuggestions(
  db: Db,
  treeId: string,
  prior: ReadonlyMap<string, string>,
  d: Draft,
  by: string,
  at: number,
) {
  const now = new Map<string, DraftNode>();
  for (const n of d.nodes) if (n.suggestion) now.set(n.nodeId, n);
  const exists = new Set(d.nodes.map((n) => n.nodeId));
  const get = db.prepare(
    "SELECT content, status, decided_by FROM skill_tree_suggestions WHERE id = ? AND tree_id = ? AND node_id = ? AND kind = 'content'",
  );
  const approve = db.prepare(
    "UPDATE skill_tree_suggestions SET status = 'approved', decided_at = ?, decided_by = ?, note = '', edited = ? WHERE id = ?",
  );
  const set = db.prepare(
    "UPDATE skill_tree_suggestions SET status = ?, decided_at = ?, decided_by = ?, edited = 0 WHERE id = ? AND tree_id = ? AND status = 'approved'",
  );
  const reinstated = new Set<string>();
  for (const [nodeId, n] of now) {
    const id = n.suggestion!;
    if (prior.get(nodeId) === id) continue;
    const row = get.get(id, treeId, nodeId) as
      { content: string | null; status: string; decided_by: string | null } | undefined;
    if (!row) continue; // a suggestion of another tree (an imported file): nothing to record
    // Superseded by the owner's approval of another (not by its agent's later one): this write goes back to it.
    if (row.status === 'superseded' && row.decided_by === by) reinstated.add(nodeId);
    const same = row.content !== null && canonicalJson(JSON.parse(row.content)) === canonicalJson(n.content);
    approve.run(at, by, same ? 0 : 1, id);
  }
  for (const [nodeId, id] of prior) {
    if (!exists.has(nodeId)) continue;
    const current = now.get(nodeId)?.suggestion ?? null;
    if (current === id) continue;
    if (current === null || reinstated.has(nodeId)) set.run('open', null, null, id, treeId);
    else set.run('superseded', at, by, id, treeId);
  }
}
