/**
 * I1.2 (ADR 0097, part 8): the current-canon clean-up's tools. Current canon states the setting as it stands; design
 * history belongs in the Legacy Canon Archive.
 *
 * - `cleanup_queue` (read): the current-canon pages with the most design history first (score, findings, sections);
 * - `cleanup_context` (read): a page's findings (sections, sentences, clauses, legacy-date provenance), each with the
 *   items it would lose (names, dates, figures, quoted terms), whether the archive holds a copy, and whether it is a
 *   small edit;
 * - `cleanup_apply` (write): a small edit, made directly: sentences or clauses only, no heading, at most
 *   CLEANUP_SMALL_EDIT_MAX_WORDS words, every item accounted for (superseded, present) and nothing moved. One job,
 *   journalled under the workstream "Current-canon clean-up", on the Review page with Revert. Capped per run;
 * - `cleanup_propose` (write): anything larger, recorded for the owner (flagged: section, moved, no archive copy, over
 *   the limit); nothing is written until the owner accepts it on the Clean-up page. Capped per run.
 */
import * as z from 'zod';
import { InconsistencyError } from '../../inconsistencies/store.js';
import type { Cleanup } from '../../cleanup/service.js';
import { runCleanupWrite } from '../../cleanup/write.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { errorResult, projectArg, render, withProject, type ToolDeps, type ProjectDeps } from './shape.js';

const HINT: Readonly<Record<string, string>> = {
  NOT_A_SMALL_EDIT: 'Propose it with cleanup_propose (the owner decides).',
  MOVED_NEEDS_PROPOSAL: 'Propose it with cleanup_propose, naming where each moved item goes.',
  UNACCOUNTED:
    'Account for every listed item (superseded with a note, present where it still stands, or moved).',
  NEEDS_EDIT:
    'The bridge could not make this edit by itself (see the message). Propose it with cleanup_propose: the owner can edit and apply it on the Clean-up page.',
  EDIT_CAP_REACHED: 'Stop editing in this run; propose or tell the person how far you got.',
  PROPOSAL_CAP_REACHED: 'Stop proposing in this run; tell the person how far you got.',
  REJECTED_BY_OWNER: 'The owner rejected removing this text: leave it.',
  FINDING_NOT_FOUND: 'Read cleanup_context again (the page changed, or it was rescanned).',
  PASSAGE_CHANGED: 'Read cleanup_context again: the page changed since the scan.',
  NOT_CURRENT_CANON: 'Only Authoritative pages of current canon are cleaned up.',
  SUMMARY_TOO_LONG:
    'Say what the removal does in one sentence of at most 200 characters, then propose again.',
  QUESTION_TOO_LONG:
    'Ask one sentence of at most 200 characters; put what the owner needs to know in context.',
  CONTEXT_TOO_LONG:
    'Cut the context to at most 300 characters (what goes is shown to the owner block by block).',
  REASON_TOO_LONG:
    'Give a one-sentence summary and a context of at most 300 characters instead of a long reason.',
  IN_WORLD_CONTEXT:
    'This page is in Yue Bailu’s set: “rewrite” there is the Spark’s in-world rewriting of history. Leave it.',
};

const accountingArg = z
  .array(
    z.object({
      item: z.string().min(1).max(300).describe('A name, date, figure or quoted term the removal loses.'),
      as: z.enum(['superseded', 'present', 'moved']),
      where: z
        .string()
        .max(64)
        .optional()
        .describe('present: the page it still stands on (default this page); moved: the page it moves to.'),
      note: z.string().max(1000).optional().describe('superseded: what supersedes it.'),
    }),
  )
  .max(200);
