/**
 * v3 F14 (ADR 0084, Parts C and D): running `planProseFix` for one page, the same way for every caller: the audit's
 * "Propose a fix" and "Apply fix…" (the Audits and Chronology pages), the automation's two codes at Propose and Apply,
 * and the agents' `chronology_prose_fix`.
 *
 * - The findings are the page's OPEN fixable prose findings in the audit store (of one code, when the automation runs
 *   that code at its own mode); the page's review and unreadable findings are listed as left for the author.
 * - A dry run answers the plan, its text changes, F13's `selection` (stable item ids and a `planVersion`) and the cost
 *   (reads, writes and read-backs, and `bridge_estimate`'s figures for them), and writes nothing.
 * - The real run submits ONE job through `runWriteJob` (the policy gate and the guards decide: a job at scope `write`,
 *   one proposal at `propose`); `only` or `exclude` with the dry run's `planVersion` runs only the chosen findings
 *   (re-planned from the same live read), what was left out on the job's title and its Review card.
 */
import type { AuditStore } from '../audits/store.js';
import type { Finding } from '../audits/types.js';
import { selectionOf, applySelection, chooses, leftOutWords, type ItemSelection } from '../jobs/selection.js';
import type { McpToolContext, McpToolResult } from '../mcp/server.js';
import type { ProjectDeps } from '../mcp/tools/shape.js';
import { runWriteJob, type WriteJobOutcome } from '../mcp/tools/write-job.js';
import { PROSE_FIXABLE, PROSE_CODES } from './prose.js';
import {
  planProseFix,
  proseFindingOf,
  readProsePage,
  type ProseFixFinding,
  type ProsePlan,
} from './prose-fix.js';

type Obj = Record<string, unknown>;

/**
 * I1.4 (ADR 0103, part 6): the other codes whose fix is this plan (a text replaced in its one run), run only when asked
 * for by code: the stale citations of a page's former title.
 */
export const TEXT_FIX_CODES: readonly string[] = ['stale_page_name'];

/**
 * The page's open prose findings: the fixable ones (of `codes`, when given; else the chronology's own) and the ones left
 * for the author.
 */
export function pageProseFindings(
  store: Pick<AuditStore, 'list'>,
  projectId: string,
  pageId: string,
  codesIn?: readonly string[],
): { readonly fixable: ProseFixFinding[]; readonly left: { id: number; code: string; message: string }[] } {
  const codes = codesIn ?? [...PROSE_FIXABLE];
  const all = store.list(projectId, {
    code: [...PROSE_CODES, ...TEXT_FIX_CODES],
    pageId,
    state: 'open',
    acknowledged: 'hide',
    limit: 1000,
  }).findings;
  const fixable: ProseFixFinding[] = [];
  const left: { id: number; code: string; message: string }[] = [];
  for (const f of all) {
    const fixes = PROSE_FIXABLE.has(f.code) || TEXT_FIX_CODES.includes(f.code);
    const x = fixes ? proseFindingOf(f) : null;
    if (x && codes.includes(f.code)) fixable.push(x);
    else if (!fixes) left.push({ id: f.id, code: f.code, message: f.message });
  }
  return { fixable: fixable.sort((a, b) => a.id - b.id), left };
}

export class ProseFixError extends Error {
  override readonly name = 'ProseFixError';
  constructor(
    readonly code: string,
    message: string,
    readonly details: Obj = {},
  ) {
    super(message);
  }
}

/** The findings the caller named, all on one page, each fixable (else refused, naming them). */
export function namedFindings(
  store: Pick<AuditStore, 'get'>,
  projectId: string,
  ids: readonly number[],
): { readonly pageId: string; readonly findings: Finding[] } {
  const found = ids.map((id) => ({ id, f: store.get(projectId, id) }));
  const missing = found.filter((x) => !x.f).map((x) => x.id);
  if (missing.length > 0)
    throw new ProseFixError('FINDING_NOT_FOUND', `No finding ${missing.join(', ')} in this project.`, {
      missing,
    });
  const fs = found.map((x) => x.f!);
  const notProse = fs.filter((f) => !(PROSE_CODES as readonly string[]).includes(f.code));
  const notFixable = fs.filter(
    (f) => (PROSE_CODES as readonly string[]).includes(f.code) && !PROSE_FIXABLE.has(f.code),
  );
  if (notFixable.length > 0 || notProse.length > 0)
    throw new ProseFixError(
      'PROSE_FINDING_NOT_FIXABLE',
      `${[...notFixable, ...notProse]
        .map((f) => `${f.id} (${f.code})`)
        .join(
          ', ',
        )}: only chronology_prose_kcy and chronology_prose_old_date findings are fixed here. A review finding is the author’s: edit it with the ordinary write tools, one page at a time; an unreadable one is the author’s to reword. Nothing was run.`,
      { findings: [...notFixable, ...notProse].map((f) => ({ id: f.id, code: f.code })) },
    );
  const gone = fs.filter((f) => f.state !== 'open');
  if (gone.length > 0)
    throw new ProseFixError('FINDING_GONE', `${gone.map((f) => f.id).join(', ')}: no longer present.`);
  const pages = [...new Set(fs.map((f) => f.pageId))];
  if (pages.length !== 1 || !pages[0])
    throw new ProseFixError(
      'FINDINGS_ON_SEVERAL_PAGES',
      'The findings named are on more than one page: one call fixes one page (one job). Nothing was run.',
      { pages },
    );
  return { pageId: pages[0], findings: fs };
}

