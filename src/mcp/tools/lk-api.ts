/**
 * The low-level layer (PLAN §7, amendment 2): list, describe, read, write, batch, paginate_all. All 89 registry
 * operations are reachable through `lk_api_read` and `lk_api_write`, which hand them to the job engine, so every
 * guard (versions, unsupported blocks, cascade confirmation, member admin, read-only, policy) applies.
 */
import * as z from 'zod';
import { isLegacyName } from '../../art/layout.js';
import type { LmrMode } from '../../jobs/lmr-hook.js';
import type { JobEngine, OpParams } from '../../jobs/index.js';
import { getOperation, operations, type OperationDef } from '../../lk/index.js';
import type { McpToolContext, McpToolProvider, McpToolResult } from '../server.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { unknownOperationBody } from './discovery.js';
import { canonicalBody } from './shape.js';
import { sidebarFrom } from '../../facts/sidebar.js';
import {
  subjectRenameNeedsFacts,
  subjectRenameRefusal,
  type SubjectRenameContext,
} from '../../packs/rename/guard.js';
import { liveRead } from './repo.js';
import { plainRenameArg } from './resources.js';
import {
  costClass,
  detailSchema,
  lastMajorRevisionArg,
  paramsSchema,
  rateCostText,
  referencedDefs,
  versionReader,
} from './schemas.js';
import {
  errorFromThrown,
  errorResult,
  mcpOrigin,
  projectArg,
  render,
  runResultBody,
  shapeRead,
  withProject,
  type ProjectDeps,
  type ToolDeps,
} from './shape.js';
import { chronologyTableNote } from './chronology-note.js';
import { mintClientId } from '../../jobs/ids.js';
import { SiblingSim } from '../../resources/plan.js';
import { classifyName } from '../../tree/classify.js';
import { plainCreateArg } from './resources.js';
import {
  steerCreate,
  steeringContext,
  steerRefusal,
  steerRefusals,
  type SteerVerdict,
} from '../../packs/steer-create.js';

const TAGS = [...new Set(operations.map((o) => o.tag))];

// ------------------------------------------------------------------------------------------------ one operation

export type OperationTool = 'lk_api_read' | 'lk_api_write';

export function toolFor(op: OperationDef): OperationTool {
  return op.kind === 'read' ? 'lk_api_read' : 'lk_api_write';
}

export interface ExecuteInput {
  readonly operationId: string;
  readonly params: OpParams;
  readonly detail: 'summary' | 'full';
  readonly propertyVersion?: string | undefined;
  readonly allowUnsupportedLoss?: boolean | undefined;
  readonly confirm?: 'cascade' | undefined;
  /** v3 F3c (ADR 0051): the caller's Last Major Revision override (writes only). */
  readonly lastMajorRevision?: LmrMode | undefined;
  /** ADR 0058 amendment (C): why a subject is renamed plainly (an `updateResource` on a pack project). */
  readonly plainRename?: { readonly reason: string } | undefined;
  /** v3 F13 (ADR 0083, C2b): why a page is created plainly on a pack project (the owner's exception). */
  readonly plainCreate?: { readonly reason: string } | undefined;
}

const propertyVersionArg = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .optional()
  .describe('The bridge propertyVersion from a property read, for updateProperty or deleteProperty.');

const versionsSidebarProperty = (op: string) => op === 'updateProperty' || op === 'deleteProperty';
const propertyExpectation = (hash: string) => ({
  state: 'property' as const,
  hash,
  label: 'sidebar property',
});
const invalidPropertyVersion = {
  code: 'INVALID_PARAMS',
  message: 'propertyVersion is accepted for updateProperty and deleteProperty.',
};

const CREATE_OPS = new Set(['createResource', 'createResourceFromTemplate', 'createManyResources']);

/**
 * v3 F13 (ADR 0083, C2b): the low-level creates of one call (lk_api_write) or one batch (lk_api_batch) on a pack
 * project. A substantive owner, a character, a territory or an index is refused (USE_ARKONA_CREATE_OWNER,
 * USE_ARKONA_CREATE_CHARACTER, USE_ARKONA_CREATE_TERRITORY, USE_CREATE_INDEX) with the ready-made call, unless
 * `plainCreate` gives the owner's reason; every create that is still allowed is placed in its parent's order (T11, or
 * the narrative order) by its own write: `after` or `before` its correct neighbour, worked out over the siblings as the
 * batch leaves them (a page made earlier in it included, its id minted when the call gave none), so nothing lands at
 * LegendKeeper's default place. Off a pack project nothing changes.
 */
