/**
 * T2 (ADR 0092): agents fill the typed blanks of the owner's skill tree drafts. Four tools, all on the bridge's own
 * database (no LegendKeeper call, no budget):
 *
 * - `skill_tree_list` (read): the project's trees with their node counts and open work;
 * - `skill_tree_nodes` (read): one tree's nodes, filtered and paged;
 * - `skill_tree_node` (read): one node's whole context;
 * - `skill_tree_suggest` (write): content for one node or a small batch, or a question for the owner, recorded as
 *   suggestions beside the tree. It never changes the tree: only the owner approves, in the builder. No tool approves,
 *   at any scope.
 */
import * as z from 'zod';
import { NODE_CATEGORIES, NODE_STATUSES } from '../../skilltrees/model.js';
import { SkillTreeError } from '../../skilltrees/errors.js';
import { SUGGEST_BATCH_MAX, type SubmissionItem } from '../../skilltrees/suggestions.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';

const treeArg = z
  .string()
  .min(1)
  .max(250)
  .describe(
    'The tree: its id (st_…), graphId@version, or a graphId held at one version only (skill_tree_list).',
  );
const nodeArg = z.string().min(1).max(120).describe('The node’s id.');

const HINT: Readonly<Record<string, string>> = {
  SUGGESTION_REFUSED:
    'Nothing was stored. Each refusal names its node and the engine’s or the format’s reason: correct those items and submit the batch again (only once per correction); read skill_tree_node for the node’s format and rules.',
  NODE_APPROVED:
    'Nothing was stored. The node is approved: suggest a change only if it is wanted, with revision: true.',
  TOO_MANY_OPEN:
    'Nothing was stored. The owner has a backlog to review on this tree; stop submitting and tell the person.',
  TREE_NOT_FOUND: 'Call skill_tree_list for the trees of this project.',
  TREE_AMBIGUOUS: 'Pass the tree as graphId@version, or its id.',
  NODE_NOT_FOUND: 'Call skill_tree_nodes for the tree’s node ids.',
  ROOT_NOT_SUGGESTABLE: 'Roots are the owner’s; suggest for nodes only.',
  SKILL_TREES_UNAVAILABLE: 'The Skill Tree Builder is not running on this bridge; tell the person.',
};

const contentArg = z
  .record(z.string(), z.unknown())
  .describe(
    'The node’s content, by its category (skill_tree_node gives the format and rules): stat node `effects`; Ability `effects` with a { type: "grant", abilityId } target and `ability` { name, description, cost?, duration?, cooldown?, upkeep?, interruption?, stackingStage? }; Improvement `effects` with a { type: "improvement", abilityIds, change } target and `description`; Mastery `mastery: { options: [{ id, effect }] }`; Signature and System `description` and `effects`. Optional everywhere: `name`, `purchasePredicates`, `continuingPredicates`, `domains` (Divine trees).',
  );
const item = z.object({
  node: nodeArg,
  content: contentArg.optional(),
  rationale: z
    .string()
    .max(4000)
    .optional()
    .describe('Why this content fits here (required with content): the intent, the neighbours, the canon.'),
  revision: z
    .boolean()
    .optional()
    .describe('Required (true) for a suggestion on an approved node: a proposed change to approved content.'),
  replaces: z
    .string()
    .max(64)
    .optional()
    .describe('An earlier open suggestion of yours for the same node, which this one supersedes.'),
  question: z
    .string()
    .max(4000)
    .optional()
    .describe('Instead of content: a question only the owner can decide, left on the node.'),
});
type Item = z.infer<typeof item>;

