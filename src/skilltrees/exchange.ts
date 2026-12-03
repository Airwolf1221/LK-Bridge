/**
 * Export and import of a skill tree draft (T1, ADR 0091): one JSON document with the definition, the builder's
 * annotations and the layout as separate parts. The definition part is the engine's own format (`toDefinition`), so a
 * complete tree's definition loads with `loadGraph` as it is; the layout part never affects it.
 *
 * Import accepts the builder's document, or a bare engine definition (no annotations or layout: every node with
 * content is taken as approved, every other as blank, and the nodes are laid out in rings around their roots).
 */
import * as z from 'zod';
import { checkDraft, toDefinition } from './check.js';
import { draftShape, type Draft, type DraftInput, type NodeContent } from './model.js';

export const EXCHANGE_FORMAT = 'lk-bridge.skill-tree/1';
/** The largest import accepted (bytes of JSON). */
export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;

/** The fields of a node's content that are not engine fields: they travel in the annotations. */
const ENGINE_CONTENT = new Set([
  'effects',
  'mastery',
  'purchasePredicates',
  'continuingPredicates',
  'domains',
]);

export function exportDraft(d: Draft, now: number) {
  const check = checkDraft(d);
  return {
    format: EXCHANGE_FORMAT,
    exportedAt: new Date(now).toISOString(),
    complete: check.complete,
    digest: check.digest,
    definition: toDefinition(d),
    annotations: {
      title: d.title,
      description: d.description,
      ruleVersion: d.ruleVersion,
      regions: d.regions,
      roots: Object.fromEntries(d.roots.map((r) => [r.rootId, { region: r.region }])),
      nodes: Object.fromEntries(
        d.nodes.map((n) => [
          n.nodeId,
          {
            region: n.region,
            status: n.status,
            intent: n.intent,
            author: n.author,
            contentAt: n.contentAt,
            approvedBy: n.approvedBy,
            approvedAt: n.approvedAt,
            suggestion: n.suggestion,
            extra: Object.fromEntries(
              Object.entries(n.content ?? {}).filter(([k]) => !ENGINE_CONTENT.has(k)),
            ),
          },
        ]),
      ),
    },
    layout: d.layout,
  };
}

const looseNode = z
  .object({
    nodeId: z.string(),
    category: z.string(),
    price: z.union([z.string(), z.number()]).optional(),
    transit: z.boolean().optional(),
    hiddenOffer: z.boolean().optional(),
    lkRef: z.string().optional(),
    effects: z.array(z.unknown()).optional(),
    purchasePredicates: z.array(z.unknown()).optional(),
    continuingPredicates: z.array(z.unknown()).optional(),
    domains: z.array(z.string()).optional(),
    mastery: z
      .object({ options: z.array(z.unknown()).optional() })
      .loose()
      .optional(),
  })
  .loose();
const looseDefinition = z
  .object({
    graphId: z.string(),
    version: z.string(),
    kind: z.string(),
    currency: z.string(),
    raceId: z.string().optional(),
    conditionId: z.string().optional(),
    achievement: z.object({ id: z.string(), mode: z.string() }).optional(),
    domains: z.array(z.string()).optional(),
    roots: z.array(z.object({ rootId: z.string(), qualification: z.unknown(), mode: z.string() }).loose()),
    nodes: z.array(looseNode),
    edges: z.array(z.tuple([z.string(), z.string()])),
  })
  .loose();
const looseAnnotations = z
  .object({
    title: z.string().optional(),
    description: z.string().optional(),
    ruleVersion: z.string().optional(),
    regions: z.array(z.unknown()).optional(),
    roots: z.record(z.string(), z.object({ region: z.string().nullable().optional() }).loose()).optional(),
    nodes: z
      .record(z.string(), z.object({ extra: z.record(z.string(), z.unknown()).optional() }).loose())
      .optional(),
  })
  .loose();
const document = z
  .object({
    format: z.literal(EXCHANGE_FORMAT),
    definition: looseDefinition,
    annotations: looseAnnotations.optional(),
    layout: z.unknown().optional(),
  })
  .loose();

export class ImportError extends Error {
  override readonly name = 'ImportError';
}

function contentOf(n: z.infer<typeof looseNode>, extra: Record<string, unknown>): NodeContent | null {
  const c: Record<string, unknown> = { ...extra };
  if (n.effects?.length) c.effects = n.effects;
  if (n.purchasePredicates?.length) c.purchasePredicates = n.purchasePredicates;
  if (n.continuingPredicates?.length) c.continuingPredicates = n.continuingPredicates;
  if (n.domains?.length) c.domains = n.domains;
  if (n.mastery?.options?.length) c.mastery = { options: n.mastery.options };
  return Object.keys(c).length ? c : null;
}