const removalArgs = {
  project: projectArg,
  page: z.string().min(1).max(64).describe('The page id (from cleanup_queue).'),
  findings: z
    .array(z.string().min(1).max(40))
    .max(50)
    .optional()
    .describe('Findings by key (cleanup_context).'),
  cuts: z
    .array(z.object({ blockId: z.string().min(1).max(64), text: z.string().min(1).max(4000) }))
    .max(50)
    .optional()
    .describe('Sentences or clauses named directly: the block and the text as it reads.'),
  accounting: accountingArg,
  reason: z
    .string()
    .max(2000)
    .optional()
    .describe(
      'Legacy: prefer summary and context. At most 300 characters on cleanup_propose (stored as the context).',
    ),
  run: z.string().min(1).max(64).optional(),
};
/** I1.4 (ADR 0103, part 11): a proposal's own account, structured and short; the bridge refuses over-long text. */
const proposeArgs = {
  ...removalArgs,
  summary: z
    .string()
    .max(2000)
    .optional()
    .describe(
      'What the removal does, in one sentence of at most 200 characters (“Removes the design notes on the Saray Oratrice.”). Never quote what goes: the owner sees it block by block.',
    ),
  question: z
    .string()
    .max(2000)
    .optional()
    .describe(
      'A question for the owner, only if they must decide something besides accept or reject: one sentence, at most 200 characters.',
    ),
  context: z
    .string()
    .max(2000)
    .optional()
    .describe('What the owner needs to know to decide, at most 300 characters.'),
};
const applyArgs = {
  ...removalArgs,
  dryRun: z
    .boolean()
    .default(false)
    .describe(
      'Plan only: each block the edit touches, whole, before and after (as Markdown), so you can check what is left reads properly. Nothing is written.',
    ),
};

