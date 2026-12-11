/**
 * C1.1 (ADR 0099): the write every text planner shares, and the dashboard's "Edit and apply".
 *
 * - `runBodyEdit`: a document's body, as read live, and the body after the edit, written as the bridge writes a page:
 *   block by block (`planBlockwise`: unchanged blocks keep their ids and every field), the document compared whole
 *   inside the lock with If-Match chained, read back against the plan and journalled; the gate decides as for any write
 *   (directly at the caller's scope, the owner's confirmation a job at once, on the Review page with Revert).
 * - `NeedsEditError`: where an automatic plan stops, never a dead end: the reason, and the affected blocks as editable
 *   Markdown (`EditDraft`) with the suggested change applied as far as it could be. The dashboard opens Edit and apply
 *   with it.
 * - `applyOwnerEdit`: the owner's edited blocks written through `runBodyEdit` (each block compared with the Markdown the
 *   owner started from; a block changed since is refused with a fresh draft; a kept inline node is never dropped).
 */
import type { McpToolContext } from '../mcp/server.js';
import type { ProjectDeps } from '../mcp/tools/shape.js';
import { liveRead } from '../mcp/tools/repo.js';
import { runWriteJob } from '../mcp/tools/write-job.js';
import { planBlockwise } from '../pages/blockwise.js';
import { blockwiseJob, validateBlockOp } from '../pages/blockwise-job.js';
import { unwritableIds } from '../appraisal/fixes.js';
import { textChange, type TextChange } from '../jobs/text-change.js';
import { withWorkstream } from '../workstreams/context.js';
import { InconsistencyError } from '../inconsistencies/store.js';
import { runsFromEditable } from '../markdown/index.js';
import { pageConverterContext } from '../pages/index.js';
import { placedText } from './runs.js';
import { applyContents, findBlockIn, partMarkdown, textPartsOf, type SpanPlanStopped } from './span-edit.js';
import { prepareEdit } from './normalise.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The affected blocks of an edit the bridge could not make by itself, ready for the owner's Edit and apply. */
export interface EditDraft {
  readonly pageId: string;
  readonly pageName: string;
  readonly documentId: string;
  /** Why the automatic plan stopped (plain words for the owner). */
  readonly reason: string;
  readonly blocks: readonly {
    readonly blockId: string;
    /** The block's text as it stands, as Markdown (mentions as `[[label]]`, kept nodes as `⟦keep N⟧`). */
    readonly markdown: string;
    /** The same, with the suggested change applied as far as it could be. */
    readonly suggested: string;
    /**
     * Set when LegendKeeper's API cannot write the block back at all (an inline icon in it): why. Shown, never
     * editable here: only the LegendKeeper app changes it.
     */
    readonly unwritable?: string;
  }[];
}

/** Why a block holding an inline icon is shown but never offered for editing. */
export const UNWRITABLE_WHY =
  'it holds an inline icon (or another piece LegendKeeper’s API cannot write back), so only the LegendKeeper app can change it';

/** The draft with each block LegendKeeper's API cannot write back marked (and said in the reason if all are). */
export function markUnwritable(d: EditDraft, body: readonly unknown[]): EditDraft {
  const ids = unwritableIds(body);
  if (!d.blocks.some((b) => ids.has(b.blockId))) return d;
  const blocks = d.blocks.map((b) => (ids.has(b.blockId) ? { ...b, unwritable: UNWRITABLE_WHY } : b));
  const all = blocks.every((b) => b.unwritable);
  return {
    ...d,
    blocks,
    reason: all ? `${d.reason ? `${d.reason}; ` : ''}the block ${UNWRITABLE_WHY}` : d.reason,
  };
}

/** An automatic plan stopped: the draft for Edit and apply rides in `details.draft` (`body`: to mark icon blocks). */
export class NeedsEditError extends InconsistencyError {
  readonly draft: EditDraft;
  constructor(draft: EditDraft, message?: string, body?: readonly unknown[]) {
    const d = body ? markUnwritable(draft, body) : draft;
    super(409, 'NEEDS_EDIT', message ?? `Not changed automatically: ${d.reason}. Use Edit and apply.`, {
      draft: d,
    });
    this.draft = d;
  }
}

/** The draft of a span plan that stopped. */
export function draftOf(
  page: { readonly pageId: string; readonly pageName: string; readonly documentId: string },
  stopped: Pick<SpanPlanStopped, 'why' | 'blocks'>,
): EditDraft {
  return { ...page, reason: stopped.why, blocks: stopped.blocks };
}

/** A draft holding a block as it stands (the change could not be placed at all, say because the text changed). */
export function draftOfBlock(
  page: { readonly pageId: string; readonly pageName: string; readonly documentId: string },
  body: readonly unknown[],
  blockId: string,
  reason: string,
): EditDraft | null {
  const b = findBlockIn(body, blockId);
  if (!b) return null;
  return {
    ...page,
    reason,
    blocks: textPartsOf(b).map((p) => ({
      blockId: p.blockId,
      markdown: partMarkdown(p.runs),
      suggested: partMarkdown(p.runs),
    })),
  };
}

