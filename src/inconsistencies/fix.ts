/**
 * I1 (ADR 0094, Part 3): the Inconsistencies page's Fix. The owner edits the stale passage (the suggested correction
 * pre-filled) and confirms it; the bridge runs ONE job through the chronology prose fix's own plan (`planProseFix`):
 *
 * - **Live read** of the page and the passage's document (or its sidebar), once, as every fix plans.
 * - **Located, never searched for**: the passage as the index held it is found again in its block (or field); not there
 *   (the page changed since): refused, nothing written. The owner's text is compared with it and only the words that
 *   differ are replaced (widened to whole words). C1.1 (ADR 0099): with the shared editor, wherever marks, links and
 *   mentions fall; where it still stops (an inline element it cannot write, the page changed), the block comes back as
 *   Markdown (`NeedsEditError`) for the owner's Edit and apply.
 * - **Written as the bridge writes**: block by block with the document compared inside the lock and If-Match chained,
 *   read back and journalled; a field through set_facts' plan at the sidebar's factsVersion. The owner's confirmation is
 *   the approval (v3 F12, ADR 0081): a job at once, on the Review page with Revert.
 */
import { InconsistencyError } from './store.js';
import type { InconsistencyFixer } from './service.js';
import { SYSTEM_PRINCIPAL } from '../jobs/types.js';
import type { JobOrigin } from '../jobs/types.js';
import type { McpToolContext } from '../mcp/server.js';
import type { ProjectDeps, ToolDeps } from '../mcp/tools/shape.js';
import { runWriteJob } from '../mcp/tools/write-job.js';
import { planProseFix, readProsePage, type ProseFixFinding } from '../chronology/prose-fix.js';
import { findBlock } from '../chronology/prose.js';
import { sidebarFrom } from '../facts/sidebar.js';
import { textKey } from '../packs/engine/text.js';
import { treeSettingsFrom } from '../tree/classify.js';
import { occurrences, partsOf, placedText } from '../text/runs.js';
import { findSpans, planSpan } from '../text/span-edit.js';
import {
  applyOwnerEdit,
  draftOfBlock,
  markUnwritable,
  NeedsEditError,
  readBody,
  type EditDraft,
  type OwnerBlockEdit,
} from '../text/block-write.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const FIX_TOOL = 'inconsistency_fix';

const ORIGIN: JobOrigin = {
  kind: 'ui',
  client: 'owner',
  tool: FIX_TOOL,
  principal: SYSTEM_PRINCIPAL,
  ownerConfirmed: true,
};

const SILENT_LOG = {
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  child: () => SILENT_LOG,
} as unknown as McpToolContext['log'];

const wordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * The edit that turns `old` into `next`: the span of `old` that differs, widened to whole words, and what replaces it.
 * Null when they are the same.
 */
export function wordEdit(old: string, next: string): { a: number; b: number; to: string } | null {
  if (old === next) return null;
  let p = 0;
  while (p < old.length && p < next.length && old[p] === next[p]) p++;
  let q = 0;
  while (q < old.length - p && q < next.length - p && old[old.length - 1 - q] === next[next.length - 1 - q])
    q++;
  let a = p;
  let b = old.length - q;
  const mid = next.slice(p, next.length - q);
  while (a > 0 && wordChar(old[a - 1])) a--;
  while (b < old.length && wordChar(old[b])) b++;
  // A pure insertion between two non-word characters: take the word before it too.
  if (a === b) {
    while (a > 0 && !wordChar(old[a - 1])) a--;
    while (a > 0 && wordChar(old[a - 1])) a--;
    if (a === b) {
      while (b < old.length && !wordChar(old[b])) b++;
      while (b < old.length && wordChar(old[b])) b++;
    }
  }
  if (a === b) return null;
  return { a, b, to: `${old.slice(a, p)}${mid}${old.slice(old.length - q, b)}` };
}

/**
 * The project's tool deps with the owner's confirmation on every job submitted (a job at once, on the Review page with
 * Revert), as a dashboard action is. I1.2 (ADR 0097): the clean-up's Accept and the legacy dates' Accept share it.
 */
export function ownerConfirmed(
  deps: ToolDeps,
  projectId: string,
  tool: string = FIX_TOOL,
): { pd: ProjectDeps; mctx: McpToolContext } {
  const sel = deps.selector.select(projectId, 'write');
  if (!sel.ok) throw new InconsistencyError(409, sel.error.code, sel.error.message);
  const origin: JobOrigin = { ...ORIGIN, tool };
  const real = deps.engine;
  const engine = new Proxy(real, {
    get(target, k) {
      if (k === 'submit') return (req: Obj) => target.submit({ ...req, origin } as never);
      if (k === 'run')
        return (...a: Parameters<typeof target.run>) => target.run(a[0], a[1], { ...a[2], origin });
      const v = Reflect.get(target, k) as unknown;
      return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(target) : v;
    },
  });
  const pd: ProjectDeps = { ...deps, engine, project: sel.project };
  const mctx: McpToolContext = {
    caller: undefined,
    signal: new AbortController().signal,
    log: SILENT_LOG,
    principal: SYSTEM_PRINCIPAL,
    scope: 'write',
  };
  return { pd, mctx };
}