export interface ProseRunInput {
  readonly pageId: string;
  /** Only these findings (all on the page); absent: every open fixable finding of the page (of `codes`). */
  readonly findingIds?: readonly number[];
  readonly codes?: readonly string[];
  /** I1.4: the plan under another caller's name (`planProseFix`'s `as`). */
  readonly as?: { readonly name: string; readonly group: string; readonly noun: [string, string] };
  readonly dryRun: boolean;
  readonly selection?: ItemSelection;
  readonly tool: string;
}

export type ProseRunOutcome =
  | { readonly kind: 'dry'; readonly body: Obj }
  | { readonly kind: 'nothing'; readonly body: Obj; readonly plan: ProsePlan | null }
  | { readonly kind: 'refused'; readonly body: Obj }
  | { readonly kind: 'ran'; readonly outcome: WriteJobOutcome; readonly plan: ProsePlan };

/** The cost figures of a plan (its own counts, and `bridge_estimate`'s for them at P2). */
function costOf(pd: ProjectDeps, plan: ProsePlan): Obj {
  const reads = plan.reads + plan.readBacks;
  const cost: Obj = {
    reads: plan.reads,
    writes: plan.writes,
    readBacks: plan.readBacks,
    requests: reads + plan.writes,
    discovery: 'none: the findings come from the audit store (the snapshots), never a page scan',
  };
  try {
    const lk = pd.projects.anyClient(pd.project.id);
    const e = lk?.governor.estimate({ reads, writes: plan.writes, createManyItems: 0, priority: 'P2' });
    if (e)
      return {
        ...cost,
        estimate: {
          wallClockSeconds: Math.round(e.wallClockMs / 1000),
          tightestTier: e.tightestTier,
          fitsToday: e.fitsToday,
        },
      };
  } catch {
    // no budget for the project now: the counts alone
  }
  return cost;
}

/** Runs (or dry-runs) the prose fix of one page. */
export async function runProseFix(
  pd: ProjectDeps,
  mctx: McpToolContext,
  store: Pick<AuditStore, 'list' | 'get'>,
  i: ProseRunInput,
): Promise<ProseRunOutcome> {
  const all = pageProseFindings(store, pd.project.id, i.pageId, i.codes);
  const want = i.findingIds ? new Set(i.findingIds) : null;
  const findings = want ? all.fixable.filter((f) => want.has(f.id)) : all.fixable;
  if (findings.length === 0)
    return {
      kind: 'nothing',
      plan: null,
      body: {
        status: 'nothing_to_do',
        message:
          'The page has no open fixable chronology prose finding (they may be fixed already, or acknowledged).',
        ...(all.left.length > 0 ? { leftForReview: all.left } : {}),
      },
    };
  const live = await readProsePage(pd, mctx, i.tool, i.pageId, findings);
  if ('error' in live) return { kind: 'refused', body: { error: live.error } };
  const full = planProseFix(pd, live, findings, {
    tool: i.tool,
    left: all.left,
    ...(i.as ? { as: i.as } : {}),
  });
  const view = full.spec ? selectionOf(full.items, full.spec.steps).view : null;
  if (i.dryRun)
    return {
      kind: 'dry',
      body: {
        dryRun: true,
        page: { id: full.pageId, name: full.pageName },
        findings: full.outcomes,
        textChanges: full.textChanges,
        ...(view ? { selection: view } : {}),
        cost: costOf(pd, full),
        ...(all.left.length > 0 ? { leftForReview: all.left } : {}),
        hint: full.spec
          ? 'Nothing was written. Call again without dryRun to run it as one job (only or exclude with this planVersion to run some of it).'
          : 'Nothing would be written: every finding was skipped (see why).',
      },
    };
  if (!full.spec)
    return {
      kind: 'nothing',
      plan: full,
      body: {
        status: 'nothing_to_do',
        message: 'Nothing to write: every finding was skipped (changed since the audit, or split).',
        findings: full.outcomes,
        ...(all.left.length > 0 ? { leftForReview: all.left } : {}),
      },
    };
  let plan = full;
  let leftOut: readonly { id: string; label: string }[] = [];
  if (chooses(i.selection)) {
    const sel = applySelection(i.tool, full.items, full.spec.steps, i.selection);
    if (!sel.ok) return { kind: 'refused', body: { error: sel.error } };
    const keep = new Set(sel.items.map((x) => x.id));
    plan = planProseFix(
      pd,
      live,
      findings.filter((f) => keep.has(`finding:${f.id}`)),
      { tool: i.tool, left: all.left, ...(i.as ? { as: i.as } : {}) },
    );
    leftOut = sel.leftOut;
    if (!plan.spec)
      return { kind: 'nothing', plan, body: { status: 'nothing_to_do', findings: plan.outcomes } };
  }
  const words = leftOut.length > 0 ? ` (${leftOutWords(leftOut)})` : '';
  const spec = plan.spec!;
  const outcome = await runWriteJob(pd, mctx, i.tool, {
    ...spec,
    title: `${spec.title}${words}`.slice(0, 300),
    proposal: {
      ...spec.proposal,
      ...(spec.proposal.summary ? { summary: `${spec.proposal.summary}${words}`.slice(0, 500) } : {}),
      ...(leftOut.length > 0 ? { leftOut } : {}),
    },
    head: {
      ...spec.head,
      cost: costOf(pd, plan),
      ...(leftOut.length > 0 ? { leftOut: { count: leftOut.length, items: leftOut } } : {}),
    },
  });
  return { kind: 'ran', outcome, plan };
}

/** A tool result for an outcome that is not a run. */
export function bodyOf(o: ProseRunOutcome): Obj | McpToolResult {
  return o.kind === 'ran' ? o.outcome.result : o.body;
}