/**
 * I1.3 (ADR 0102, part 5): a planned document LegendKeeper would refuse, or that the bridge refused itself: never a dead
 * end. The affected block (or the text blocks inside it, or the nearest block the bridge can show) comes back for the
 * owner's Edit and apply, with the reason; nothing is written.
 */
export function refusedDraft(
  page: { readonly pageId: string; readonly pageName: string; readonly documentId: string },
  body: readonly unknown[],
  r: { readonly blockId: string | null; readonly why: string },
): InconsistencyError {
  const reason = r.why;
  const d = r.blockId ? draftOfBlock(page, body, r.blockId, reason) : null;
  if (d && d.blocks.length > 0)
    return new NeedsEditError(d, `Not written: ${reason}. Use Edit and apply on the block.`, body);
  return new InconsistencyError(409, 'INVALID_CONTENT', `Not written: ${reason}.`, {
    ...(r.blockId ? { blockId: r.blockId } : {}),
  });
}

/** Reads a document's blocks live (the plan's read). */
export async function readBody(
  pd: ProjectDeps,
  mctx: McpToolContext,
  tool: string,
  pageId: string,
  documentId: string,
): Promise<Obj[]> {
  const read = await liveRead(pd, mctx, tool, 'getDocumentBlocks', {
    path: { resourceId: pageId, documentId },
  });
  const body =
    read.ok && isObj(read.value) && Array.isArray(read.value.blocks) ? (read.value.blocks as Obj[]) : null;
  if (!body)
    throw new InconsistencyError(409, 'DOCUMENT_UNREADABLE', 'The page’s document could not be read now.');
  return body;
}

export interface BodyEdit {
  readonly pageId: string;
  readonly pageName: string;
  readonly documentId: string;
  readonly before: readonly Obj[];
  readonly after: readonly Obj[];
  readonly changes: readonly { readonly before: string; readonly after: string; readonly what?: string }[];
  readonly title: string;
  readonly tool: string;
  readonly workstream?: string;
  readonly forceProposal?: boolean;
}

/** Writes a body edit as one job (see the module's note). */
export async function runBodyEdit(
  pd: ProjectDeps,
  mctx: McpToolContext,
  w: BodyEdit,
): Promise<{ jobId?: string; proposalId?: string; body: Obj; changes: TextChange[] }> {
  // I1.3 (ADR 0102, part 5): normalised and checked with the markdown model's rules before anything is sent.
  const prepared = prepareEdit(w.before, w.after);
  if (!prepared.ok)
    throw refusedDraft(
      { pageId: w.pageId, pageName: w.pageName, documentId: w.documentId },
      w.before,
      prepared,
    );
  const after = prepared.after;
  const plan = planBlockwise(w.before, after, {
    unwritable: unwritableIds(w.before),
    validate: (op) => validateBlockOp(w.pageId, w.documentId, op),
  });
  if (!plan.ok)
    throw new InconsistencyError(
      409,
      'NOT_PLANNED',
      `It cannot be written block by block: ${plan.refusal.message} Nothing was written.`,
    );
  if (plan.empty) throw new InconsistencyError(400, 'NOTHING_TO_CHANGE', 'Nothing would change.');
  const page = { id: w.pageId, name: w.pageName };
  const textChanges = w.changes
    .map((c) =>
      textChange({
        page: w.pageName,
        pageId: w.pageId,
        what: c.what ?? 'the text',
        before: c.before,
        after: c.after,
      }),
    )
    .filter((c): c is TextChange => c !== null);
  const journal = { tool: w.tool, page, ...(w.workstream ? { workstream: w.workstream } : {}) };
  const job = blockwiseJob({
    resourceId: w.pageId,
    documentId: w.documentId,
    before: w.before,
    after,
    ops: plan.ops,
    journalOperation: journal,
  });
  const go = () =>
    runWriteJob(pd, mctx, w.tool, {
      steps: job.steps,
      labels: job.labels,
      title: w.title.slice(0, 300),
      holdLock: { resourceId: w.pageId },
      holdDocuments: [w.documentId],
      ...(w.forceProposal ? { forceProposal: true } : {}),
      proposal: {
        summary: w.title.slice(0, 500),
        prefetched: [
          {
            op: 'getDocumentBlocks',
            path: { resourceId: w.pageId, documentId: w.documentId },
            body: { blocks: w.before },
          },
        ],
        operation: { ...journal, blocks: plan.ops.map((x) => ({ op: x.op, id: x.id })) },
        operations: [
          {
            tool: w.tool,
            page,
            pageParts: ['page content'],
            summaryLabel: w.title.slice(0, 300),
            textChanges,
          },
        ],
      },
      head: { page, ...(w.workstream ? { workstream: w.workstream } : {}) },
      preview: () => ({ textChanges }),
    });
  const run = w.workstream
    ? await withWorkstream({ label: w.workstream, source: 'argument' }, go)
    : await go();
  if (isObj(run.body.error)) {
    const err = run.body.error;
    throw new InconsistencyError(
      409,
      typeof err.code === 'string' ? err.code : 'WRITE_REFUSED',
      typeof err.message === 'string' ? err.message : 'The write was refused.',
    );
  }
  return {
    ...(run.jobId ? { jobId: run.jobId } : {}),
    ...(run.proposalId ? { proposalId: run.proposalId } : {}),
    body: run.body,
    changes: textChanges,
  };
}