export function bridgeInconsistencyFixer(deps: ToolDeps): InconsistencyFixer {
  return async (projectId, t) => {
    const { pd, mctx } = ownerConfirmed(deps, projectId);
    const probe: ProseFixFinding = {
      id: 1,
      code: FIX_TOOL,
      pageId: t.pageId,
      pageName: t.pageName,
      documentId: t.documentId,
      blockId: t.blockId,
      field: t.field,
      from: t.before,
      to: t.after,
      occurrence: 0,
      evidence: {},
    };
    const live = await readProsePage(pd, mctx, FIX_TOOL, t.pageId, [probe]);
    if ('error' in live) throw new InconsistencyError(409, live.error.code, live.error.message);
    // The passage's texts as they are now: each part of its block, or its sidebar field.
    let texts: string[];
    if (t.field !== null) {
      const propertiesName = treeSettingsFrom(pd.services?.projectSettings?.(projectId) ?? {}).propertiesName;
      const kv = sidebarFrom(live.resource).find(
        (x) => x.kind === 'keyValue' && textKey(x.title) === textKey(propertiesName),
      );
      const rows = (kv?.rows ?? []).filter((r) => textKey(r.key) === textKey(t.field!));
      if (rows.length !== 1)
        throw new InconsistencyError(
          409,
          'PASSAGE_CHANGED',
          `${t.field} is no longer on the page once: nothing was written.`,
        );
      texts = [placedText(rows[0]!.content.filter(isObj)).text];
    } else {
      const body = t.documentId ? live.documents.get(t.documentId) : null;
      const block = body && t.blockId ? findBlock(body, t.blockId) : null;
      if (!block)
        throw new InconsistencyError(
          409,
          'PASSAGE_CHANGED',
          'The passage’s block is no longer on the page (changed since the audit): nothing was written.',
        );
      texts = partsOf(block).map((p) => placedText(p.runs).text);
    }
    const page = { pageId: t.pageId, pageName: t.pageName, documentId: t.documentId ?? '' };
    const liveBody = t.documentId ? live.documents.get(t.documentId) : null;
    /** C1.1 (ADR 0099): never a dead end: the block as it stands (or as far as the change could go), for Edit and apply. */
    const stop = (reason: string, code: string, message: string): never => {
      const draft =
        t.field === null && liveBody && t.blockId ? draftOfBlock(page, liveBody, t.blockId, reason) : null;
      if (draft) {
        const forced = planSpan(liveBody!, { blockId: t.blockId!, target: t.before, replacement: t.after });
        const blocks = forced.ok
          ? draft.blocks.map((b) => {
              const c = forced.changes.find((x) => x.blockId === b.blockId);
              return c ? { ...b, suggested: c.afterMarkdown } : b;
            })
          : forced.blocks.length > 0
            ? forced.blocks
            : draft.blocks;
        throw new NeedsEditError({ ...draft, blocks }, `${message} Use Edit and apply.`, liveBody!);
      }
      throw new InconsistencyError(409, code, message);
    };
    let hit: { part: number; at: number; len: number } | null = null;
    for (let k = 0; k < texts.length && !hit; k++) {
      const f = findSpans(texts[k]!, t.before)[0];
      if (f) hit = { part: k, ...f };
    }
    if (!hit)
      return stop(
        'the passage no longer reads as it did (the page changed since): it is shown as it is now',
        'PASSAGE_CHANGED',
        'The passage no longer reads as it did (the page changed since): nothing was written.',
      );
    const text = texts[hit.part]!;
    const old = text.slice(hit.at, hit.at + hit.len);
    const e = wordEdit(old, t.after);
    if (!e)
      throw new InconsistencyError(400, 'NOTHING_TO_CHANGE', 'The new text is the passage as it stands.');
    // The words that differ, where they stand whole; else the whole passage (the editor narrows it itself).
    const occurrenceOf = (from: string, at: number): number | null => {
      let n = 0;
      for (let k = 0; k < hit.part; k++) n += occurrences(texts[k]!, from).length;
      const mine = occurrences(text, from).indexOf(at);
      return mine < 0 ? null : n + mine;
    };
    let from = old.slice(e.a, e.b);
    let to = e.to;
    let occurrence = occurrenceOf(from, hit.at + e.a);
    if (occurrence === null) {
      from = old;
      to = t.after;
      occurrence = occurrenceOf(from, hit.at);
    }
    if (occurrence === null)
      return stop(
        'the passage does not stand as whole words in its block, so the change cannot be placed automatically',
        'NOT_EDITABLE',
        `“${from}” does not stand as whole words there: nothing was written.`,
      );
    const plan = planProseFix(pd, live, [{ ...probe, from, to, occurrence }], {
      tool: FIX_TOOL,
      as: { name: FIX_TOOL, group: 'Inconsistencies', noun: ['inconsistency fix', 'inconsistency fixes'] },
    });
    const outcome = plan.outcomes[0];
    if (!plan.spec || !outcome || outcome.outcome !== 'planned') {
      if (outcome?.draft)
        throw new NeedsEditError(
          {
            ...page,
            documentId: outcome.draft.documentId,
            reason: outcome.why ?? 'the change cannot be made automatically',
            blocks: outcome.draft.blocks,
          },
          `The fix could not be made automatically: ${outcome.why ?? 'nothing to write'}. Nothing was written; use Edit and apply.`,
        );
      return stop(
        outcome?.why ?? 'nothing to write',
        'NOT_PLANNED',
        `The fix could not be planned: ${outcome?.why ?? 'nothing to write'}. Nothing was written.`,
      );
    }
    const run = await runWriteJob(pd, mctx, FIX_TOOL, { ...plan.spec, title: t.title.slice(0, 300) });
    if (isObj(run.body.error)) {
      const err = run.body.error;
      throw new InconsistencyError(
        409,
        typeof err.code === 'string' ? err.code : 'FIX_REFUSED',
        typeof err.message === 'string' ? err.message : 'The fix was refused.',
      );
    }
    if (!run.jobId && !run.proposalId)
      throw new InconsistencyError(502, 'NOT_RUN', 'The fix was neither run nor proposed; nothing was done.');
    return {
      ...(run.jobId ? { jobId: run.jobId } : {}),
      ...(run.proposalId ? { proposalId: run.proposalId } : {}),
      summary: plan.spec.proposal.summary ?? null,
    };
  };
}

