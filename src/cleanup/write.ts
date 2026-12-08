/**
 * I1.2 (ADR 0096, part 8): the clean-up's write. One job per page: the document read live once, the sentences and
 * clauses cut from their blocks (only where each stands in one piece of text; a block left empty goes), the sections'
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
import { liveRead } from '../mcp/tools/repo.js';
import { runWriteJob } from '../mcp/tools/write-job.js';
import { planBlockwise } from '../pages/blockwise.js';
import { blockwiseJob, validateBlockOp } from '../pages/blockwise-job.js';
import { unwritableIds } from '../appraisal/fixes.js';
import { applyRunEdits, oneRun, placedText, type RunEdit } from '../text/runs.js';
import { textChange, type TextChange } from '../jobs/text-change.js';
import { withWorkstream } from '../workstreams/context.js';
import { InconsistencyError } from '../inconsistencies/store.js';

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
}

/** Where `needle` stands in `text`, exactly or with any white space for each space. */
function find(text: string, needle: string): { at: number; len: number } | null {
  const i = text.indexOf(needle);
  if (i >= 0) return { at: i, len: needle.length };
  const re = new RegExp(
    needle
      .trim()
      .split(/\s+/u)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('\\s+'),
    'u',
  );
  const m = re.exec(text);
  return m ? { at: m.index, len: m[0].length } : null;
}

function blockAt(list: readonly unknown[], id: string): Obj | null {
  for (const b of list) {
    if (!isObj(b)) continue;
    if (b.id === id) return b;
    if (Array.isArray(b.children)) {
      const hit = blockAt(b.children as unknown[], id);
      if (hit) return hit;
    }
  }
  return null;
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

/** The body with the cuts and removals made (refused, with the reason, where one cannot be made). */
export function cutBlocks(
  body: readonly Obj[],
  w: Pick<CleanupWrite, 'cuts' | 'removeBlocks'>,
): { after: Obj[]; changes: { before: string; after: string; blockId: string }[] } {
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
        `Block ${id} is or holds an embed the bridge cannot write (unsupported): it is never dropped. Remove it by hand.`,
      );
  }
  const changes: { before: string; after: string; blockId: string }[] = [];
  const content = new Map<string, unknown[] | null>();
  for (const blockId of [...new Set(w.cuts.map((c) => c.blockId))]) {
    const b = blockAt(body, blockId);
    if (!b || !Array.isArray(b.content))
      throw new InconsistencyError(
        409,
        'PASSAGE_CHANGED',
        `Block ${blockId} is no longer on the page as a paragraph: nothing was written.`,
      );
    const runs = b.content as unknown[];
    const { text, origin } = placedText(runs);
    const edits: RunEdit[] = [];
    let shown = text;
    for (const c of w.cuts.filter((x) => x.blockId === blockId)) {
      const hit = find(text, c.text);
      if (!hit)
        throw new InconsistencyError(
          409,
          'PASSAGE_CHANGED',
          `“${c.text.slice(0, 120)}” no longer reads so in its block (the page changed): nothing was written.`,
        );
      let at = hit.at;
      let len = hit.len;
      let to = '';
      const semi = /;\s*$/u.exec(text.slice(0, at));
      const stop = /[.!?]$/u.exec(text.slice(at, at + len).trim());
      if (semi && stop && text.slice(at + len).trim() === '') {
        // The sentence's last clause: its semicolon becomes the full stop ("A; B." without B is "A.").
        len = at + len - semi.index;
        at = semi.index;
        to = stop[0];
      } else if (text[at + len] === ' ') len++;
      // Otherwise one neighbouring space goes with it, so the paragraph reads on.
      else if (at > 0 && text[at - 1] === ' ') {
        at--;
        len++;
      }
      const one = oneRun(origin, at, len);
      if (!one)
        throw new InconsistencyError(
          409,
          'NOT_ONE_PIECE',
          `“${c.text.slice(0, 120)}” is split by a mention, a link or formatting: propose it (cleanup_propose) or change it by hand.`,
        );
      if (edits.some((e) => e.run === one.run && e.a < one.b && one.a < e.b))
        throw new InconsistencyError(400, 'OVERLAPPING_CUTS', 'Two cuts overlap.');
      edits.push({ ...one, to });
      shown = shown.replace(text.slice(at, at + len), to);
    }
    const next = applyRunEdits(runs, edits).filter(isObj);
    const left = placedText(next).text.trim();
    content.set(blockId, left === '' ? null : next);
    changes.push({ before: text, after: left, blockId });
  }
  const after = mapBlocks(body, (b) => {
    const id = typeof b.id === 'string' ? b.id : '';
    if (remove.has(id)) return null;
    if (content.has(id)) {
      const c = content.get(id);
      return c === null ? null : { ...b, content: c };
    }
    return b;
  });
  for (const id of remove) {
    const b = blockAt(body, id)!;
    changes.push({
      before: Array.isArray(b.content) ? placedText(b.content).text : `(${String(b.kind)})`,
      after: '',
      blockId: id,
    });
  }
  return { after, changes };
}