export function cleanupTools(deps: ToolDeps) {
  const call = (
    project: string | undefined,
    access: 'read' | 'write',
    fn: (c: Cleanup, projectId: string, pd: ProjectDeps) => unknown,
  ) =>
    withProject(deps, project, access, async (pd) => {
      try {
        const c = pd.services?.cleanup;
        if (!c)
          throw new InconsistencyError(
            503,
            'CLEANUP_UNAVAILABLE',
            'The current-canon clean-up is not running.',
          );
        return render(await fn(c, pd.project.id, pd), pd);
      } catch (e) {
        const code = (e as { code?: unknown }).code;
        if (e instanceof InconsistencyError || (e instanceof Error && e.name === 'ConsistencyError'))
          return errorResult(
            {
              code: typeof code === 'string' ? code : 'ERROR',
              message: e.message,
              ...((e as { details?: object }).details ?? {}),
              ...(typeof code === 'string' && HINT[code] ? { hint: HINT[code] } : {}),
            },
            pd,
          );
        throw e;
      }
    });
  const packs = () => deps.services?.packs;
  const listed = () =>
    (packs()?.toolListed('arkona') ?? false) && packs()?.approvedRules('arkona')?.consistency !== undefined;
  const who = (ctx: { principal?: { principalId: string; label: string } }) => {
    const p = ctx.principal;
    if (!p) throw new InconsistencyError(401, 'NO_PRINCIPAL', 'This connection has no identity to record.');
    return { principalId: p.principalId, label: p.label };
  };
  const removal = (
    a: z.infer<z.ZodObject<typeof removalArgs>> & {
      dryRun?: boolean;
      summary?: string | undefined;
      question?: string | undefined;
      context?: string | undefined;
    },
  ) => ({
    pageId: a.page,
    ...(a.findings ? { findings: a.findings } : {}),
    ...(a.cuts ? { cuts: a.cuts } : {}),
    accounting: a.accounting,
    ...(a.reason ? { reason: a.reason } : {}),
    ...(a.summary ? { summary: a.summary } : {}),
    ...(a.question ? { question: a.question } : {}),
    ...(a.context ? { context: a.context } : {}),
    ...(a.run ? { run: a.run } : {}),
    ...(a.dryRun ? { dryRun: true } : {}),
  });

  return [
    defineTool({
      name: 'cleanup_queue',
      title: 'Current-canon clean-up: the pages',
      access: 'read',
      listed,
      annotations: READ_ANNOTATIONS,
      description:
        'The current-canon pages (Authoritative; never the Legacy Canon Archive, the Design References or the governance pages) that still hold design history, the most first: each with its score (the words found), findings and sections. Read get_bridge_guide section "Current canon only" first. LegendKeeper request cost is zero.',
      inputSchema: z.object({
        project: projectArg,
        limit: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).default(0),
      }),
      handler: (a) => call(a.project, 'read', (c, p) => c.queue(p, { limit: a.limit, offset: a.offset })),
    }),
    defineTool({
      name: 'cleanup_context',
      title: 'Current-canon clean-up: a page',
      access: 'read',
      listed,
      annotations: READ_ANNOTATIONS,
      description:
        'One page’s design history: each finding (a section by its heading, a sentence or clause by its phrase, a legacy date’s provenance) with its key, block, text and words, the items removing it would lose (names, dates, figures, quoted terms: account for each), whether the Legacy Canon Archive holds a copy, and whether it is a small edit. LegendKeeper request cost is zero.',
      inputSchema: z.object({ project: projectArg, page: z.string().min(1).max(64) }),
      handler: (a) => call(a.project, 'read', (c, p) => c.context(p, a.page)),
    }),
    defineTool({
      name: 'cleanup_apply',
      title: 'Current-canon clean-up: a small edit',
      access: 'write',
      listed,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description:
        'Removes design history from one page directly, when it is a small edit: sentences or clauses only (by finding key, or named as cuts), no heading, at most CLEANUP_SMALL_EDIT_MAX_WORDS words in all, and every name, date, figure and quoted term it loses accounted for as superseded (with a note) or present (verified where it still stands); nothing moved. A sentence split by bold, italics, a link, a mention or a line break is cut all the same (the marks of what is left kept, the seam tidied). dryRun first shows each block whole before and after. One job (the document read live, If-Match on each block, read back), journalled under the workstream "Current-canon clean-up", on the Review page with Revert. Anything larger (a section, over the limit, moved items) is refused: use cleanup_propose. At most CLEANUP_EDITS_PER_RUN_MAX per run. Costs a few LegendKeeper requests.',
      inputSchema: z.object(applyArgs),
      handler: (a, ctx) =>
        call(a.project, 'write', (c, p, pd) =>
          c.apply(p, who(ctx), removal(a), (w) => runCleanupWrite(pd, ctx, w, { dryRun: a.dryRun })),
        ),
    }),
    defineTool({
      name: 'cleanup_propose',
      title: 'Current-canon clean-up: propose a removal',
      access: 'write',
      listed,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        'Proposes removing design history the owner must decide: a section (by its finding), anything over the small-edit limit, or text whose items move to another page (accounting "moved", with where). Every item accounted for; flagged for the owner (section, moved, no archive copy, over the limit). Nothing is written until the owner accepts it on the Clean-up page; a rejected text is never proposed again. Give a one-sentence summary (at most 200 characters) and, if needed, a context (at most 300) and a one-sentence question (at most 200): the owner sees what goes as its blocks (headings, paragraphs, lists, each cut as a before-and-after), so never quote it; over-long text is refused with how to shorten it. On a page in Yue Bailu’s set, “rewrite” alone is in-world (IN_WORLD_CONTEXT). At most CLEANUP_PROPOSALS_PER_RUN_MAX per run. LegendKeeper request cost is zero.',
      inputSchema: z.object(proposeArgs),
      handler: (a, ctx) =>
        call(a.project, 'write', async (c, p) => {
          const r = await c.propose(p, who(ctx), removal(a));
          return {
            proposed: {
              id: r.id,
              page: { id: r.pageId, name: r.pageName },
              flags: r.flags,
              headings: r.headings,
              ...(r.summary ? { summary: r.summary } : {}),
              ...(r.removedBlocks ? { blocks: r.removedBlocks.length } : {}),
            },
            note: 'Recorded for the owner on the Clean-up page; nothing was written.',
          };
        }),
    }),
  ];
}
