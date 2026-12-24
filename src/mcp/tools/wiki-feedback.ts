/**
 * W4d.4 (ADR 0131): `wiki_feedback`, the feedback log's tool (src/wiki/feedback.ts). An agent reports what the bridge's
 * tools did wrong or made hard, adds notes, sets reproduced or retested with its evidence, and lists or reads entries.
 * Never canon: a disagreement in canon is wiki_ask, a gap in what is known an unresolved point. The owner reads the log on
 * the dashboard's Feedback page, sets the other statuses there and exports entries for a build brief.
 *
 * The log is the live wiki's, in shadow too: it is not canon.
 */
import * as z from 'zod';
import { credentialValues } from '../../config/check.js';
import {
  CANON_EFFECTS,
  CONFIDENCES,
  Feedback,
  FEEDBACK_KINDS,
  FEEDBACK_LIMITS,
  FEEDBACK_SEVERITIES,
  FEEDBACK_STATUSES,
  OWNER_STATUSES,
  OWNER_WORDS_MAX,
  type FeedbackStamp,
} from '../../wiki/feedback.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import type { McpToolContext, McpToolProvider } from '../server.js';
import { defineTool } from './define.js';
import { projectArg, type ToolDeps } from './shape.js';
import { wikiCall } from './wiki.js';
import { authorOf } from './wiki-write.js';

const entryArg = z.string().min(1).max(12).describe('An entry, FB-001 …');
const itemArg = z
  .string()
  .min(3)
  .max(40)
  .describe('A revision, entity, document, block, fact, finding, question or point, by uid.');

export const WIKI_FEEDBACK_DESCRIPTION =
  'The feedback log: what the bridge’s tools did wrong or made hard (wiki_guide topic feedback). It is for the tools, never canon: a disagreement in canon is wiki_ask, a gap in what is known an unresolved point. report: one issue, the smallest reproduction (tool, fewest arguments, no secrets), what happened, what you expected, effect on canon, confidence; the open entries most like it come back first and nothing is filed: note the same issue, or report again with differentFrom. note: another occurrence, a smaller case or a retest. status: reproduced or retested with the note as evidence; fixed (fixedIn), not a defect, won’t fix or duplicate (of) only when the owner asks in this conversation, with ownerWords (their own words). edit (title, kind, severity, items) likewise only with ownerWords. list, read. Cost: none (the wiki only).';

/** The server's stamp: who (the connection), the tools version and the build. */
export function stampOf(ctx: McpToolContext | undefined): FeedbackStamp {
  const v = ctx?.toolsVersion?.version;
  return { author: authorOf(ctx), toolsHash: v?.id ?? null, build: v?.build ?? null };
}