/** Plans and runs the write (see the module's note). */
export async function runCleanupWrite(
  pd: ProjectDeps,
  mctx: McpToolContext,
  w: CleanupWrite,
  o: { readonly forceProposal?: boolean } = {},
): Promise<{ jobId?: string; proposalId?: string; body: Obj; changes: TextChange[] }> {
  const read = await liveRead(pd, mctx, w.tool, 'getDocumentBlocks', {
    path: { resourceId: w.pageId, documentId: w.documentId },
  });
  const body =
    read.ok && isObj(read.value) && Array.isArray(read.value.blocks) ? (read.value.blocks as Obj[]) : null;
  if (!body)
    throw new InconsistencyError(409, 'DOCUMENT_UNREADABLE', 'The page’s document could not be read now.');
  const { after, changes } = cutBlocks(body, w);
  const plan = planBlockwise(body, after, {
    unwritable: unwritableIds(body),
    validate: (op) => validateBlockOp(w.pageId, w.documentId, op),
  });
  if (!plan.ok)
    throw new InconsistencyError(
      409,
      'NOT_PLANNED',
      `It cannot be written block by block: ${plan.refusal.message} Nothing was written.`,
    );
  if (plan.empty) throw new InconsistencyError(400, 'NOTHING_TO_CHANGE', 'Nothing to remove.');
  const page = { id: w.pageId, name: w.pageName };
  const textChanges = changes
    .map((c) =>
      textChange({ page: w.pageName, pageId: w.pageId, what: 'clean-up', before: c.before, after: c.after }),
    )
    .filter((c): c is TextChange => c !== null);
  const job = blockwiseJob({
    resourceId: w.pageId,
    documentId: w.documentId,
    before: body,
    after,
    ops: plan.ops,
    journalOperation: { tool: w.tool, page, workstream: CLEANUP_WORKSTREAM },
  });
  const run = await withWorkstream({ label: CLEANUP_WORKSTREAM, source: 'argument' }, () =>
    runWriteJob(pd, mctx, w.tool, {
      steps: job.steps,
      labels: job.labels,
      title: w.title.slice(0, 300),
      holdLock: { resourceId: w.pageId },
      holdDocuments: [w.documentId],
      ...(o.forceProposal ? { forceProposal: true } : {}),
      proposal: {
        summary: w.title.slice(0, 500),
        prefetched: [
          {
            op: 'getDocumentBlocks',
            path: { resourceId: w.pageId, documentId: w.documentId },
            body: { blocks: body },
          },
        ],
        operation: {
          tool: w.tool,
          page,
          workstream: CLEANUP_WORKSTREAM,
          blocks: plan.ops.map((x) => ({ op: x.op, id: x.id })),
        },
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
      head: { page, workstream: CLEANUP_WORKSTREAM },
      preview: () => ({ textChanges }),
    }),
  );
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