/** Rings around the roots: each node at its breadth-first distance from the nearest root. */
export function ringLayout(d: Pick<Draft, 'roots' | 'nodes' | 'edges'>): Draft['layout'] {
  const adjacent = new Map<string, string[]>();
  for (const [a, b] of d.edges) {
    adjacent.set(a, [...(adjacent.get(a) ?? []), b]);
    adjacent.set(b, [...(adjacent.get(b) ?? []), a]);
  }
  const depth = new Map<string, number>(d.roots.map((r) => [r.rootId, 0]));
  const queue = d.roots.map((r) => r.rootId);
  for (let i = 0; i < queue.length; i++)
    for (const next of adjacent.get(queue[i]!) ?? [])
      if (!depth.has(next)) {
        depth.set(next, depth.get(queue[i]!)! + 1);
        queue.push(next);
      }
  const far = Math.max(0, ...depth.values()) + 1;
  const rings = new Map<number, string[]>();
  for (const id of [...d.roots.map((r) => r.rootId), ...d.nodes.map((n) => n.nodeId)]) {
    const k = depth.get(id) ?? far;
    rings.set(k, [...(rings.get(k) ?? []), id]);
  }
  const nodes: Draft['layout']['nodes'] = {};
  for (const [k, ids] of rings)
    ids.forEach((id, i) => {
      const angle = (2 * Math.PI * i) / ids.length;
      const radius = k * 140;
      nodes[id] = {
        x: Math.round(radius * Math.cos(angle)),
        y: Math.round(radius * Math.sin(angle)),
        group: null,
        orbit: null,
        slot: null,
        centre: false,
        label: '',
        colour: null,
      };
    });
  return { nodes, groups: [] };
}

/** A draft from an export document or a bare engine definition. Throws ImportError naming what is wrong. */
export function importDocument(input: unknown): Draft {
  const asDoc = document.safeParse(input);
  const bare = asDoc.success ? null : looseDefinition.safeParse(input);
  if (!asDoc.success && !bare?.success)
    throw new ImportError(
      `Neither a Skill Tree Builder export (format “${EXCHANGE_FORMAT}”) nor an engine definition: ${asDoc.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join('.') || 'document'}: ${i.message}`)
        .join('; ')}`,
    );
  const def = asDoc.success ? asDoc.data.definition : bare!.data!;
  const notes = asDoc.success ? asDoc.data.annotations : undefined;
  const ann = notes?.nodes ?? {};
  const draft: DraftInput = {
    graphId: def.graphId,
    version: def.version,
    title: notes?.title ?? '',
    description: notes?.description ?? '',
    kind: def.kind as Draft['kind'],
    currency: def.currency as Draft['currency'],
    raceId: def.raceId ?? null,
    conditionId: def.conditionId ?? null,
    achievement: def.achievement ? (def.achievement as Draft['achievement']) : null,
    domains: def.domains ?? [],
    ...(notes?.ruleVersion ? { ruleVersion: notes.ruleVersion as Draft['ruleVersion'] } : {}),
    regions: (notes?.regions ?? []) as Draft['regions'],
    roots: def.roots.map((r) => ({
      rootId: r.rootId,
      mode: r.mode as Draft['roots'][number]['mode'],
      qualification: r.qualification as Draft['roots'][number]['qualification'],
      region: notes?.roots?.[r.rootId]?.region ?? null,
    })),
    nodes: def.nodes.map((n) => {
      const a = (ann[n.nodeId] ?? {}) as Record<string, unknown>;
      const content = contentOf(n, (a.extra as Record<string, unknown> | undefined) ?? {});
      return {
        nodeId: n.nodeId,
        category: n.category as Draft['nodes'][number]['category'],
        price: String(n.price ?? '1'),
        transit: n.transit ?? false,
        hiddenOffer: n.hiddenOffer ?? false,
        lkRef: n.lkRef ?? null,
        status:
          (a.status as Draft['nodes'][number]['status'] | undefined) ?? (content ? 'approved' : 'blank'),
        intent: typeof a.intent === 'string' ? a.intent : '',
        content,
        author: typeof a.author === 'string' ? a.author : content ? 'owner' : null,
        contentAt: typeof a.contentAt === 'number' ? a.contentAt : null,
        approvedBy: typeof a.approvedBy === 'string' ? a.approvedBy : null,
        approvedAt: typeof a.approvedAt === 'number' ? a.approvedAt : null,
        suggestion: typeof a.suggestion === 'string' ? a.suggestion : null,
        region: typeof a.region === 'string' ? a.region : null,
      };
    }),
    edges: def.edges,
  };
  const parsed = draftShape.safeParse({
    ...draft,
    layout: asDoc.success && asDoc.data.layout !== undefined ? asDoc.data.layout : { nodes: {}, groups: [] },
  });
  if (!parsed.success)
    throw new ImportError(
      `The document does not make a valid draft: ${parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.') || 'document'}: ${i.message}`)
        .join('; ')}`,
    );
  const out = parsed.data;
  if (!Object.keys(out.layout.nodes).length) out.layout = ringLayout(out);
  return out;
}
