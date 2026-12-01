import { z } from 'zod';
import { DEFAULT_PROGRESSION_SETTINGS } from '../../config/tools.js';
import { hiddenDocument } from '../../documents/hidden.js';
import { FactsPlanError } from '../../facts/plan.js';
import { sidebarFrom } from '../../facts/sidebar.js';
import { expectStep, RECORD_STEP, verifyStep } from '../../jobs/internal-steps.js';
import { stateHash } from '../../jobs/sidebar-state.js';
import type { StepSpec } from '../../jobs/types.js';
import {
  checkLedgerAppend,
  eventBlock,
  ledgerEventOf,
  ledgerEventSchema,
  parseLedger,
} from '../../progression/native/ledger.js';
import {
  INFOBOX_VERIFY,
  LEDGER_APPEND_CHECK,
  LEDGER_ITEM,
  LEDGER_VERIFY,
  infoboxGroups,
} from '../../progression/native/checks.js';
import {
  METER_STYLE_STORE,
  meterEdit,
  meterStyle,
  meterView,
  planMeter,
} from '../../progression/native/meters.js';
import type { McpToolContext, McpToolProvider } from '../server.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { pickDocument } from './read-document.js';
import { finish, liveRead, repoContext, resolvePage, type RepoCtx } from './repo.js';
import { errorResult, projectArg, type ToolDeps, withProject } from './shape.js';
import { runWriteJob } from './write-job.js';

const name = z.string().trim().min(1).max(500);
const version = z.string().min(1).max(256);
const pageArgs = { resource: name, project: projectArg };

function planError(error: unknown, pd: RepoCtx['pd']) {
  if (!(error instanceof FactsPlanError)) throw error;
  return errorResult({ code: error.code, message: error.message, ...error.details }, pd);
}

function nativeJob(
  ctx: RepoCtx,
  mctx: McpToolContext,
  tool: string,
  resourceId: string,
  title: string,
  head: Record<string, unknown>,
  steps: readonly StepSpec[],
  labels: readonly string[],
  documentId?: string,
) {
  return runWriteJob(ctx.pd, mctx, tool, {
    title,
    lastMajorRevision: 'skip',
    head,
    steps,
    labels,
    holdLock: { resourceId },
    ...(documentId ? { holdDocument: { documentId } } : {}),
    proposal: { summary: title, operation: { tool, resourceId, ...(documentId ? { documentId } : {}) } },
    preview: () => ({ resourceId, ...(documentId ? { documentId } : {}) }),
  });
}