/** One block the owner edited: the Markdown they started from (`base`) and their text (empty: the block goes). */
export interface OwnerBlockEdit {
  readonly blockId: string;
  readonly base: string;
  readonly markdown: string;
}

const norm = (s: string) => s.replace(/\s+/gu, ' ').trim();

/** The body with the owner's edited blocks put in, or why not (see the module's note). Pure, for tests and the write. */
export function ownerEditedBody(
  body: readonly Obj[],
  blocks: readonly OwnerBlockEdit[],
  resolve?: Parameters<typeof runsFromEditable>[2],
): { after: Obj[]; changes: { before: string; after: string }[] } | { changed: string[] } | { why: string } {
  const content = new Map<string, Obj[] | null>();
  const changes: { before: string; after: string }[] = [];
  const changed: string[] = [];
  for (const e of blocks) {
    const b = findBlockIn(body, e.blockId);
    if (!b || !Array.isArray(b.content)) {
      changed.push(e.blockId);
      continue;
    }
    const runs = b.content as unknown[];
    if (norm(partMarkdown(runs)) !== norm(e.base)) {
      changed.push(e.blockId);
      continue;
    }
    if (norm(e.markdown) === norm(e.base)) continue;
    if (norm(e.markdown) === '') {
      if (runs.some((r) => isObj(r) && typeof r.text !== 'string' && r.break !== true && !isObj(r.mention)))
        return { why: 'the block holds an inline element the bridge cannot write, so it is never removed' };
      content.set(e.blockId, null);
      changes.push({ before: placedText(runs).text, after: '' });
      continue;
    }
    const r = runsFromEditable(e.markdown, runs, resolve);
    if ('why' in r) return { why: r.why };
    content.set(e.blockId, r.runs);
    changes.push({ before: placedText(runs).text, after: placedText(r.runs).text });
  }
  if (changed.length > 0) return { changed };
  if (content.size === 0) return { why: 'nothing was changed' };
  return { after: applyContents(body, content), changes };
}

/** The owner's Edit and apply (see the module's note). */
export async function applyOwnerEdit(
  pd: ProjectDeps,
  mctx: McpToolContext,
  e: {
    readonly pageId: string;
    readonly pageName: string;
    readonly documentId: string;
    readonly blocks: readonly OwnerBlockEdit[];
    readonly title: string;
    readonly tool: string;
    readonly workstream?: string;
  },
): Promise<{ jobId?: string; proposalId?: string; changes: TextChange[] }> {
  const body = await readBody(pd, mctx, e.tool, e.pageId, e.documentId);
  const ctx = pd.services ? pageConverterContext(pd.services, pd.project.id) : undefined;
  const r = ownerEditedBody(body, e.blocks, ctx?.resolveMention);
  if ('changed' in r) {
    const first = r.changed[0]!;
    const fresh = draftOfBlock(
      { pageId: e.pageId, pageName: e.pageName, documentId: e.documentId },
      body,
      first,
      'the block changed on the page since it was opened here: it is shown again as it is now',
    );
    if (fresh)
      throw new NeedsEditError(
        fresh,
        'The block changed on the page since you opened it: nothing was written. It is shown again as it is now.',
        body,
      );
    throw new InconsistencyError(
      409,
      'PASSAGE_CHANGED',
      'The block is no longer on the page: nothing was written.',
    );
  }
  if ('why' in r) throw new InconsistencyError(400, 'EDIT_REFUSED', `Nothing was written: ${r.why}.`);
  const run = await runBodyEdit(pd, mctx, {
    pageId: e.pageId,
    pageName: e.pageName,
    documentId: e.documentId,
    before: body,
    after: r.after,
    changes: r.changes,
    title: e.title,
    tool: e.tool,
    ...(e.workstream ? { workstream: e.workstream } : {}),
  });
  return {
    ...(run.jobId ? { jobId: run.jobId } : {}),
    ...(run.proposalId ? { proposalId: run.proposalId } : {}),
    changes: run.changes,
  };
}
