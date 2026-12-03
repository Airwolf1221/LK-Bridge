/**
 * The Skill Tree Builder's draft (T1, ADR 0091): one tree as the owner builds it on the dashboard's canvas.
 *
 * A draft has three parts that never mix:
 *
 * - the **definition** fields: what the engine's `loadGraph` reads (identity, kind, currency, scope, roots, nodes with
 *   their category, price and transit flag, edges, and each node's content: effects, Mastery options, predicates);
 * - the **annotations**: the builder's own bookkeeping per node (region, status, the owner's intent, who wrote the
 *   content and when) and the tree's regions and rule version;
 * - the **layout**: positions, groups and their orbits, colours and labels.
 *
 * Only the first enters the definition, so moving a node, renaming its label or recolouring a region never changes the
 * tree's digest (`toDefinition`).
 */
import * as z from 'zod';

export const TREE_KINDS = ['combat', 'profession', 'racial', 'condition', 'ascendant', 'divine'] as const;
export const CURRENCIES = ['ordinary', 'racial', 'ascendant', 'divine'] as const;
export const NODE_CATEGORIES = ['minor', 'ability', 'improvement', 'mastery', 'signature', 'system'] as const;
export const NODE_STATUSES = ['blank', 'drafted', 'approved'] as const;
export const ROOT_TYPES = ['class', 'mirror', 'centre', 'fact', 'tree'] as const;
export const RULE_VERSIONS = ['skills-v2', 'skills-v1'] as const;
export const STAT_TARGETS = [
  'STR',
  'AGI',
  'END',
  'INT',
  'MND',
  'SKL_HP',
  'SKL_AP',
  'SKL_STA',
  'apRate',
  'staRate',
] as const;
export const STACK_GROUPS = ['skill', 'system', 'mastery'] as const;
export const FACT_KINDS = [
  'vocation',
  'pillar',
  'achievement',
  'subrace',
  'stage',
  'faculty',
  'domain',
  'ability',
  'discipline',
] as const;

export type TreeKind = (typeof TREE_KINDS)[number];
export type NodeCategory = (typeof NODE_CATEGORIES)[number];
export type NodeStatus = (typeof NODE_STATUSES)[number];

/** The categories that are placed as typed blanks for agents to fill (T2); `minor` is the owner's stat node. */
export const TYPED_BLANK_CATEGORIES: readonly NodeCategory[] = [
  'ability',
  'improvement',
  'signature',
  'system',
  'mastery',
];

/** The currency a kind of tree spends, as the engine requires it (`graph currency mismatch`). */
export const CURRENCY_OF: Record<TreeKind, (typeof CURRENCIES)[number]> = {
  combat: 'ordinary',
  profession: 'ordinary',
  racial: 'racial',
  condition: 'racial',
  ascendant: 'ascendant',
  divine: 'divine',
};

const id = z.string().trim().min(1).max(120);
const text = (max: number) => z.string().max(max);
const author = z.string().trim().min(1).max(120);
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const finite = z.number().finite();
const price = z.string().regex(/^[1-9]\d{0,8}$/);

const factShape = z.object({ kind: z.enum(FACT_KINDS), id, raceId: id.optional() });

export const qualificationShape = z.discriminatedUnion('type', [
  z.object({ type: z.literal('class'), classId: id }),
  z.object({ type: z.literal('mirror'), classId: id, vocation: id }),
  z.object({ type: z.literal('centre'), adeptClass: id, firstPillar: id }),
  z.object({ type: z.literal('fact'), fact: factShape }),
  z.object({ type: z.literal('tree') }),
]);

/**
 * A node's content: the engine fields an agent (T2) or the owner fills. Checked loosely here and fully by the engine
 * (`inspectGraph`), so a malformed effect is reported on the canvas rather than refused at save.
 */
export const contentShape = z
  .object({
    name: text(200).optional(),
    description: text(8000).optional(),
    effects: z.array(z.unknown()).max(64).optional(),
    mastery: z
      .object({ options: z.array(z.unknown()).max(64) })
      .loose()
      .optional(),
    purchasePredicates: z.array(z.unknown()).max(64).optional(),
    continuingPredicates: z.array(z.unknown()).max(64).optional(),
    domains: z.array(z.string()).max(64).optional(),
  })
  .loose();
export type NodeContent = z.infer<typeof contentShape>;