export function skillTreeTools(deps: ToolDeps) {
  const call = (
    project: string | undefined,
    access: 'read' | 'write',
    fn: (s: NonNullable<NonNullable<ToolDeps['services']>['skillTrees']>, projectId: string) => unknown,
  ) =>
    withProject(deps, project, access, (pd) => {
      try {
        const s = pd.services?.skillTrees;
        if (!s)
          throw new SkillTreeError(503, 'SKILL_TREES_UNAVAILABLE', 'The Skill Tree Builder is not running.');
        return render(fn(s, pd.project.id), pd);
      } catch (e) {
        if (e instanceof SkillTreeError)
          return errorResult(
            { code: e.code, message: e.message, ...e.extra, ...(HINT[e.code] ? { hint: HINT[e.code] } : {}) },
            pd,
          );
        throw e;
      }
    });

  return [
    defineTool({
      name: 'skill_tree_list',
      title: 'List skill trees',
      access: 'read',
      annotations: READ_ANNOTATIONS,
      description:
        'The project’s skill tree drafts (the owner’s Skill Tree Builder): id, name, kind, currency, rule set, the owner’s description, node counts by category and status (blank, drafted, approved), and the open suggestions and questions awaiting the owner. Start here before filling blanks; read get_bridge_guide section "Skill trees" first. LegendKeeper request cost is zero.',
      inputSchema: z.object({ project: projectArg }),
      handler: (a) => call(a.project, 'read', (s, p) => ({ trees: s.agents.list(p) })),
    }),
    defineTool({
      name: 'skill_tree_nodes',
      title: 'List a skill tree’s nodes',
      access: 'read',
      annotations: READ_ANNOTATIONS,
      description:
        'One tree’s nodes, sorted by id and paged (limit, offset; nextOffset): id, category, region, label, status, the owner’s intent note, a summary of any content, and suggestion counts. Filter by region ("" for none), category, status (blank, drafted, approved), hasSuggestions, hasRejections, hasQuestions. To find blanks to fill: status "blank". LegendKeeper request cost is zero.',
      inputSchema: z.object({
        project: projectArg,
        tree: treeArg,
        region: z.string().max(120).optional(),
        category: z.enum(NODE_CATEGORIES).optional(),
        status: z.enum(NODE_STATUSES).optional(),
        hasSuggestions: z.boolean().optional().describe('Has open suggestions (true) or none (false).'),
        hasRejections: z.boolean().optional().describe('Has suggestions the owner rejected (with notes).'),
        hasQuestions: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      }),
      handler: (a) =>
        call(a.project, 'read', (s, p) => {
          const { project: _p, tree, ...f } = a;
          return s.agents.nodes(p, tree, f);
        }),
    }),
    defineTool({
      name: 'skill_tree_node',
      title: 'Read a skill tree node’s context',
      access: 'read',
      annotations: READ_ANNOTATIONS,
      description:
        'One node’s whole context before you suggest for it: its category’s format and the engine rules that bind it (with D63 and D64), the owner’s intent note, its region and the owner’s note for it, current content, neighbours and the elements within `steps` (1–4, default 2), the roots that reach it and the cheapest path cost from each, approved abilities and notables nearby (so yours fit), the tree’s description, and every earlier suggestion with the owner’s rejection notes, and questions with answers. LegendKeeper request cost is zero.',
      inputSchema: z.object({
        project: projectArg,
        tree: treeArg,
        node: nodeArg,
        steps: z.number().int().min(1).max(4).default(2),
      }),
      handler: (a) => call(a.project, 'read', (s, p) => s.agents.node(p, a.tree, a.node, a.steps)),
    }),
    defineTool({
      name: 'skill_tree_suggest',
      title: 'Suggest content for skill tree nodes',
      access: 'write',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description: `Submit content for one node (node, content, rationale) or up to ${SUGGEST_BATCH_MAX} (items), or leave a question on a node (node, question) for something only the owner can decide. A suggestion is recorded beside the tree and never changes it: the owner reviews, edits, approves or rejects it in the builder (no tool approves). Content is checked first: the category’s format, then the engine (the whole tree with the node filled must still load under the tree’s rule set); a refusal names the engine’s reason and nothing of the batch is stored. A node already approved takes a suggestion only with revision: true. Your identity is recorded from your connection. LegendKeeper request cost is zero.`,
      inputSchema: item.partial().extend({
        project: projectArg,
        tree: treeArg,
        items: z.array(item).min(1).max(SUGGEST_BATCH_MAX).optional(),
      }),
      handler: (a, ctx) =>
        call(a.project, 'write', (s, p) => {
          const { project: _p, tree, items, ...single } = a;
          const given = Object.values(single).some((v) => v !== undefined);
          if (items && given)
            throw new SkillTreeError(
              400,
              'INVALID_INPUT',
              'Use the single form (node, …) or items, not both.',
            );
          if (!items && single.node === undefined)
            throw new SkillTreeError(400, 'INVALID_INPUT', 'Name the node (or pass items).');
          const list = (items ?? [single as Item]).map(toSubmission);
          const principal = ctx.principal;
          if (!principal)
            throw new SkillTreeError(401, 'NO_PRINCIPAL', 'This connection has no identity to record.');
          const t = s.agents.resolve(p, tree);
          const { draft } = s.store.get(p, t.id);
          const made = s.suggestions.submit({ id: t.id, draft }, list, {
            principalId: principal.principalId,
            label: principal.label,
          });
          return {
            tree: { id: t.id, graphId: t.graphId, version: t.version },
            recorded: made,
            note: 'Recorded for the owner’s review; the tree is unchanged until they approve. Follow up with skill_tree_node.',
          };
        }),
    }),
  ];
}

function toSubmission(i: Item): SubmissionItem {
  if (i.node === undefined) throw new SkillTreeError(400, 'INVALID_INPUT', 'Every item names its node.');
  if (i.question !== undefined) {
    if (
      i.content !== undefined ||
      i.rationale !== undefined ||
      i.revision !== undefined ||
      i.replaces !== undefined
    )
      throw new SkillTreeError(
        400,
        'INVALID_INPUT',
        `${i.node}: a question carries no content; send the question and the content as two items.`,
      );
    return { node: i.node, question: i.question };
  }
  if (i.content === undefined)
    throw new SkillTreeError(
      400,
      'INVALID_INPUT',
      `${i.node}: pass content (with its rationale) or a question.`,
    );
  return {
    node: i.node,
    content: i.content,
    rationale: i.rationale ?? '',
    revision: i.revision,
    replaces: i.replaces,
  };
}