/**
 * C1.1 (ADR 0099): the Inconsistencies page's Edit and apply: the draft of a stale passage's block (the suggested text
 * applied as far as it can be), and the owner's edited blocks written as one job with the owner's confirmation.
 */
export function bridgeInconsistencyEditor(deps: ToolDeps): {
  draft: (
    projectId: string,
    t: {
      readonly pageId: string;
      readonly pageName: string;
      readonly documentId: string;
      readonly blockId: string;
      readonly before: string;
      readonly after: string;
    },
  ) => Promise<EditDraft>;
  edit: (
    projectId: string,
    e: {
      readonly pageId: string;
      readonly pageName: string;
      readonly documentId: string;
      readonly blocks: readonly OwnerBlockEdit[];
      readonly title: string;
    },
  ) => Promise<{ jobId?: string; proposalId?: string }>;
} {
  return {
    draft: async (projectId, t) => {
      const { pd, mctx } = ownerConfirmed(deps, projectId);
      const body = await readBody(pd, mctx, FIX_TOOL, t.pageId, t.documentId);
      const page = { pageId: t.pageId, pageName: t.pageName, documentId: t.documentId };
      const plan = planSpan(body, { blockId: t.blockId, target: t.before, replacement: t.after });
      if (plan.ok) {
        const base = draftOfBlock(page, body, t.blockId, '');
        return markUnwritable(
          {
            ...page,
            reason: '',
            blocks: (base?.blocks ?? []).map((b) => {
              const c = plan.changes.find((x) => x.blockId === b.blockId);
              return c ? { ...b, suggested: c.afterMarkdown } : b;
            }),
          },
          body,
        );
      }
      if (plan.blocks.length > 0)
        return markUnwritable({ ...page, reason: plan.why, blocks: plan.blocks }, body);
      const d = draftOfBlock(page, body, t.blockId, plan.why);
      if (!d)
        throw new InconsistencyError(409, 'PASSAGE_CHANGED', 'The passage’s block is no longer on the page.');
      return markUnwritable(d, body);
    },
    edit: async (projectId, e) => {
      const { pd, mctx } = ownerConfirmed(deps, projectId);
      const r = await applyOwnerEdit(pd, mctx, { ...e, tool: FIX_TOOL });
      return {
        ...(r.jobId ? { jobId: r.jobId } : {}),
        ...(r.proposalId ? { proposalId: r.proposalId } : {}),
      };
    },
  };
}