function meterTool(deps: ToolDeps): McpToolProvider {
  const tool = 'set_meter';
  return defineTool({
    name: tool,
    title: 'Set, remove or add a sidebar meter item',
    access: 'write',
    description:
      'Set, remove or add one sidebar meter item. Read get_resource for its property id and propertyVersion. Position is zero-based. Add uses the matching template item or the last style removed from this page. Dry run shows the change. Costs one write plus reads.',
    inputSchema: z.strictObject({
      ...pageArgs,
      propertyId: name,
      propertyVersion: version,
      edit: meterEdit,
      dryRun: z.boolean().optional(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    handler: (args, mctx) =>
      withProject(deps, args.project, 'write', async (pd) => {
        const rc = repoContext(pd);
        if (!rc.ok) return rc.result;
        const ctx = rc.ctx;
        const page = resolvePage(ctx, args.resource);
        if (!page.ok) return page.result;
        const resourceId = page.node.id;
        const path = { resourceId, propertyId: args.propertyId };
        // Both getResource and listProperties expose the complete raw property and its bridge hash.
        const read = await liveRead(pd, mctx, tool, 'listProperties', { path: { resourceId } });
        if (!read.ok) return read.result;
        const property = sidebarFrom(read.value).find((p) => p.id === args.propertyId);
        if (!property || property.propertyVersion !== args.propertyVersion)
          return errorResult(
            {
              code: 'VERSION_CONFLICT',
              message: 'The sidebar property changed. Read it again before planning.',
              propertyVersion: property?.propertyVersion,
            },
            pd,
          );
        if (property.kind !== 'meter')
          return errorResult({ code: 'INVALID_METER', message: 'The property is not a meter.' }, pd);
        const edit = args.edit;
        try {
          const { items, removedStyle } = await planMeter(property, edit, async (add) => {
            if (mctx.skillsFence) {
              const recorded = pd.services?.meterStyles?.read(
                ctx.projectId,
                resourceId,
                property.id,
                add.itemId,
              );
              return recorded?.name === add.name ? recorded : undefined;
            }
            const templateId = page.node.templateId;
            if (templateId) {
              const t = await liveRead(pd, mctx, tool, 'listProperties', {
                path: { resourceId: templateId },
              });
              if (t.ok) {
                const matches = sidebarFrom(t.value).filter(
                  (p) => p.kind === 'meter' && p.title === property.title,
                );
                const raw = matches.length === 1 ? matches[0]!.raw.items : undefined;
                if (Array.isArray(raw)) {
                  const items = (raw as (Record<string, unknown> | null)[]).filter(
                    (i) => i?.name === add.name,
                  );
                  const style = items.length === 1 && items[0] ? meterStyle(items[0]) : undefined;
                  if (style) return style;
                }
              }
            }
            const captured = pd.services?.meterStyles?.read(
              ctx.projectId,
              resourceId,
              property.id,
              add.itemId,
            );
            return captured?.name === add.name ? captured : undefined;
          });
          const after = { ...property.raw, items };
          const head = {
            resourceId,
            propertyId: property.id,
            propertyVersion: property.propertyVersion,
            before: meterView(property.raw),
            after: meterView(after),
            nextPropertyVersion: stateHash(after),
          };
          if (args.dryRun) return finish(pd, mctx, tool, { ...head, status: 'dry_run' }, () => head);
          if (head.nextPropertyVersion === property.propertyVersion)
            return finish(pd, mctx, tool, { ...head, status: 'unchanged' }, () => head);
          const steps: StepSpec[] = [
            {
              op: 'updateProperty',
              params: { path, body: { items } },
              expectCurrent: { state: 'property', hash: property.propertyVersion, label: property.title },
              journalOperation: { tool, operation: edit.operation, itemId: edit.itemId },
            },
          ];
          const labels = [`${property.title}: ${edit.operation}`];
          if (removedStyle && pd.services?.meterStyles) {
            steps.push({
              op: RECORD_STEP,
              params: {
                body: {
                  action: 'complete',
                  store: METER_STYLE_STORE,
                  record: { ...path, itemId: edit.itemId, style: removedStyle },
                },
              },
            });
            labels.push('record complete');
          }
          steps.push(
            verifyStep([
              {
                kind: 'sidebar',
                resourceId,
                label: property.title,
                properties: [{ id: property.id, title: property.title, rawHash: head.nextPropertyVersion }],
              },
            ]),
          );
          labels.push('verify');
          return (
            await nativeJob(
              ctx,
              mctx,
              tool,
              resourceId,
              `Edit meter on ${page.node.displayName}`,
              head,
              steps,
              labels,
            )
          ).result;
        } catch (error) {
          return planError(error, pd);
        }
      }),
  });
}

function infoboxTools(deps: ToolDeps): McpToolProvider[] {
  const args = { ...pageArgs, document: name.optional(), blockId: name };
  async function read(
    target: z.infer<z.ZodObject<typeof args>>,
    mctx: McpToolContext,
    tool: string,
    ctx: RepoCtx,
  ) {
    const page = resolvePage(ctx, target.resource);
    if (!page.ok) return page;
    const d = pickDocument(ctx, page.node, target.document);
    if (!d.ok) return d;
    if (hiddenDocument(ctx.pd.settings, d.doc.name))
      return {
        ok: false as const,
        result: errorResult(
          {
            code: 'HIDDEN_DOCUMENT',
            message: 'This document is hidden. Use read_document with reveal: true.',
          },
          ctx.pd,
        ),
      };
    const path = { resourceId: page.node.id, documentId: d.doc.id, blockId: target.blockId };
    const metadata = await liveRead(ctx.pd, mctx, tool, 'getDocument', {
      path: { resourceId: path.resourceId, documentId: path.documentId },
    });
    if (!metadata.ok) return metadata;
    if (hiddenDocument(ctx.pd.settings, (metadata.value as { name?: string })?.name))
      return {
        ok: false as const,
        result: errorResult(
          {
            code: 'HIDDEN_DOCUMENT',
            message: 'This document is hidden. Use read_document with reveal: true.',
          },
          ctx.pd,
        ),
      };
    const r = await liveRead(ctx.pd, mctx, tool, 'getBlock', { path });
    if (!r.ok) return r;
    const b = r.value as Parameters<typeof infoboxGroups>[0] & { version?: string };
    if (b?.kind !== 'infobox' || !b.version)
      return {
        ok: false as const,
        result: errorResult(
          { code: 'INFOBOX_NOT_FOUND', message: 'The block is not a versioned infobox.' },
          ctx.pd,
        ),
      };
    return { ok: true as const, path, version: b.version, groups: infoboxGroups(b) };
  }
  return [
    defineTool({
      name: 'read_infobox',
      title: 'Read named infobox rows',
      access: 'read',
      description:
        'Read all named key-value rows in one infobox block. Pass its document, block id and the page. Costs two reads.',
      inputSchema: z.strictObject(args),
      annotations: READ_ANNOTATIONS,
      handler: (args, mctx) =>
        withProject(deps, args.project, 'read', async (pd) => {
          const rc = repoContext(pd);
          if (!rc.ok) return rc.result;
          const result = await read(args, mctx, 'read_infobox', rc.ctx);
          if (!result.ok) return result.result;
          const { path, version, groups } = result;
          return finish(pd, mctx, 'read_infobox', { ...path, version, groups }, () => path);
        }),
    }),
    defineTool({
      name: 'set_infobox_row',
      title: 'Set a named infobox row',
      access: 'write',
      description:
        'Set the text of one existing row inside a named key-value property of an infobox. Pass the document version from read_infobox. Dry run shows the change. Costs one write plus reads.',
      inputSchema: z.strictObject({
        ...args,
        property: name,
        row: name,
        text: z.string().max(100000),
        baseVersion: version,
        dryRun: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      handler: (args, mctx) =>
        withProject(deps, args.project, 'write', async (pd) => {
          const rc = repoContext(pd);
          if (!rc.ok) return rc.result;
          const tool = 'set_infobox_row';
          const r = await read(args, mctx, tool, rc.ctx);
          if (!r.ok) return r.result;
          if (r.version !== args.baseVersion)
            return errorResult(
              {
                code: 'VERSION_CONFLICT',
                message: 'The document changed. Read the infobox again.',
                version: r.version,
              },
              pd,
            );
          const key = (text: unknown) =>
            typeof text === 'string' ? text.trim().toLocaleLowerCase('en-GB') : '';
          const groups = r.groups.filter((g) => key(g.title) === key(args.property));
          const rows =
            groups.length === 1 ? groups[0]!.rows.filter((row) => key(row.key) === key(args.row)) : [];
          const propertyId = groups[0]?.id;
          const row = rows[0];
          if (groups.length !== 1 || rows.length !== 1 || typeof propertyId !== 'string' || !row?.id)
            return errorResult(
              {
                code: 'INFOBOX_ROW_UNRESOLVED',
                message: `Expected one row “${args.row}” in one infobox property “${args.property}”.`,
              },
              pd,
            );
          const rowId = row.id;
          const content = args.text ? [{ text: args.text }] : [];
          const head = {
            ...r.path,
            propertyId,
            rowId,
            before: row.content,
            after: content,
            baseVersion: r.version,
          };
          if (args.dryRun) return finish(pd, mctx, tool, { ...head, status: 'dry_run' }, () => r.path);
          return (
            await nativeJob(
              rc.ctx,
              mctx,
              tool,
              r.path.resourceId,
              `Set infobox row ${row.key}`,
              head,
              [
                {
                  op: 'updateBlockPropertyRow',
                  params: {
                    path: { ...r.path, propertyId, rowId },
                    body: { content: content.length ? content : null },
                    ifMatch: r.version,
                  },
                },
                verifyStep([
                  {
                    kind: 'registered',
                    checker: INFOBOX_VERIFY,
                    label: row.key,
                    resourceId: r.path.resourceId,
                    input: { path: r.path, propertyId, rowId, content },
                  },
                ]),
              ],
              [row.key, 'verify'],
              r.path.documentId,
            )
          ).result;
        }),
    }),
  ];
}

function ledgerTools(deps: ToolDeps): McpToolProvider[] {
  async function read(args: { resource: string }, ctx: RepoCtx, mctx: McpToolContext, tool: string) {
    const page = resolvePage(ctx, args.resource);
    if (!page.ok) return page;
    const config = ctx.pd.settings.progression ?? DEFAULT_PROGRESSION_SETTINGS;
    const path = { resourceId: page.node.id };
    const docs = await liveRead(ctx.pd, mctx, tool, 'listDocuments', { path });
    if (!docs.ok) return docs;
    const matches = (
      (docs.value as { data?: { id: string; name: string; deletedAt?: unknown }[] }).data ?? []
    ).filter((d) => !d.deletedAt && d.name === config.ledgerDocument);
    if (matches.length !== 1)
      return {
        ok: false as const,
        result: errorResult(
          {
            code: 'LEDGER_UNRESOLVED',
            message: `Expected one document named “${config.ledgerDocument}”, found ${matches.length}.`,
          },
          ctx.pd,
        ),
      };
    if (hiddenDocument(ctx.pd.settings, config.ledgerDocument))
      return {
        ok: false as const,
        result: errorResult(
          { code: 'HIDDEN_DOCUMENT', message: 'The ledger is hidden. Use read_document with reveal: true.' },
          ctx.pd,
        ),
      };
    const docPath = { ...path, documentId: matches[0]!.id };
    const body = await liveRead(ctx.pd, mctx, tool, 'getDocumentBlocks', { path: docPath });
    if (!body.ok) return body;
    const { version, blocks } = body.value as { version?: string; blocks?: unknown[] };
    if (!version || !Array.isArray(blocks))
      return {
        ok: false as const,
        result: errorResult(
          { code: 'LEDGER_UNREADABLE', message: 'LegendKeeper returned no versioned ledger blocks.' },
          ctx.pd,
        ),
      };
    const format = config.ledgerFormat;
    return {
      ok: true as const,
      path: docPath,
      name: config.ledgerDocument,
      format,
      version,
      ...parseLedger(format, blocks),
    };
  }
  return [
    defineTool({
      name: 'read_system_ledger',
      title: 'Read the System Ledger',
      access: 'read',
      description:
        'Read progression events, report malformed entries and warn about mismatched display summaries. Costs two reads.',
      inputSchema: z.strictObject(pageArgs),
      annotations: READ_ANNOTATIONS,
      handler: (args, mctx) =>
        withProject(deps, args.project, 'read', async (pd) => {
          const rc = repoContext(pd);
          if (!rc.ok) return rc.result;
          const r = await read(args, rc.ctx, mctx, 'read_system_ledger');
          if (!r.ok) return r.result;
          const { path, format, version, events, issues, warnings } = r;
          return finish(
            pd,
            mctx,
            'read_system_ledger',
            { ...path, format, version, events, issues, warnings, valid: issues.length === 0 },
            () => ({ ...path, version, issues, warnings }),
          );
        }),
    }),
    defineTool({
      name: 'append_system_ledger',
      title: 'Append a System Ledger event',
      access: 'write',
      description:
        'Append one planned S1 event. An exact event replay returns the existing event. Corrections append a new event with supersedes. Dry run validates without writing. Costs one conditional write plus reads.',
      inputSchema: z.strictObject({ ...pageArgs, event: ledgerEventSchema, dryRun: z.boolean().optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      handler: (args, mctx) =>
        withProject(deps, args.project, 'write', async (pd) => {
          const tool = 'append_system_ledger';
          const rc = repoContext(pd);
          if (!rc.ok) return rc.result;
          const r = await read(args, rc.ctx, mctx, tool);
          if (!r.ok) return r.result;
          if (r.issues.length)
            return errorResult(
              {
                code: 'MALFORMED_LEDGER',
                message: 'The ledger contains malformed or edited entries.',
                issues: r.issues,
              },
              pd,
            );
          const event = ledgerEventOf(args.event);
          let decision;
          try {
            decision = checkLedgerAppend(r.events, event);
          } catch (error) {
            return errorResult({ code: 'VERSION_CONFLICT', message: (error as Error).message }, pd);
          }
          const head = { ...r.path, format: r.format, event };
          if (decision === 'duplicate')
            return finish(
              pd,
              mctx,
              tool,
              { ...head, status: 'duplicate', event: r.events.find((e) => e.eventId === event.eventId) },
              () => head,
            );
          if (args.dryRun)
            return finish(pd, mctx, tool, { ...head, status: 'dry_run', version: r.version }, () => head);
          const label = 'ledger';
          const outcome = await nativeJob(
            rc.ctx,
            mctx,
            tool,
            r.path.resourceId,
            `Append ledger event ${event.eventId}`,
            head,
            [
              expectStep([
                {
                  kind: 'registered',
                  label,
                  resourceId: r.path.resourceId,
                  checker: LEDGER_APPEND_CHECK,
                  input: { path: r.path, name: r.name, format: r.format, event },
                },
              ]),
              {
                op: 'insertBlock',
                params: { path: r.path, body: { block: eventBlock(r.format, event) }, ifMatch: r.version },
                ifMatchFrom: { step: 1, key: label },
                items: [LEDGER_ITEM],
                journalOperation: { tool, eventId: event.eventId },
              },
              verifyStep([
                {
                  kind: 'checked',
                  label,
                  ...r.path,
                  checker: LEDGER_VERIFY,
                  input: { format: r.format, event },
                },
              ]),
            ],
            ['check', 'append event', 'verify'],
            r.path.documentId,
          );
          if (outcome.jobId && outcome.body.status === 'written') {
            const check = pd.engine.stepResults(pd.project.id, outcome.jobId)?.[0];
            const duplicate = (
              check?.value as { observed?: { ledger?: { duplicate?: unknown } } } | undefined
            )?.observed?.ledger?.duplicate;
            if (duplicate)
              return finish(
                pd,
                mctx,
                tool,
                { ...head, status: 'duplicate', event: duplicate, jobId: outcome.jobId },
                () => head,
              );
          }
          return outcome.result;
        }),
    }),
  ];
}

export function progressionNativeTools(deps: ToolDeps): McpToolProvider[] {
  return [meterTool(deps), ...infoboxTools(deps), ...ledgerTools(deps)];
}