/** A region; its `note` is the owner's word to agents about what belongs there (T2). */
export const regionShape = z.object({ id, label: text(80), colour, note: text(4000).default('') });
export const rootShape = z.object({
  rootId: id,
  mode: z.enum(['continuing', 'purchase-only']),
  qualification: qualificationShape,
  region: id.nullable().default(null),
});
export const nodeShape = z.object({
  nodeId: id,
  category: z.enum(NODE_CATEGORIES),
  region: id.nullable().default(null),
  price: price.default('1'),
  transit: z.boolean(),
  hiddenOffer: z.boolean().default(false),
  lkRef: z
    .string()
    .regex(/^[a-z](?:[a-z0-9]{7}|[a-z0-9]{23})$/)
    .nullable()
    .default(null),
  status: z.enum(NODE_STATUSES),
  intent: text(4000).default(''),
  content: contentShape.nullable().default(null),
  /** Who wrote the content: `owner`, or the agent's name (T2). Null for a blank. */
  author: author.nullable().default(null),
  contentAt: z.number().int().nonnegative().nullable().default(null),
  approvedBy: author.nullable().default(null),
  approvedAt: z.number().int().nonnegative().nullable().default(null),
  /**
   * T2 (ADR 0092): the agent's suggestion this node's content was approved from, or null. An annotation (never in the
   * definition); each save brings the suggestions' state in line with it.
   */
  suggestion: id.nullable().default(null),
});
export const layoutNodeShape = z.object({
  x: finite,
  y: finite,
  group: id.nullable().default(null),
  orbit: z.number().int().min(0).max(15).nullable().default(null),
  slot: z.number().int().min(0).max(359).nullable().default(null),
  /** Anchored to the centre of its group (`group` is set; there is no orbit or slot). */
  centre: z.boolean().default(false),
  label: text(120).default(''),
  colour: colour.nullable().default(null),
});
/** A Path of Exile-style group: a centre and concentric orbits, each with a number of evenly spaced slots. */
export const groupShape = z.object({
  id,
  x: finite,
  y: finite,
  orbits: z
    .array(z.object({ radius: z.number().positive().max(100_000), slots: z.number().int().min(1).max(360) }))
    .max(16),
  label: text(120).default(''),
  colour: colour.nullable().default(null),
});
export const layoutShape = z
  .object({
    nodes: z.record(id, layoutNodeShape).default({}),
    groups: z.array(groupShape).default([]),
  })
  .superRefine((layout, ctx) => {
    // A group's centre is held by at most one element, and only by one of that group's own.
    const held = new Map<string, string>();
    for (const [element, l] of Object.entries(layout.nodes)) {
      if (!l.centre) continue;
      const at = ['nodes', element] as const;
      if (l.group === null || !layout.groups.some((g) => g.id === l.group))
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'group'],
          message: 'A centre anchor needs a group of this tree.',
        });
      else if (l.orbit !== null || l.slot !== null)
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'centre'],
          message: 'An element on a group’s centre has no orbit or slot.',
        });
      else if (held.has(l.group))
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'centre'],
          message: `The centre of group “${l.group}” is already held by “${held.get(l.group)}”.`,
        });
      else held.set(l.group, element);
    }
  });

export const draftShape = z.object({
  graphId: id,
  version: id,
  title: text(200).default(''),
  /** T2 (ADR 0092): the owner's description of the tree, for agents (an annotation, never in the definition). */
  description: text(8000).default(''),
  kind: z.enum(TREE_KINDS),
  currency: z.enum(CURRENCIES),
  raceId: id.nullable().default(null),
  conditionId: id.nullable().default(null),
  achievement: z
    .object({ id, mode: z.enum(['continuing', 'purchase-only']) })
    .nullable()
    .default(null),
  domains: z.array(id).max(64).default([]),
  ruleVersion: z.enum(RULE_VERSIONS).default('skills-v2'),
  regions: z.array(regionShape).max(64).default([]),
  roots: z.array(rootShape).default([]),
  nodes: z.array(nodeShape).default([]),
  edges: z.array(z.tuple([id, id])).default([]),
  layout: layoutShape.default({ nodes: {}, groups: [] }),
});

export type Draft = z.output<typeof draftShape>;
export type DraftInput = z.input<typeof draftShape>;
export type DraftNodeInput = z.input<typeof nodeShape>;
export type DraftNode = Draft['nodes'][number];
export type DraftRoot = Draft['roots'][number];
export type Region = Draft['regions'][number];
export type Layout = Draft['layout'];

/**
 * The five attribute regions of a Combat or Profession tree, around the Xiulian centre (the owner's design). Labelled by
 * their attribute keys; the owner renames and recolours them on the canvas.
 */
export const ATTRIBUTE_REGIONS: Region[] = [
  { id: 'STR', label: 'STR', colour: '#c0392b', note: '' },
  { id: 'AGI', label: 'AGI', colour: '#27ae60', note: '' },
  { id: 'END', label: 'END', colour: '#d68910', note: '' },
  { id: 'INT', label: 'INT', colour: '#2e86c1', note: '' },
  { id: 'MND', label: 'MND', colour: '#8e44ad', note: '' },
];

/** An empty draft of a kind, with the scope fields the engine asks of it left for the owner to fill. */
export function emptyDraft(o: {
  graphId: string;
  version?: string | undefined;
  title?: string | undefined;
  kind: TreeKind;
}): Draft {
  const ordinary = o.kind === 'combat' || o.kind === 'profession';
  return draftShape.parse({
    graphId: o.graphId,
    version: o.version ?? 'v1',
    title: o.title ?? '',
    kind: o.kind,
    currency: CURRENCY_OF[o.kind],
    regions: ordinary ? ATTRIBUTE_REGIONS : [],
  });
}

/** Every element id (roots and nodes share one namespace in the engine). */
export const elementIds = (d: Pick<Draft, 'roots' | 'nodes'>): string[] => [
  ...d.roots.map((r) => r.rootId),
  ...d.nodes.map((n) => n.nodeId),
];
