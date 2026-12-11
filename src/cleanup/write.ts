/**
 * I1.2 (ADR 0097, part 8): the clean-up's write. One job per page: the document read live once, the sentences and
 * clauses cut from their blocks (C1.1, ADR 0099: through the shared editor, wherever marks, links and mentions fall;
 * the seam tidied; a block left empty goes), the sections'
 * blocks removed (a section holding an `unsupported` block is refused: it is never dropped), planned block by block
 * (`planBlockwise`) and written with If-Match chained, read back and journalled under the workstream "Current-canon
 * clean-up". The gate decides as for any write: at the caller's scope directly, on the Review page with Revert.
 *
 * Agents call it through `cleanup_apply` (their own principal and scope); the owner's Accept on the Clean-up page calls
 * it with the owner's confirmation (a job at once, as the Inconsistencies page's Fix).
 */
import type { McpToolContext } from '../mcp/server.js';
import type { ProjectDeps, ToolDeps } from '../mcp/tools/shape.js';
import { ownerConfirmed } from '../inconsistencies/fix.js';
import { planBlockwise } from '../pages/blockwise.js';
import { validateBlockOp } from '../pages/blockwise-job.js';
import { unwritableIds } from '../appraisal/fixes.js';
import { placedText } from '../text/runs.js';
import type { TextChange } from '../jobs/text-change.js';
import { prepareEdit } from '../text/normalise.js';
import { InconsistencyError } from '../inconsistencies/store.js';
import {
  applyContents,
  editRuns,
  findBlockIn,
  partMarkdown,
  planSpan,
  type SpanPlanStopped,
} from '../text/span-edit.js';
import {
  applyOwnerEdit,
  draftOf,
  draftOfBlock,
  markUnwritable,
  NeedsEditError,
  readBody,
  refusedDraft,
  runBodyEdit,
  type EditDraft,
} from '../text/block-write.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const CLEANUP_WORKSTREAM = 'Current-canon clean-up';

export interface CleanupCut {
  readonly blockId: string;
  /** The sentence or clause, as the scan read it. */
  readonly text: string;
}

export interface CleanupWrite {
  readonly pageId: string;
  readonly pageName: string;
  readonly documentId: string;
  readonly cuts: readonly CleanupCut[];
  /** Whole blocks to remove (a section's heading and the blocks under it). */
  readonly removeBlocks?: readonly string[];
  readonly title: string;
  readonly tool: string;
  /**
   * I1.3 (ADR 0102, part 5): blocks LegendKeeper refused on an earlier write, with why: the Edit and apply draft
   * always offers them, whatever the cuts touch.
   */
  readonly refused?: readonly { readonly blockId: string | null; readonly why: string }[];
}

function blockAt(list: readonly unknown[], id: string): Obj | null {
  return findBlockIn(list, id);
}

function mapBlocks(list: readonly unknown[], f: (b: Obj) => Obj | null): Obj[] {
  const out: Obj[] = [];
  for (const b of list) {
    if (!isObj(b)) continue;
    const next = f(b);
    if (!next) continue;
    out.push(
      Array.isArray(next.children) ? { ...next, children: mapBlocks(next.children as unknown[], f) } : next,
    );
  }
  return out;
}

const holdsUnsupported = (b: Obj): boolean =>
  b.kind === 'unsupported' ||
  (Array.isArray(b.children) && (b.children as unknown[]).some((c) => isObj(c) && holdsUnsupported(c)));

/** One block's change, as the plan (and a dry run) shows it: the whole block before and after. */
export interface CleanupBlockChange {
  readonly blockId: string;
  readonly before: string;
  readonly after: string;
  readonly beforeMarkdown?: string;
  readonly afterMarkdown?: string;
  readonly removedBlock?: boolean;
}

/**
 * The body with the cuts and removals made. C1.1 (ADR 0099): each cut through the shared editor (`planSpan`), wherever
 * marks, links and mentions fall; where it stops, a `NeedsEditError` carrying the affected blocks for Edit and apply.
 */