export function lowLevelCreates(
  pd: ProjectDeps,
  calls: readonly {
    readonly operationId: string;
    readonly params: OpParams;
    readonly plainCreate?: { readonly reason: string } | undefined;
  }[],
):
  | { readonly ok: true; readonly params: OpParams[] }
  | { readonly ok: false; readonly refusal: Record<string, unknown> & { code: string; message: string } } {
  const out = calls.map((c) => c.params);
  if (!calls.some((c) => CREATE_OPS.has(c.operationId))) return { ok: true, params: out };
  const services = pd.services;
  const projectId = pd.project.id;
  const sc = steeringContext(services?.packs, services?.tree.queries, projectId);
  if (!sc || !services) return { ok: true, params: out };
  const tree = services.tree.queries;
  const types = services.registry.forProject(projectId);
  const templates = types.store.templates().templates;
  const made = new Set<string>();
  const sim = new SiblingSim(
    (parentId) => (made.has(parentId) ? [] : tree.children(projectId, parentId).data),
    (parentId) => types.orderFor(parentId),
  );
  const refused: { key: string; what: string; verdict: SteerVerdict }[] = [];
  const nameOf = (body: Record<string, unknown>): string | null => {
    if (typeof body.name === 'string' && body.name.trim() !== '') return body.name;
    const t =
      typeof body.templateId === 'string' ? templates.find((x) => x.id === body.templateId) : undefined;
    return t?.name
      ? t.name
          .replace(/\s*\bTemplate\b\s*/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : null;
  };
  calls.forEach((c, i) => {
    if (!CREATE_OPS.has(c.operationId)) return;
    const body = { ...((c.params.body ?? {}) as Record<string, unknown>) };
    const resources =
      c.operationId === 'createManyResources' && Array.isArray(body.resources)
        ? (body.resources as Record<string, unknown>[])
        : [body];
    resources.forEach((r, j) => {
      const name = nameOf(r);
      if (!name) return;
      const parentId = typeof r.parentId === 'string' ? r.parentId : null;
      const parent = parentId && !made.has(parentId) ? (tree.node(projectId, parentId).data ?? null) : null;
      const what = `call ${i + 1}${resources.length > 1 ? `, resource ${j + 1}` : ''} (${classifyName(name).displayName})`;
      if (!c.plainCreate) {
        const v = steerCreate(sc, {
          key: `${i}${resources.length > 1 ? `.${j}` : ''}`,
          rawName: name,
          templateId: typeof r.templateId === 'string' ? r.templateId : null,
          parent,
          ...(parentId && !parent ? { parentLabel: parentId } : {}),
          low: true,
        });
        if (v) refused.push({ key: `${i}${resources.length > 1 ? `.${j}` : ''}`, what, verdict: v });
      }
      if (typeof r.id === 'string') made.add(r.id);
    });
    if (c.operationId === 'createManyResources' || !body.parentId || body.after || body.before) return;
    // The place: after or before the correct neighbour, among the siblings as the batch leaves them.
    const name = nameOf(body);
    if (!name || typeof body.parentId !== 'string') return;
    const cls = classifyName(name);
    const id = typeof body.id === 'string' ? body.id : mintClientId();
    const page = {
      id,
      displayName: cls.displayName,
      kind: cls.kind,
      rawName: name,
      ...(cls.kind === 'index' ? { indexRole: cls.role ?? ('subject' as const) } : {}),
    };
    const slot = sim.slot(body.parentId, page);
    sim.insert(body.parentId, { ...page, isNew: true }, slot);
    made.add(id);
    out[i] = { ...c.params, body: { ...body, id, ...slot } };
  });
  if (refused.length === 0) return { ok: true, params: out };
  if (refused.length === 1 && calls.length === 1)
    return { ok: false, refusal: steerRefusal(refused[0]!.verdict, refused[0]!.what) };
  return { ok: false, refusal: steerRefusals(refused, calls.length === 1 ? 'lk_api_write' : 'lk_api_batch') };
}

/** CR-2026-11-R3 (R3-58): a page read live (`getResource`) by the steering, handed on so no guard reads it again. */
export interface SteeringRead {
  readonly op: 'getResource';
  readonly path: { readonly resourceId: string };
  readonly body: unknown;
}

/** What the rename steering decided for one operation. */
export interface SubjectRenameVerdict {
  /** The refusal body (`USE_ARKONA_RENAME`), or null. */
  readonly refusal: Record<string, unknown> | null;
  /**
   * CR-2026-11-R3 (R3-58): the page's sidebar could not be read live: the result `update_resource` gives when its own
   * read fails (`READ_DELAYED`, or LegendKeeper's error). Nothing is written or queued.
   */
  readonly failed?: McpToolResult;
  /** CR-2026-11-R3 (R3-58): the page as the steering read it live, when it did. */
  readonly read?: SteeringRead;
}

/** CR-2026-11-R3 (R3-58): the call the steering's live read is made for (in the tool's own name, counted in its cost). */
export interface SteeringCaller {
  readonly ctx: McpToolContext;
  readonly tool: string;
  /** Pages already read by this call (a batch reads each page once). */
  readonly reads?: Map<string, SteeringRead>;
}

/**
 * v3 F7 (ADR 0070, G6): a raw createAssetFolder may not make a retired Forms, Outfits or Details folder (the art layout
 * has the character's folder, its Wardrobe and Wardrobe / <Outfit> only).
 */
export function legacyFolderRefusal(
  operationId: string,
  params: unknown,
): { code: string; message: string } | null {
  if (operationId !== 'createAssetFolder') return null;
  const name = ((params as { body?: { name?: unknown } } | null)?.body ?? {}).name;
  if (typeof name !== 'string' || !isLegacyName(name)) return null;
  return {
    code: 'LEGACY_ART_FOLDER',
    message: `A folder named “${name}” is never made: Forms, Outfits and Details are retired. Character art goes in the character’s folder (design pieces) and its Wardrobe (outfit pieces, through arkona_add_character_art: one group per outfit).`,
  };
}

/**
 * v3 F14 (ADR 0084, E4): LegendKeeper cannot take an end away from an event. Its update's `end` is a number (the vendored
 * spec's EventUpdateParams, `additionalProperties: false`): `null` is refused by the schema, and leaving `end` out keeps
 * the stored end. The supported way, the one the chronology's own "range → single day" repair takes, is to make the
 * event again: refused here with the way to do it, before any budget is spent.
 */
export function eventEndRefusal(
  operationId: string,
  params: unknown,
): { code: string; message: string } | null {
  if (operationId !== 'updateEvent') return null;
  const body = (params as { body?: Record<string, unknown> } | null)?.body;
  if (!body || !Object.hasOwn(body, 'end') || body.end !== null) return null;
  return {
    code: 'EVENT_END_NOT_CLEARABLE',
    message:
      'updateEvent cannot take an event’s end away: LegendKeeper’s update has no way to clear `end` (it takes a number; null is refused, and leaving it out keeps the stored end). To make a range a single day the event is made again: for a chronology event, use sync_timeline_event (the row is the authority; a range made a single day is confirmed with confirm_shape_change) or update_timeline_event with the single date; for any other timeline, lk_api_batch with deleteEvent then createEvent (the same laneId, name, uri, detail and start, and no end). No budget was spent.',
  };
}

/**
 * ADR 0058 amendment (C): an `updateResource` that changes a subject's name on a project with an approved setting pack
 * is `arkona_rename`'s: the refusal body (`USE_ARKONA_RENAME`), or null.
 *
 * CR-2026-11-R3 (R3-58): the tree holds a page's sidebar only once its properties pass has read it, so a page made or
 * changed since has none there and a Subject fact would not be seen. When the stored sidebar is unknown and the answer
 * turns on it (the page is not already known to be a subject's: a character's set, a pack owner, the index of a
 * subject's set), the page is read live ONCE (`getResource`, through the governor in the calling tool's name, counted
 * in the call's cost), as `update_resource` reads it. A page that cannot be read is answered as `update_resource`
 * answers it: the read's own result, nothing written; a page read without a sidebar has no Subject fact.
 */
export async function subjectRenameIn(
  pd: ProjectDeps,
  opId: string,
  params: OpParams,
  caller?: SteeringCaller,
): Promise<SubjectRenameVerdict> {
  if (opId !== 'updateResource') return { refusal: null };
  const name = (params.body as { name?: unknown } | undefined)?.name;
  const id = params.path?.resourceId;
  const services = pd.services;
  if (typeof name !== 'string' || typeof id !== 'string' || !services?.packs) return { refusal: null };
  const projectId = pd.project.id;
  const node = services.tree.queries.node(projectId, id).data;
  if (!node) return { refusal: null };
  const types = services.registry.forProject(projectId);
  const sidebar = services.tree.queries.sidebars(projectId, [id]).data.get(id) ?? null;
  const context: SubjectRenameContext = {
    packs: services.packs,
    projectId,
    node,
    newName: name,
    characterOf: (pageId) => {
      try {
        return types.characterOfPage(pageId).ok;
      } catch {
        return false;
      }
    },
    factKeys: sidebar ? sidebar.flatMap((b) => (b.rows ?? []).map((r) => r.key)) : null,
    childrenOf: (indexId) => services.tree.queries.children(projectId, indexId).data,
  };
  if (!caller || !subjectRenameNeedsFacts(context)) return { refusal: subjectRenameRefusal(context) };
  let read = caller.reads?.get(id);
  if (!read) {
    const r = await liveRead(pd, caller.ctx, caller.tool, 'getResource', { path: { resourceId: id } });
    if (!r.ok) return { refusal: null, failed: r.result };
    read = { op: 'getResource', path: { resourceId: id }, body: r.value };
    caller.reads?.set(id, read);
  }
  const factKeys = sidebarFrom(read.body)
    .filter((p) => p.kind === 'keyValue')
    .flatMap((p) => (p.rows ?? []).map((row) => row.key));
  return { refusal: subjectRenameRefusal({ ...context, factKeys }), read };
}

/**
 * Runs ONE operation through the engine on behalf of `tool`. The read/write mismatch is refused here, before the
 * engine is called, so it spends no budget and records nothing.
 */
export async function executeOne(
  deps: ProjectDeps,
  tool: string,
  expected: OperationTool | 'any',
  input: ExecuteInput,
  ctx: McpToolContext,
): Promise<McpToolResult> {
  const op = getOperation(input.operationId);
  if (!op) {
    return errorResult(unknownOperationBody(input.operationId, ctx.showLowLevelTools === true), deps);
  }
  const right = toolFor(op);
  if (expected !== 'any' && right !== expected) {
    return errorResult(
      {
        code: 'WRONG_TOOL_FOR_OPERATION',
        message:
          op.kind === 'read'
            ? `${op.operationId} is a read operation. Use lk_api_read. (No budget was spent.)`
            : `${op.operationId} is a ${op.kind} operation that changes data. Use lk_api_write. (No budget was spent.)`,
        operationId: op.operationId,
        kind: op.kind,
        useTool: right,
      },
      deps,
    );
  }
  if (input.propertyVersion && !versionsSidebarProperty(op.operationId))
    return errorResult(invalidPropertyVersion, deps);
  const legacy = legacyFolderRefusal(op.operationId, input.params);
  if (legacy) return errorResult(legacy, deps);
  const endless = eventEndRefusal(op.operationId, input.params);
  if (endless) return errorResult(endless, deps);
  // v3 F13 (ADR 0083, C2b): a create on a pack project is steered to the pack's tools, or placed in its parent's order.
  if (op.kind !== 'read') {
    const lc = lowLevelCreates(deps, [
      {
        operationId: op.operationId,
        params: input.params,
        ...(input.plainCreate ? { plainCreate: input.plainCreate } : {}),
      },
    ]);
    if (!lc.ok) return errorResult(lc.refusal, deps);
    input = { ...input, params: lc.params[0]! };
  }
  let steeringRead: SteeringRead | undefined;
  if (!input.plainRename) {
    const v = await subjectRenameIn(deps, op.operationId, input.params, { ctx, tool });
    if (v.failed) return v.failed;
    if (v.refusal) return errorResult(v.refusal as { code: string; message: string }, deps);
    steeringRead = v.read;
  }
  // v3 F10 (ADR 0078, C4): a write the bridge can attribute to an age table's document carries the chronology note.
  const path = input.params.path as Record<string, unknown> | undefined;
  const tableNote =
    op.kind !== 'read' && typeof path?.resourceId === 'string' && typeof path.documentId === 'string'
      ? chronologyTableNote(deps.services?.chronology, deps.project.id, path.resourceId, path.documentId)
      : {};
  try {
    const origin = mcpOrigin(ctx, tool);
    const r = await deps.engine.run(op.operationId, input.params, {
      project: deps.project.id,
      origin,
      priority: 'P1',
      signal: ctx.signal,
      ...(input.propertyVersion ? { expectCurrent: propertyExpectation(input.propertyVersion) } : {}),
      // CR-2026-11-R3 (R3-58): the page the steering read live, so the guards and a proposal's capture use it as it is
      // (a read this call made, as update_resource hands on its own).
      ...(steeringRead ? { proposal: { prefetched: [steeringRead] } } : {}),
      // CR-2026-11-R3 (R3-49): the reason in the job's title AND its journal entry (ADR 0058 amendment C), as
      // update_resource records it.
      ...(input.plainRename
        ? {
            title: `${op.operationId} (plain rename: ${input.plainRename.reason})`.slice(0, 300),
            journalOperation: { tool, plainRename: input.plainRename.reason },
          }
        : input.plainCreate && CREATE_OPS.has(op.operationId)
          ? {
              title: `${op.operationId} (plain create: ${input.plainCreate.reason})`.slice(0, 300),
              journalOperation: { tool, plainCreate: input.plainCreate.reason },
            }
          : {}),
      ...(input.allowUnsupportedLoss === true ? { allowUnsupportedLoss: true } : {}),
      ...(input.confirm ? { confirm: input.confirm } : {}),
      ...(input.lastMajorRevision ? { lastMajorRevision: input.lastMajorRevision } : {}),
    });
    if (r.status !== 'succeeded') {
      const body = runResultBody(op.operationId, r, input.detail);
      return render(
        {
          ...(r.status !== 'proposal_captured' && r.lastMajorRevision
            ? { ...body, lastMajorRevision: r.lastMajorRevision }
            : body),
          ...tableNote,
        },
        deps,
      );
    }
    const shaped = shapeRead(deps, {
      opId: op.operationId,
      params: input.params,
      value: r.result,
      detail: input.detail,
      origin,
    });
    if ('inline' in shaped) {
      return render(
        {
          status: 'succeeded',
          operationId: op.operationId,
          ...(r.jobId ? { jobId: r.jobId } : {}),
          result: shaped.inline,
          requestIds: r.requestIds,
          ...(r.lastMajorRevision ? { lastMajorRevision: r.lastMajorRevision } : {}),
          ...tableNote,
        },
        deps,
      );
    }
    return render(
      {
        operationId: op.operationId,
        ...(r.jobId ? { jobId: r.jobId } : {}),
        ...shaped,
        ...(r.lastMajorRevision ? { lastMajorRevision: r.lastMajorRevision } : {}),
        ...tableNote,
      },
      deps,
    );
  } catch (e) {
    return errorFromThrown(e, deps);
  }
}

// ------------------------------------------------------------------------------------------------ tools

export function lkApiTools(deps: ToolDeps): McpToolProvider[] {
  const listOperations = defineTool({
    name: 'lk_api_list_operations',
    lowLevel: true,
    title: 'List LegendKeeper operations',
    access: 'read',
    description:
      'Lists the 89 LegendKeeper operations, filterable by tag and kind, with kind, risk and cost class. For work no high-level tool does. Run an operation with lk_api_read (kind read) or lk_api_write (anything else). Cost: none.',
    inputSchema: z.object({
      tag: z
        .string()
        .optional()
        .describe(`One of: ${TAGS.join(', ')} (case-insensitive).`),
      kind: z
        .enum(['read', 'write', 'upload'])
        .optional()
        .describe('read = lk_api_read; write and upload = lk_api_write.'),
      risk: z.enum(['safe', 'destructive', 'admin']).optional(),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: ({ tag, kind, risk, project }) =>
      withProject(deps, project, 'read', (pd) => {
        const list = operations.filter(
          (o) =>
            (tag === undefined || o.tag.toLowerCase() === tag.toLowerCase()) &&
            (kind === undefined || o.kind === kind) &&
            (risk === undefined || o.risk === risk),
        );
        return render(
          {
            count: list.length,
            tags: TAGS,
            operations: list.map((o) => ({
              operationId: o.operationId,
              tag: o.tag,
              kind: o.kind,
              risk: o.risk,
              cost: costClass(o),
              summary: o.summary,
              ...(o.versioned ? { versioned: true } : {}),
              ...(o.paged ? { paged: true } : {}),
            })),
            next: 'lk_api_describe_operation({ operationId }) for the input schema.',
          },
          pd,
        );
      }),
  });

  const describeOperation = defineTool({
    name: 'lk_api_describe_operation',
    lowLevel: true,
    title: 'Describe a LegendKeeper operation',
    access: 'read',
    description:
      'Shows one operation in full: its input schema, risk, whether it is versioned (and which read gives the version) and its rate costs. Call it before an unfamiliar write. Cost: none.',
    inputSchema: z.object({
      operationId: z.string().describe('For example "replaceDocumentBlocks".'),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: ({ operationId, project }, ctx) =>
      withProject(deps, project, 'read', (pd) => {
        const op = getOperation(operationId);
        if (!op) {
          return errorResult(unknownOperationBody(operationId, ctx.showLowLevelTools === true), pd);
        }
        const reader = versionReader(op);
        const body = {
          operationId: op.operationId,
          summary: op.summary,
          tag: op.tag,
          http: `${op.method} ${op.pathTemplate.replace('/projects/{projectId}', '')}`,
          kind: op.kind,
          runWith: toolFor(op),
          risk: op.risk,
          concurrency: op.concurrency,
          versioned: op.versioned,
          ...(reader ? { versionFrom: `${reader} (pass its version as params.ifMatch)` } : {}),
          paged: op.paged,
          rateCost: { class: costClass(op), tiers: op.costs, text: rateCostText(op) },
          guards: guardsFor(op),
          inputSchema: { ...op.inputJsonSchema, $defs: referencedDefs(op.inputJsonSchema) },
        };
        const text = JSON.stringify(body);
        if (text.length <= deps.settings.resultMaxChars) return render(body, pd);
        // A schema as large as the block model: stored, and paged with bridge_result_page.
        const stored = deps.engine.recordResult({
          project: pd.project.id,
          opId: 'lk_api_describe_operation',
          params: { path: { operationId } },
          value: body,
          origin: mcpOrigin(ctx, 'lk_api_describe_operation'),
          title: `describe ${op.operationId}`,
        });
        return render(
          {
            operationId: op.operationId,
            status: 'stored',
            handle: stored.artifactId,
            chars: text.length,
            overview: { ...body, inputSchema: undefined },
            hint: 'The input schema is large. Page it with bridge_result_page({ handle, offset }).',
          },
          pd,
        );
      }),
  });

  const read = defineTool({
    name: 'lk_api_read',
    title: 'Run a LegendKeeper read',
    access: 'read',
    description:
      'Runs ONE read operation by `operationId` (the ids are listed under Operations in get_bridge_guide). The low-level fallback, for what no high-level tool does (for example listMembers); a name that is not an operation id is refused with suggestions. A write operation is refused (use lk_api_write) without spending budget. Results are summaries (detail "full" for whole payloads); over about 40,000 characters they come as a handle for bridge_result_page. Cost: 1 read.',
    inputSchema: z.object({
      operationId: z.string().describe('For example "getDocumentBlocks".'),
      params: paramsSchema.optional(),
      detail: detailSchema,
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: ({ operationId, params, detail, project }, ctx) =>
      withProject(deps, project, 'read', (pd) =>
        executeOne(
          pd,
          'lk_api_read',
          'lk_api_read',
          { operationId, params: (params ?? {}) as OpParams, detail: detail ?? 'summary' },
          ctx,
        ),
      ),
  });

  const write = defineTool({
    name: 'lk_api_write',
    title: 'Run a LegendKeeper write',
    access: 'write',
    description:
      'Runs ONE operation that changes data, by `operationId`. The low-level fallback, for what no high-level tool does: pages, facts, creates, moves, deletes, documents, timelines and maps all have their own tools, which keep the repository’s ordering, canon and lifecycle rules (this tool applies only the engine’s guards). Read first and pass the version as params.ifMatch; a stale one is refused. A read operation is refused (use lk_api_read). On a pack project createResource and createResourceFromTemplate of an owner, a character, a territory or an index are refused with the ready-made pack call (plainCreate { reason }: the owner’s exception), and an allowed create is placed in its parent’s order. A replace or block delete that would lose "unsupported" blocks is refused (allowUnsupportedLoss overrides: ask the person first), and so is deleteResource with cascade unless confirm is "cascade". At scope propose it becomes a proposal; at scope write it is direct, protected canon included (on the owner’s Review page, with Revert; only when the owner asked for it in this conversation). If the result is queued, waiting_budget or proposal_captured the write is NOT lost: never retry it, follow it with bridge_job_status or bridge_proposal_status. Cost: 1 write (an updateResource rename on a pack project may first read the page, 1 read, to see whether it renames a subject).',
    inputSchema: z.object({
      operationId: z.string().describe('For example "updateResource".'),
      propertyVersion: propertyVersionArg,
      params: paramsSchema.optional(),
      allowUnsupportedLoss: z
        .boolean()
        .optional()
        .describe(
          'Only on replaceDocumentBlocks, replaceBlock and deleteBlock: allow the write to remove unsupported blocks.',
        ),
      confirm: z
        .literal('cascade')
        .optional()
        .describe('Required on deleteResource with query.cascade = true.'),
      detail: detailSchema,
      lastMajorRevision: lastMajorRevisionArg,
      plainRename: plainRenameArg,
      plainCreate: plainCreateArg,
      project: projectArg,
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    handler: (
      {
        operationId,
        params,
        allowUnsupportedLoss,
        propertyVersion,
        confirm,
        detail,
        lastMajorRevision,
        plainRename,
        plainCreate,
        project,
      },
      ctx,
    ) =>
      withProject(deps, project, 'write', (pd) =>
        executeOne(
          pd,
          'lk_api_write',
          'lk_api_write',
          {
            operationId,
            params: (params ?? {}) as OpParams,
            detail: detail ?? 'summary',
            allowUnsupportedLoss,
            propertyVersion,
            confirm,
            lastMajorRevision,
            plainRename,
            plainCreate,
          },
          ctx,
        ),
      ),
  });

  const batch = defineTool({
    name: 'lk_api_batch',
    title: 'Run LegendKeeper operations as a batch job',
    access: 'write',
    description:
      'Submits an ordered list of low-level operations as ONE persisted job and returns { jobId, status, eta } at once; onError "stop" (default) or "continue". Use it, not a loop of lk_api_write calls, for multi-step low-level work. Every step is checked before anything is queued. Follow it with bridge_job_status (wait_seconds waits for it); never resubmit it. Cost: the sum of its steps, at job priority.',
    inputSchema: z.object({
      calls: z
        .array(
          z.object({
            operationId: z.string(),
            params: paramsSchema.optional(),
            propertyVersion: propertyVersionArg,
            allowUnsupportedLoss: z.boolean().optional(),
            confirm: z.literal('cascade').optional(),
            plainRename: plainRenameArg,
            plainCreate: plainCreateArg,
          }),
        )
        .min(1)
        .max(500),
      onError: z.enum(['stop', 'stopOnError', 'continue']).optional().describe('Default "stop".'),
      title: z.string().max(200).optional(),
      lastMajorRevision: lastMajorRevisionArg,
      project: projectArg,
    }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    handler: ({ calls, onError, title, lastMajorRevision, project }, ctx) =>
      withProject(deps, project, 'write', async (pd) => {
        // An unknown operation anywhere in the batch refuses the whole batch up front (nothing is queued or spent),
        // with the same suggestions and hint a single call would get.
        const unknown = calls.findIndex((c) => !getOperation(c.operationId));
        if (unknown >= 0) {
          return errorResult(
            unknownOperationBody(calls[unknown]!.operationId, ctx.showLowLevelTools === true, {
              callIndex: unknown,
              message: `Unknown LegendKeeper operation: ${calls[unknown]!.operationId} (call ${unknown + 1} of ${calls.length}). Nothing was queued.`,
            }),
            pd,
          );
        }
        // ADR 0058 amendment (C): a subject's rename on a pack project is arkona_rename's (unless plainRename says why).
        // CR-2026-11-R3 (R3-58): a page whose sidebar the tree has not read is read live when the answer turns on it,
        // once per page, before anything is queued.
        const plain: string[] = [];
        const steering: SteeringCaller = { ctx, tool: 'lk_api_batch', reads: new Map() };
        for (const [i, c] of calls.entries()) {
          if (c.propertyVersion && !versionsSidebarProperty(c.operationId))
            return errorResult({ ...invalidPropertyVersion, callIndex: i }, pd);
          if (c.plainRename) {
            if (c.operationId === 'updateResource') plain.push(c.plainRename.reason);
            continue;
          }
          const legacy = legacyFolderRefusal(c.operationId, c.params);
          if (legacy) return errorResult(legacy, pd);
          const endless = eventEndRefusal(c.operationId, c.params);
          if (endless)
            return errorResult(
              {
                ...endless,
                callIndex: i,
                message: `${endless.message} (call ${i + 1} of ${calls.length}; nothing was queued)`,
              },
              pd,
            );
          const v = await subjectRenameIn(pd, c.operationId, (c.params ?? {}) as OpParams, steering);
          if (v.failed) return v.failed;
          const refusal = v.refusal;
          if (refusal)
            return errorResult(
              {
                ...(refusal as { code: string; message: string }),
                callIndex: i,
                message: `${String(refusal.message)} (call ${i + 1} of ${calls.length}; nothing was queued)`,
              },
              pd,
            );
        }
        // v3 F13 (ADR 0083, C2b): the batch's creates on a pack project, steered or placed in their parents' order.
        const lc = lowLevelCreates(
          pd,
          calls.map((c) => ({
            operationId: c.operationId,
            params: (c.params ?? {}) as OpParams,
            ...(c.plainCreate ? { plainCreate: c.plainCreate } : {}),
          })),
        );
        if (!lc.ok)
          return errorResult({ ...lc.refusal, message: `${lc.refusal.message} (nothing was queued)` }, pd);
        const plainCreates = calls
          .filter((c) => c.plainCreate && CREATE_OPS.has(c.operationId))
          .map((c) => c.plainCreate!.reason);
        const batchTitle =
          plain.length > 0 || plainCreates.length > 0
            ? `${title ?? 'batch'}${plain.length > 0 ? ` (plain rename: ${plain.join('; ')})` : ''}${plainCreates.length > 0 ? ` (plain create: ${plainCreates.join('; ')})` : ''}`.slice(
                0,
                300,
              )
            : title;
        try {
          const r = await deps.engine.submit({
            kind: 'batch_ops',
            project: pd.project.id,
            steps: calls.map((c, i) => ({
              op: c.operationId,
              params: lc.params[i]!,
              ...(c.propertyVersion ? { expectCurrent: propertyExpectation(c.propertyVersion) } : {}),
              ...(c.allowUnsupportedLoss === true ? { allowUnsupportedLoss: true } : {}),
              ...(c.confirm ? { confirm: c.confirm } : {}),
              // CR-2026-11-R3 (R3-49): a plain rename's reason in its write's journal entry too.
              ...(c.plainRename && c.operationId === 'updateResource'
                ? { journalOperation: { tool: 'lk_api_batch', plainRename: c.plainRename.reason } }
                : c.plainCreate && CREATE_OPS.has(c.operationId)
                  ? { journalOperation: { tool: 'lk_api_batch', plainCreate: c.plainCreate.reason } }
                  : {}),
            })),
            onError: onError === 'continue' ? 'continue' : 'stop',
            origin: mcpOrigin(ctx, 'lk_api_batch'),
            priority: 'P2',
            // CR-2026-11-R3 (R3-58): the pages the steering read live, for the guards and a proposal's capture.
            ...(steering.reads && steering.reads.size > 0
              ? { proposal: { prefetched: [...steering.reads.values()] } }
              : {}),
            ...(batchTitle ? { title: batchTitle } : {}),
            ...(lastMajorRevision ? { lastMajorRevision } : {}),
          });
          return render(submitBody(r, calls.length), pd);
        } catch (e) {
          return errorFromThrown(e, pd);
        }
      }),
  });

  const paginate = defineTool({
    name: 'lk_api_paginate_all',
    lowLevel: true,
    title: 'Read every page of a LegendKeeper list',
    access: 'read',
    description:
      'Follows every cursor of a paged list operation (listResources, listTemplates, listEvents, listAssets, listProjects) as a job and returns { jobId, handle } at once. Wait with bridge_job_status (wait_seconds), then read the items with bridge_result_page. Inside the repository prefer search, browse_repository_tree or list_assets. Cost: 1 read per page of 100.',
    inputSchema: z.object({
      operationId: z.string().describe('A paged read, e.g. "listResources".'),
      params: paramsSchema.optional(),
      maxItems: z.number().int().min(1).optional(),
      maxPages: z.number().int().min(1).optional(),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: ({ operationId, params, maxItems, maxPages, project }, ctx) =>
      withProject(deps, project, 'read', async (pd) => {
        const op = getOperation(operationId);
        if (!op || op.kind !== 'read' || !op.paged) {
          const paged = operations.filter((o) => o.paged && o.kind === 'read').map((o) => o.operationId);
          return errorResult(
            op
              ? {
                  code: 'NOT_PAGED',
                  message: `${op.operationId} is not a paged read operation, so it cannot be paginated. (No budget was spent.)`,
                  pagedOperations: paged,
                }
              : unknownOperationBody(operationId, ctx.showLowLevelTools === true, { pagedOperations: paged }),
            pd,
          );
        }
        try {
          const r = await deps.engine.submit({
            kind: 'paginate_all',
            project: pd.project.id,
            op: operationId,
            params: (params ?? {}) as OpParams,
            ...(maxItems !== undefined ? { maxItems } : {}),
            ...(maxPages !== undefined ? { maxPages } : {}),
            origin: mcpOrigin(ctx, 'lk_api_paginate_all'),
            priority: 'P2',
          });
          if (!('jobId' in r)) return render(submitBody(r, 1), pd);
          const job = deps.engine.queries.getJob(pd.project.id, r.jobId);
          const handle = (job?.result as { artifactId?: string } | null)?.artifactId;
          return render(
            {
              ...submitBody(r, 1),
              handle,
              hint: 'Wait with bridge_job_status({ jobId, wait_seconds: 20 }), then bridge_result_page({ handle }).',
            },
            pd,
          );
        } catch (e) {
          return errorFromThrown(e, pd);
        }
      }),
  });

  return [listOperations, describeOperation, read, write, batch, paginate];
}

/** `{ jobId, status, eta }` for a submitted job, or the captured proposal. */
export function submitBody(
  r: Awaited<ReturnType<JobEngine['submit']>>,
  steps: number,
): Record<string, unknown> {
  if ('proposalId' in r) {
    return {
      status: 'proposal_captured',
      proposalId: r.proposalId,
      ...(r.summary !== undefined ? { summary: r.summary } : {}),
      ...canonicalBody(r, 'The work needs the owner’s approval and was not started.'),
    };
  }
  return {
    jobId: r.jobId,
    status: r.status,
    eta: r.eta === null ? null : new Date(r.eta).toISOString(),
    steps,
    ...(r.lastMajorRevision ? { lastMajorRevision: r.lastMajorRevision } : {}),
    hint: 'Do not submit it again. Follow it with bridge_job_status({ jobId, wait_seconds: 20 }).',
  };
}

function guardsFor(op: OperationDef): string[] {
  const g: string[] = [];
  if (op.kind !== 'read') {
    g.push('refused while the bridge is read-only (LK_READ_ONLY), or while the project itself is read-only');
  }
  if (op.versioned) g.push('versioned: If-Match is always sent; a stale version is refused');
  if (op.risk === 'admin') g.push('member/invite administration: disabled unless LK_ALLOW_MEMBER_ADMIN=true');
  if (op.operationId === 'deleteResource') g.push('cascade=true needs confirm: "cascade"');
  if (['replaceDocumentBlocks', 'replaceBlock', 'deleteBlock'].includes(op.operationId)) {
    g.push('refused if it would remove "unsupported" blocks, unless allowUnsupportedLoss: true');
  }
  if (op.risk === 'destructive') g.push('a pre-image is journalled first (bridge_journal_lookup)');
  return g;
}