export function wikiFeedbackTool(
  deps: ToolDeps,
  wiki: () => WikiService | null,
  o: { secrets?: () => readonly string[] } = {},
): McpToolProvider {
  const secrets = o.secrets ?? (() => credentialValues(process.env));
  return defineTool({
    name: 'wiki_feedback',
    title: 'Report what a tool did wrong or made hard; read the feedback log',
    access: 'write',
    description: WIKI_FEEDBACK_DESCRIPTION,
    inputSchema: z.object({
      action: z.enum(['report', 'note', 'status', 'edit', 'list', 'read']),
      entry: entryArg.optional().describe('note, status, edit, read: the entry (FB-001 …).'),
      title: z.string().min(1).max(FEEDBACK_LIMITS.title).optional().describe('report: the issue in a line.'),
      kind: z.enum(FEEDBACK_KINDS).optional().describe('report: its kind; list: only this kind.'),
      severity: z.enum(FEEDBACK_SEVERITIES).optional().describe('report: how much it matters.'),
      did: z
        .object({
          tool: z.string().min(1).max(FEEDBACK_LIMITS.tool).describe('The tool called (or the page used).'),
          args: z
            .unknown()
            .optional()
            .describe('The fewest arguments that show it (never a key or token; at most 8 KB).'),
          steps: z.string().min(1).max(FEEDBACK_LIMITS.text).optional().describe('Or the steps, in words.'),
        })
        .strict()
        .optional()
        .describe('report: what was done.'),
      happened: z.string().min(1).max(FEEDBACK_LIMITS.text).optional().describe('report: what happened.'),
      expected: z.string().min(1).max(FEEDBACK_LIMITS.text).optional().describe('report: what you expected.'),
      canon: z
        .object({
          effect: z.enum(CANON_EFFECTS),
          revisions: z.array(z.string().min(3).max(40)).max(FEEDBACK_LIMITS.items).optional(),
        })
        .strict()
        .optional()
        .describe(
          'report: its effect on canon: none, prevented (a write that should have gone through did not) or changed (with the revisions).',
        ),
      workaround: z
        .string()
        .min(1)
        .max(FEEDBACK_LIMITS.text)
        .optional()
        .describe('report: what you did instead.'),
      confidence: z
        .enum(CONFIDENCES)
        .optional()
        .describe('report: how sure you are it is the bridge’s fault.'),
      workstream: z.string().min(1).optional().describe('report: the workstream (w_…) this was filed in.'),
      items: z
        .array(itemArg)
        .max(FEEDBACK_LIMITS.items)
        .optional()
        .describe(
          'report, note: what it is about (checked; the owner opens each in the reader); edit: the whole list.',
        ),
      differentFrom: z
        .array(entryArg)
        .max(10)
        .optional()
        .describe('report: the similar entries you judged a different issue.'),
      text: z
        .string()
        .min(1)
        .max(FEEDBACK_LIMITS.text)
        .optional()
        .describe('note, status: the note (the evidence).'),
      status: z
        .enum(FEEDBACK_STATUSES)
        .optional()
        .describe(
          'status: reproduced or retested; the owner’s (with ownerWords) fixed, not a defect, won’t fix, duplicate. list: only this status.',
        ),
      ownerWords: z
        .string()
        .min(1)
        .max(OWNER_WORDS_MAX)
        .optional()
        .describe('status (the owner’s), edit: the owner’s own words in this conversation asking for it.'),
      of: entryArg.optional().describe('status duplicate: the entry it duplicates.'),
      fixedIn: z
        .string()
        .min(1)
        .max(80)
        .optional()
        .describe('status fixed: the version or revision it was fixed in.'),
      open: z.boolean().optional().describe('list: only the open entries (observed, reproduced, fixed).'),
      tool: z
        .string()
        .min(1)
        .max(FEEDBACK_LIMITS.tool)
        .optional()
        .describe('list: only entries about this tool.'),
      item: itemArg.optional().describe('list: only entries about this item.'),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      project: projectArg,
    }),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      takes: {
        report: [
          'title',
          'kind',
          'severity',
          'did',
          'happened',
          'expected',
          'canon',
          'workaround',
          'confidence',
          'workstream',
          'items',
          'differentFrom',
        ],
        note: ['entry', 'text', 'items'],
        status: ['entry', 'text', 'status', 'ownerWords', 'fixedIn', 'of', 'items'],
        edit: ['entry', 'title', 'kind', 'severity', 'items', 'ownerWords'],
        read: ['entry'],
        list: ['open', 'status', 'kind', 'tool', 'item', 'offset', 'limit'],
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (a, ctx) => {
      const reads = a.action === 'list' || a.action === 'read';
      return wikiCall(
        deps,
        wiki,
        a.project,
        (c) => {
          const log = new Feedback(c.svc, c.slug, { secrets });
          const need = (v: unknown, what: string) => {
            if (v === undefined) throw new WikiError('INVALID', `${a.action} needs ${what}.`);
          };
          switch (a.action) {
            case 'report': {
              need(a.title, 'title');
              need(a.kind, 'kind');
              need(a.severity, 'severity');
              need(a.did, 'did (the tool and the fewest arguments that show it)');
              need(a.happened, 'happened');
              need(a.expected, 'expected');
              need(a.canon, 'canon (its effect: none, prevented or changed)');
              need(a.confidence, 'confidence');
              return log.report(
                {
                  title: a.title!,
                  kind: a.kind!,
                  severity: a.severity!,
                  report: {
                    did: {
                      tool: a.did!.tool,
                      ...(a.did!.args !== undefined ? { args: a.did!.args } : {}),
                      ...(a.did!.steps ? { steps: a.did!.steps } : {}),
                    },
                    happened: a.happened!,
                    expected: a.expected!,
                    canon: {
                      effect: a.canon!.effect,
                      ...(a.canon!.revisions ? { revisions: a.canon!.revisions } : {}),
                    },
                    ...(a.workaround ? { workaround: a.workaround } : {}),
                    confidence: a.confidence!,
                  },
                  ...(a.workstream ? { workstream: a.workstream } : {}),
                  ...(a.items ? { items: a.items } : {}),
                  ...(a.differentFrom ? { differentFrom: a.differentFrom } : {}),
                },
                stampOf(ctx),
              );
            }
            case 'note':
            case 'status': {
              // W4f: the owner's statuses, only with the owner's words.
              if (a.action === 'status' && a.status && OWNER_STATUSES.includes(a.status)) {
                need(a.entry, 'the entry (FB-…)');
                return log.ownerStatus(
                  a.entry!,
                  {
                    status: a.status,
                    ...(a.ownerWords ? { ownerWords: a.ownerWords } : {}),
                    ...(a.text ? { text: a.text } : {}),
                    ...(a.fixedIn ? { fixedIn: a.fixedIn } : {}),
                    ...(a.of ? { of: a.of } : {}),
                  },
                  stampOf(ctx),
                );
              }
              need(a.entry, 'the entry (FB-…)');
              need(a.text, a.action === 'status' ? 'text: the evidence for the status' : 'text');
              if (a.action === 'status') need(a.status, 'status (reproduced or retested)');
              return log.note(
                a.entry!,
                {
                  text: a.text!,
                  ...(a.action === 'status' ? { status: a.status! } : {}),
                  ...(a.items ? { items: a.items } : {}),
                },
                stampOf(ctx),
                'agent',
              );
            }
            case 'edit':
              need(a.entry, 'the entry (FB-…)');
              return log.edit(
                a.entry!,
                {
                  ...(a.title !== undefined ? { title: a.title } : {}),
                  ...(a.kind ? { kind: a.kind } : {}),
                  ...(a.severity ? { severity: a.severity } : {}),
                  ...(a.items ? { items: a.items } : {}),
                  ...(a.ownerWords ? { ownerWords: a.ownerWords } : {}),
                },
                stampOf(ctx),
              );
            case 'read':
              need(a.entry, 'the entry (FB-…)');
              return log.read(a.entry!);
            case 'list':
              return log.list({
                ...(a.open ? { status: 'open' as const } : a.status ? { status: a.status } : {}),
                ...(a.kind ? { kind: a.kind } : {}),
                ...(a.tool ? { tool: a.tool } : {}),
                ...(a.item ? { item: a.item } : {}),
                ...(a.offset !== undefined ? { offset: a.offset } : {}),
                ...(a.limit !== undefined ? { limit: a.limit } : {}),
              });
          }
        },
        { access: reads ? 'read' : 'write' },
      );
    },
  });
}