export function cutBlocks(
  body: readonly Obj[],
  w: Pick<CleanupWrite, 'cuts' | 'removeBlocks'> &
    Partial<Pick<CleanupWrite, 'pageId' | 'pageName' | 'documentId'>>,
): { after: Obj[]; changes: CleanupBlockChange[]; removed: string[] } {
  const remove = new Set(w.removeBlocks ?? []);
  for (const id of remove) {
    const b = blockAt(body, id);
    if (!b)
      throw new InconsistencyError(
        409,
        'PASSAGE_CHANGED',
        `Block ${id} is no longer on the page: nothing was written.`,
      );
    if (holdsUnsupported(b))
      throw new InconsistencyError(
        409,
        'UNSUPPORTED_BLOCK',
        `Block ${id} is or holds an embed the bridge cannot write (unsupported): it is never dropped. Edit the section on the page to keep the embed and remove the rest.`,
      );
  }
  const page = { pageId: w.pageId ?? '', pageName: w.pageName ?? '', documentId: w.documentId ?? '' };
  const changes: CleanupBlockChange[] = [];
  const removed: string[] = [];
  // Each cut in turn on the body as the cuts before it left it; the change of a block shown against the page as read.
  let cur: Obj[] = [...body];
  const firstSeen = new Map<string, unknown[]>();
  for (let k = 0; k < w.cuts.length; k++) {
    const c = w.cuts[k]!;
    const plan = planSpan(cur, { blockId: c.blockId, target: c.text, replacement: '', occurrence: 'first' });
    if (!plan.ok) {
      if (plan.code === 'BLOCK_GONE' || plan.code === 'NOT_FOUND')
        throw new InconsistencyError(
          409,
          'PASSAGE_CHANGED',
          `“${c.text.slice(0, 120)}” no longer reads so in its block (the page changed): nothing was written.`,
          {
            draft: draftOfBlock(
              page,
              body,
              c.blockId,
              'the text no longer reads as it did (the page changed)',
            ),
          },
        );
      throw new NeedsEditError(suggestionFor(page, body, w.cuts, plan), undefined, body);
    }
    for (const ch of plan.changes) {
      const was = findBlockIn(body, ch.blockId);
      if (!firstSeen.has(ch.blockId) && was && Array.isArray(was.content))
        firstSeen.set(ch.blockId, was.content as unknown[]);
    }
    removed.push(...plan.removed);
    cur = applyContents(cur, plan.content);
  }
  // I1.3 (ADR 0102, part 5): the sections' blocks removed, then the document normalised (no empty text or block, no
  // list item without its paragraph, no separator left dangling) and checked as LegendKeeper would check it.
  const removedAll = mapBlocks(cur, (b) => (remove.has(typeof b.id === 'string' ? b.id : '') ? null : b));
  const prepared = prepareEdit(body, removedAll);
  if (!prepared.ok) throw refusedDraft(page, body, prepared);
  const after = prepared.after;
  for (const [blockId, runs] of firstSeen) {
    const now = findBlockIn(after, blockId);
    const afterRuns = now && Array.isArray(now.content) ? (now.content as unknown[]) : null;
    changes.push({
      blockId,
      before: placedText(runs).text,
      after: afterRuns ? placedText(afterRuns).text : '',
      beforeMarkdown: partMarkdown(runs),
      afterMarkdown: afterRuns ? partMarkdown(afterRuns) : '',
      ...(afterRuns ? {} : { removedBlock: true }),
    });
  }
  for (const id of remove) {
    const b = blockAt(body, id)!;
    changes.push({
      before: Array.isArray(b.content) ? placedText(b.content).text : `(${String(b.kind)})`,
      after: '',
      blockId: id,
      removedBlock: true,
    });
  }
  return { after, changes, removed: [...new Set(removed)] };
}

/** The draft for Edit and apply: the stopped cut's blocks, every cut of them applied as far as it can be. */
function suggestionFor(
  page: { pageId: string; pageName: string; documentId: string },
  body: readonly Obj[],
  cuts: readonly CleanupCut[],
  stopped: SpanPlanStopped,
): EditDraft {
  const blocks = stopped.blocks.map((x) => {
    const b = findBlockIn(body, x.blockId);
    let runs: unknown[] = b && Array.isArray(b.content) ? (b.content as unknown[]) : [];
    const markdown = partMarkdown(runs);
    let gone = false;
    for (const c of cuts) {
      const r = editRuns(runs, c.text, '', { force: true, occurrence: 'first' });
      if (r.ok) {
        runs = r.runs;
        gone = r.empty;
      }
    }
    return { blockId: x.blockId, markdown, suggested: gone ? '' : partMarkdown(runs) };
  });
  return draftOf(page, { why: stopped.why, blocks });
}

/** Plans and runs the write (see the module's note). `dryRun`: the plan only, each block whole, nothing written. */
export async function runCleanupWrite(
  pd: ProjectDeps,
  mctx: McpToolContext,
  w: CleanupWrite,
  o: { readonly forceProposal?: boolean; readonly dryRun?: boolean } = {},
): Promise<{ jobId?: string; proposalId?: string; body: Obj; changes: TextChange[] }> {
  const body = await readBody(pd, mctx, w.tool, w.pageId, w.documentId);
  const { after, changes, removed } = cutBlocks(body, w);
  if (o.dryRun) {
    const plan = planBlockwise(body, after, {
      unwritable: unwritableIds(body),
      validate: (op) => validateBlockOp(w.pageId, w.documentId, op),
    });
    if (!plan.ok)
      throw new InconsistencyError(
        409,
        'NOT_PLANNED',
        `It cannot be written block by block: ${plan.refusal.message}`,
      );
    return {
      body: {
        dryRun: true,
        blocks: changes,
        ...(removed.length > 0 ? { alsoRemoves: removed } : {}),
        note: 'Nothing was written. Each block is shown whole before and after: check that what is left reads properly, then call again without dryRun.',
      },
      changes: [],
    };
  }
  const run = await runBodyEdit(pd, mctx, {
    pageId: w.pageId,
    pageName: w.pageName,
    documentId: w.documentId,
    before: body,
    after,
    changes: changes.map((c) => ({ before: c.before, after: c.after, what: 'clean-up' })),
    title: w.title,
    tool: w.tool,
    workstream: CLEANUP_WORKSTREAM,
    ...(o.forceProposal ? { forceProposal: true } : {}),
  });
  return {
    ...(run.jobId ? { jobId: run.jobId } : {}),
    ...(run.proposalId ? { proposalId: run.proposalId } : {}),
    body: { ...run.body, ...(removed.length > 0 ? { alsoRemoves: removed } : {}) },
    changes: run.changes,
  };
}

/** The owner's Accept on the Clean-up page: the write with the owner's confirmation (a job at once). */
export function ownerCleanupWriter(
  deps: ToolDeps,
): (projectId: string, w: CleanupWrite) => Promise<{ jobId?: string; proposalId?: string }> {
  return async (projectId, w) => {
    const { pd, mctx } = ownerConfirmed(deps, projectId, w.tool);
    const r = await runCleanupWrite(pd, mctx, w);
    return { ...(r.jobId ? { jobId: r.jobId } : {}), ...(r.proposalId ? { proposalId: r.proposalId } : {}) };
  };
}

/**
 * C1.1 (ADR 0099): the draft for a proposal's Edit and apply: the blocks its cuts touch, as Markdown, with the cuts
 * applied as far as they can be (the reason, where the automatic plan stops).
 */
export async function cleanupDraft(
  pd: ProjectDeps,
  mctx: McpToolContext,
  w: CleanupWrite,
): Promise<EditDraft> {
  const body = await readBody(pd, mctx, w.tool, w.pageId, w.documentId);
  const page = { pageId: w.pageId, pageName: w.pageName, documentId: w.documentId };
  const refused = (w.refused ?? []).filter((r) => r.blockId);
  // I1.3 (ADR 0102, part 5): the blocks LegendKeeper refused are always in the draft, with why.
  const withRefused = (d: EditDraft): EditDraft => {
    if (refused.length === 0) return d;
    const have = new Set(d.blocks.map((b) => b.blockId));
    const extra = refused.flatMap(
      (r) => draftOfBlock(page, body, r.blockId!, r.why)?.blocks.filter((b) => !have.has(b.blockId)) ?? [],
    );
    const why = refused.map((r) => `LegendKeeper refused block ${r.blockId}: ${r.why}`).join('; ');
    return markUnwritable(
      { ...d, reason: d.reason ? `${d.reason}; ${why}` : why, blocks: [...d.blocks, ...extra] },
      body,
    );
  };
  try {
    const { changes } = cutBlocks(body, { ...w, removeBlocks: [] });
    return withRefused(
      markUnwritable(
        {
          ...page,
          reason: '',
          blocks: changes
            .filter((c) => c.beforeMarkdown !== undefined)
            .map((c) => ({
              blockId: c.blockId,
              markdown: c.beforeMarkdown!,
              suggested: c.afterMarkdown ?? '',
            })),
        },
        body,
      ),
    );
  } catch (e) {
    if (e instanceof NeedsEditError) return withRefused(e.draft);
    const d = e instanceof InconsistencyError ? (e.details.draft as EditDraft | null | undefined) : undefined;
    if (d) return withRefused(markUnwritable(d, body));
    if (refused.length > 0) return withRefused({ ...page, reason: '', blocks: [] });
    throw e;
  }
}

/** The owner's clean-up actions on the dashboard: Accept, the Edit and apply draft, and Edit and apply. */
export function ownerCleanupEditor(deps: ToolDeps): {
  draft: (projectId: string, w: CleanupWrite) => Promise<EditDraft>;
  edit: (
    projectId: string,
    e: Parameters<typeof applyOwnerEdit>[2],
  ) => Promise<{ jobId?: string; proposalId?: string }>;
} {
  return {
    draft: async (projectId, w) => {
      const { pd, mctx } = ownerConfirmed(deps, projectId, w.tool);
      return cleanupDraft(pd, mctx, w);
    },
    edit: async (projectId, e) => {
      const { pd, mctx } = ownerConfirmed(deps, projectId, e.tool);
      const r = await applyOwnerEdit(pd, mctx, { ...e, workstream: CLEANUP_WORKSTREAM });
      return {
        ...(r.jobId ? { jobId: r.jobId } : {}),
        ...(r.proposalId ? { proposalId: r.proposalId } : {}),
      };
    },
  };
}
