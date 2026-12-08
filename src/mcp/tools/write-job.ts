/**
 * Running one high-level write as ONE job, shared by the resource, document and character tools (v2 C2b, ADR 0034),
 * on C2a's groundwork (ADR 0032):
 *
 * - the expansion is submitted with the bridge's own steps allowed (`internal`) and the high-level operations, summary
 *   and page-level summary for a proposal; the policy gate and the write guard decide: a job (scope `write`, canon and
 *   lifecycle changes included since v3 F12, ADR 0081) or ONE proposal (scope `propose`);
 * - a job is waited for (at most 25 s): `written` with `verified` from the job's verify step, or `queued` /
 *   `waiting_budget` (never resubmitted);
 * - a failed job is NEVER replayed (PLAN-v2 4.13): its result says which writes were made and which were not, with the
 *   journal entries, so a retry is a new, smaller request.
 */
import type { BatchSubmit, JobView, LifecycleMarker, StepSpec } from '../../jobs/index.js';
import type { LmrMode } from '../../jobs/lmr-hook.js';
import {
  EXPECT_STEP,
  MAX_STEP_CHECKS,
  VERIFY_STEP,
  type TargetVerification,
} from '../../jobs/internal-steps.js';
import type { ProposalExtras } from '../../jobs/policy.js';
import type { McpToolContext, McpToolResult } from '../server.js';
import { finish } from './repo.js';
import {
  errorFromThrown,
  errorResult,
  mcpOrigin,
  reasonBody,
  render,
  type ProjectDeps,
  type ToolErrorBody,
} from './shape.js';
import { applySelection, chooses, leftOutWords, type ItemSelection } from '../../jobs/selection.js';

const WAIT_MS = 25_000;

export interface WriteJobSpec {
  readonly steps: readonly StepSpec[];
  /** A label per step, in order (`create [BSRC] X`, `Status: added`, `check`, `verify`). */
  readonly labels: readonly string[];
  readonly title: string;
  readonly holdLock?: { readonly resourceId: string };
  /** v2 C2c: the second job-level lock (a document of the held page). */
  readonly holdDocument?: { readonly documentId: string };
  readonly holdAlso?: { readonly resourceId: string };
  /** C2d: further job-level locks (a whole set's pages and the notes' documents). */
  readonly holdMore?: { readonly resources?: readonly string[]; readonly documents?: readonly string[] };
  /** C2d (ADR 0036 decision 5): the pages the job touches without naming them (a set), as planned. */
  readonly pageScope?: BatchSubmit['pageScope'];
  /** v2 D1: the documents the job holds the locks of, from its first step to its last (sorted). */
  readonly holdDocuments?: readonly string[];
  /** v2 C2c: the lifecycle change the job makes (the lifecycle guard allows exactly that). */
  readonly lifecycle?: LifecycleMarker | undefined;
  /**
   * A proposal whatever the gate says for the job's own operations: v3 F3a (ADR 0050), ONE proposal for the owner whatever
   * the caller's scope (a setting pack's first weeks); v3 F2.1, a change the bridge only records (a chronology link has no
   * LegendKeeper write the gate would propose at scope `propose`).
   */
  readonly forceProposal?: boolean;
  /** v3 F3a: the batch places images staged on the bridge's server (a proposal at scope propose, not a refusal). */
  readonly stagedPlacement?: boolean;
  readonly proposal: ProposalExtras;
  /** v3 F3c (ADR 0051): the caller's Last Major Revision override. */
  readonly lastMajorRevision?: LmrMode | undefined;
  /** v3 F3d (ADR 0058): the job can be resumed after it stops part-way (a package, a rename). */
  readonly resumable?: BatchSubmit['resumable'];
  /** v3 F7c (ADR 0075): the job waits until its archive entries are staged (`waiting_staging`). */
  readonly waitFor?: BatchSubmit['waitFor'];
  /** v3 F3d (ADR 0058): assets the job holds the locks of from start to end (a rename's art). */
  readonly holdAssets?: readonly string[];
  /** The plan, as every answer shows it. */
  readonly head: Record<string, unknown>;
  readonly preview: () => unknown;
  /**
   * v3 F13 (ADR 0083, C3): the agent's choice of the plan's items (`only` or `exclude`, with the dry run's
   * `planVersion`): only the chosen items run (or are proposed), what was left out recorded on the job and its Review
   * card. Absent, or neither `only` nor `exclude`: the whole plan, as before.
   */
  readonly selection?: ItemSelection | undefined;
}

export interface WriteJobOutcome {
  readonly result: McpToolResult;
  /** The answer's body (stored for an `operation_id` repeat). */
  readonly body: Record<string, unknown>;
  readonly jobId?: string;
  readonly proposalId?: string;
}

/**
 * R4 A2-03: shown only with a canonical proposal, which is made only at scope `propose` (v3 F12, ADR 0081 D1: at scope
 * `write` the guards allow or refuse canon, never propose it).
 */
const CANON_HINT =
  'This touches protected canon and your connection’s scope is "propose", so it was NOT done: it waits for the owner, ' +
  'who alone can accept it as canon. Never retry it or work around it; tell the user, and follow it with bridge_proposal_status.';
const PROPOSAL_HINT =
  'This needs the owner’s approval and was NOT done. The owner sees the plan; ids of new pages are fixed now and kept at ' +
  'approval. Never retry it; follow it with bridge_proposal_status.';

/** Submits the expansion and answers (see the module comment). */
export async function runWriteJob(
  pd: ProjectDeps,
  mctx: McpToolContext,
  tool: string,
  spec0: WriteJobSpec,
): Promise<WriteJobOutcome> {
  // v3 F13 (ADR 0083, C3): the agent's choice of items, checked against the plan it was made from.
  let spec = spec0;
  if (chooses(spec0.selection)) {
    const sel = applySelection(tool, spec0.proposal.items, spec0.steps, spec0.selection);
    if (!sel.ok) return { result: errorResult(sel.error, pd), body: { error: sel.error } };
    const words = leftOutWords(sel.leftOut);
    spec = {
      ...spec0,
      steps: sel.steps,
      labels: sel.from.map((n) => spec0.labels[n - 1] ?? spec0.steps[n - 1]?.op ?? 'step'),
      title: `${spec0.title} (${words})`.slice(0, 300),
      proposal: {
        ...spec0.proposal,
        items: sel.items,
        ...(spec0.proposal.summary ? { summary: `${spec0.proposal.summary} (${words})`.slice(0, 500) } : {}),
        leftOut: sel.leftOut,
        ...(spec0.proposal.operation
          ? { operation: { ...spec0.proposal.operation, leftOut: sel.leftOut } }
          : {}),
      },
      head: { ...spec0.head, leftOut: { count: sel.leftOut.length, items: sel.leftOut } },
    };
  }
  // CR-2026-11-R3 (R3-01): one check or read-back step holds at most MAX_STEP_CHECKS entries. A plan beyond it (a subject
  // referred to on more pages than one job can check) is refused here, plainly, before anything is submitted or
  // proposed, rather than with the engine's internal INVALID_PARAMS.
  const largest = spec.steps.reduce((n, s) => {
    const body: { checks?: unknown; targets?: unknown } | null = s.params?.body ?? null;
    const list = s.op === EXPECT_STEP ? body?.checks : s.op === VERIFY_STEP ? body?.targets : null;
    return Math.max(n, Array.isArray(list) ? list.length : 0);
  }, 0);
  if (largest > MAX_STEP_CHECKS) {
    const body = {
      error: {
        code: 'STEP_TOO_LARGE',
        message: `${tool}: this plan needs ${largest.toLocaleString('en-GB')} checks in one step, more than one job checks (${MAX_STEP_CHECKS.toLocaleString('en-GB')}). Nothing was written or proposed. Narrow it (fewer pages or items at once), or ask the owner.`,
        checks: largest,
        max: MAX_STEP_CHECKS,
      },
    };
    return { result: errorResult(body.error, pd), body };
  }
  // I1.2 (ADR 0097, part 8): CANON_ONLY_LINT, on the new text this write adds to current canon.
  const lint = await canonOnly(pd, tool, spec);
  if (lint.refuse) return { result: errorResult(lint.refuse.error, pd), body: lint.refuse };
  if (lint.warn) spec = { ...spec, head: { ...spec.head, canonOnly: lint.warn } };
  let r;
  try {
    r = await pd.engine.submit({
      kind: 'batch_ops',
      project: pd.project.id,
      steps: spec.steps,
      onError: 'stop',
      priority: 'P1',
      origin: mcpOrigin(mctx, tool),
      title: spec.title.slice(0, 300),
      ...(spec.holdLock ? { holdLock: spec.holdLock } : {}),
      ...(spec.holdDocument ? { holdDocument: spec.holdDocument } : {}),
      ...(spec.holdAlso ? { holdAlso: spec.holdAlso } : {}),
      ...(spec.holdMore ? { holdMore: spec.holdMore } : {}),
      ...(spec.pageScope ? { pageScope: spec.pageScope } : {}),
      ...(spec.holdDocuments && spec.holdDocuments.length > 0 ? { holdDocuments: spec.holdDocuments } : {}),
      ...(spec.lifecycle ? { lifecycle: spec.lifecycle } : {}),
      ...(spec.forceProposal === true ? { forceProposal: true } : {}),
      ...(spec.stagedPlacement ? { stagedPlacement: true } : {}),
      ...(spec.lastMajorRevision ? { lastMajorRevision: spec.lastMajorRevision } : {}),
      ...(spec.resumable ? { resumable: spec.resumable } : {}),
      ...(spec.waitFor ? { waitFor: spec.waitFor } : {}),
      ...(spec.holdAssets && spec.holdAssets.length > 0 ? { holdAssets: spec.holdAssets } : {}),
      internal: true,
      proposal: spec.proposal,
    });
  } catch (e) {
    const result = errorFromThrown(e, pd);
    return { result, body: { error: parseError(result) } };
  }
  if ('proposalId' in r) {
    const body = {
      ...spec.head,
      status: 'proposal_captured',
      proposalId: r.proposalId,
      ...(r.summary !== undefined ? { summary: r.summary } : {}),
      ...(r.canonical
        ? { requiresCanonicalApproval: true, reason: r.canonical.reason, hint: CANON_HINT }
        : r.proposedBecause
          ? reasonBody(r)
          : { hint: PROPOSAL_HINT }),
    };
    return { result: finish(pd, mctx, tool, body, spec.preview), body, proposalId: r.proposalId };
  }
  // Held (writes paused, read-only): it runs when they resume; say so at once rather than wait.
  const view =
    r.eta === null
      ? (pd.engine.queries.getJob(pd.project.id, r.jobId) ??
        (await pd.engine.wait(pd.project.id, r.jobId, 0)))
      : await pd.engine.wait(pd.project.id, r.jobId, WAIT_MS);
  const described = describeJob(pd, view, spec.labels, spec.head);
  // v3 F3c (ADR 0051): what the Last Major Revision rule decided (when it ran, else when it was planned).
  const lmr = lmrSaid(view) ?? r.lastMajorRevision;
  const out =
    lmr !== undefined && !described.error
      ? { ...described, body: { ...described.body, lastMajorRevision: lmr } }
      : described;
  return {
    result: out.error ? out.result : finish(pd, mctx, tool, out.body, spec.preview),
    body: out.body,
    jobId: view.id,
  };
}

/** v3 F3c: what a job's Last Major Revision decision said, from its result (undefined: none ran). */
export function lmrSaid(view: JobView): string | undefined {
  const v = (view.result as { lastMajorRevision?: unknown } | null | undefined)?.lastMajorRevision;
  return typeof v === 'string' ? v : undefined;
}

/**
 * v3 F7 (ADR 0070, G10): a job's "not as planned" warning in words that fit the evidence: "something else may have
 * edited" only when a page write's read-back shows another writer (`cause: concurrent_edit`); otherwise what differs,
 * and that LegendKeeper may have changed it on save.
 */
export function jobMismatchWarning(ver: unknown, jobId: string): string {
  const txt = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  const list = (Array.isArray(ver) ? ver : [ver]).filter(
    (v): v is Record<string, unknown> => typeof v === 'object' && v !== null,
  );
  const tail =
    'Verification did not retry any writes. The journal holds what each write changed ' +
    `(bridge_journal_lookup with jobId ${jobId}). Read the pages and check them.`;
  const mismatched = list.filter((v) => v.status === 'mismatch');
  if (mismatched.some((v) => v.cause === 'concurrent_edit'))
    return `written but not as planned: what was read back after the writes differs from the plan; something else may have edited at the same moment. ${tail}`;
  const firstOf = (v: Record<string, unknown>): Record<string, unknown> | undefined => {
    const d = Array.isArray(v.differences)
      ? (v.differences[0] as Record<string, unknown> | undefined)
      : undefined;
    if (d) return d;
    for (const t of Array.isArray(v.targets) ? (v.targets as Record<string, unknown>[]) : []) {
      const x = Array.isArray(t.differences)
        ? (t.differences[0] as Record<string, unknown> | undefined)
        : undefined;
      if (x) return { ...x, path: `${txt(t.label)} ${txt(x.path)}`.trim() };
    }
    return undefined;
  };
  const first = mismatched.map(firstOf).find((d) => d !== undefined);
  const what = first
    ? ` (${txt(first.path)}: planned ${JSON.stringify(first.expected)}, stored ${JSON.stringify(first.actual)})`
    : '';
  return `written but not as planned: what was read back after the writes differs from the plan in what the job wrote${what}; LegendKeeper may have changed it on save. ${tail}`;
}

/** The answer for a job as it stands now (also used to answer an `operation_id` repeat). */
export function describeJob(
  pd: ProjectDeps,
  view: JobView,
  labels: readonly string[],
  head: Record<string, unknown>,
): { readonly body: Record<string, unknown>; readonly result: McpToolResult; readonly error: boolean } {
  // v3 F2.1: a change with no LegendKeeper write answers in its own word (a chronology link: `linked`).
  const { writtenStatus, ...shown } = head;
  head = shown;
  if (view.status === 'succeeded') {
    const res = (view.result ?? {}) as { verified?: unknown; verification?: Record<string, unknown> };
    const verified = typeof res.verified === 'boolean' ? res.verified : null;
    const ver = res.verification ?? {};
    const art = (view.result ?? {}) as { artGroups?: unknown; withdrawn?: unknown; kept?: unknown };
    const body = {
      ...head,
      ...readBackPlacement(head, ver),
      status: typeof writtenStatus === 'string' ? writtenStatus : 'written',
      verified,
      jobId: view.id,
      // v3 F7d (ADR 0077, A4): an art set's per-group report, and what was withdrawn with why.
      ...(Array.isArray(art.artGroups) ? { artGroups: art.artGroups } : {}),
      ...(Array.isArray(art.withdrawn) && art.withdrawn.length > 0 ? { withdrawn: art.withdrawn } : {}),
      // R4 (A1-07): what the job kept against the plan because a page changed (a Core image the Art page lost), with why.
      ...(Array.isArray(art.kept) && art.kept.length > 0 ? { kept: art.kept } : {}),
      ...(factsVersions(ver) ?? {}),
      ...(verified === false
        ? {
            warning: jobMismatchWarning(ver, view.id),
            verification: ver,
          }
        : verified === null
          ? { verification: { status: ver.status, reason: ver.reason } }
          : {}),
    };
    return { body, result: render(body, pd), error: false };
  }
  if (view.status === 'failed' || view.status === 'cancelled') {
    const body = failedBody(pd, view, labels, head);
    return { body, result: errorResult(body as never, pd), error: true };
  }
  const body = {
    ...head,
    status: view.status === 'waiting_budget' ? 'waiting_budget' : 'queued',
    jobId: view.id,
    hint:
      'Accepted and NOT failed: it runs by itself, with every check made again when it runs. Never submit it again: ' +
      'follow it with bridge_job_status (wait_seconds waits for it).',
  };
  return { body, result: render(body, pd), error: false };
}

/** The create's original preview can name an anchor that LegendKeeper rejected. Show the read-back neighbours. */
function readBackPlacement(head: Record<string, unknown>, verification: Record<string, unknown>) {
  if (!Array.isArray(head.pages) || !Array.isArray(verification.targets)) return {};
  const places = new Map<string, NonNullable<TargetVerification['placement']>>();
  for (const target of verification.targets as TargetVerification[]) {
    if (target.placement) places.set(target.placement.resourceId, target.placement);
  }
  if (places.size === 0) return {};
  return {
    pages: (head.pages as Record<string, unknown>[]).map((page) => {
      const place = typeof page.id === 'string' ? places.get(page.id) : undefined;
      if (!place) return page;
      const revised = { ...page };
      delete revised.after;
      delete revised.before;
      if (place.after) revised.after = place.after;
      if (place.before) revised.before = place.before;
      return revised;
    }),
  };
}

/** The factsVersion of each page the verify step read back, by page name. */
function factsVersions(ver: Record<string, unknown>): Record<string, unknown> | null {
  const targets = Array.isArray(ver.targets) ? (ver.targets as Record<string, unknown>[]) : [];
  const out: Record<string, string> = {};
  for (const t of targets) {
    if (typeof t.factsVersion === 'string' && typeof t.label === 'string') out[t.label] = t.factsVersion;
  }
  return Object.keys(out).length > 0 ? { factsVersions: out } : null;
}

/**
 * A job that stopped: a conflict (nothing written), or what was written before it stopped and what was not, with the
 * journal entries. Never replayed.
 */
function failedBody(
  pd: ProjectDeps,
  view: JobView,
  labels: readonly string[],
  head: Record<string, unknown>,
): Record<string, unknown> {
  const err = (view.lastError ?? {}) as {
    code?: unknown;
    message?: unknown;
    differences?: unknown;
    reason?: unknown;
  };
  const why = typeof err.message === 'string' ? err.message : null;
  const steps = pd.engine.stepResults(pd.project.id, view.id) ?? [];
  // The bridge's own steps (its check, its record of a change that can be resumed, its read back) are not writes.
  const BRIDGE_STEPS = new Set(['check', 'verify', 'record', 'record complete']);
  const isWrite = (n: number) => {
    const l = labels[n - 1];
    return l !== undefined && !BRIDGE_STEPS.has(l);
  };
  // A change with a record (chronology, lifecycle) is finished by repeating the same request: only what is left is done.
  const resumable = labels.includes('record');
  const written = steps
    .filter((s) => s.status === 'succeeded' && isWrite(s.stepNo))
    .map((s) => labels[s.stepNo - 1]!);
  // CR-2026-11 (CR-07): a write whose answer was lost, and whose check could not tell, may have been made: never listed
  // as not written.
  const uncertain = steps
    .filter((s) => s.status === 'uncertain' && isWrite(s.stepNo))
    .map((s) => labels[s.stepNo - 1]!);
  const notWritten = steps
    .filter((s) => s.status !== 'succeeded' && s.status !== 'uncertain' && isWrite(s.stepNo))
    .map((s) => labels[s.stepNo - 1]!);
  const journal = pd.engine.queries
    .journalLookup(pd.project.id, { jobId: view.id, includePreImage: false, limit: 200 })
    .map((e) => ({ id: e.id, op: e.opId, target: e.targetId, outcome: e.outcome }));
  const code = typeof err.code === 'string' ? err.code : 'JOB_FAILED';
  if (uncertain.length > 0) {
    return {
      code: 'OUTCOME_UNKNOWN',
      message:
        `Not known whether ${uncertain.join('; ')} ${uncertain.length === 1 ? 'was' : 'were'} written: LegendKeeper's answer ` +
        `was lost and the read that should have told failed too (${why ?? view.status}). ` +
        (written.length > 0 ? `Written: ${written.join('; ')}. ` : '') +
        `Not written: ${notWritten.join('; ') || 'nothing else'}. Nothing was retried, and nothing will be.`,
      jobId: view.id,
      written,
      uncertain,
      notWritten,
      journal,
      hint:
        `Read the pages to see what they hold before doing anything else; do not repeat this request. ` +
        `bridge_journal_lookup with jobId ${view.id} shows each write (an unknown one has the outcome "unknown").`,
      ...head,
    };
  }
  if (written.length === 0) {
    return {
      code,
      message:
        code === 'VERSION_CONFLICT'
          ? `${why ?? 'Something changed since it was planned.'}`
          : `Nothing was written: ${why ?? `the job ended ${view.status}`}`,
      ...(Array.isArray(err.differences) ? { differences: err.differences } : {}),
      jobId: view.id,
      written: [],
      notWritten,
      ...(code === 'VERSION_CONFLICT'
        ? { hint: 'Nothing was written. Read the pages again and make a new request on what they hold now.' }
        : {}),
      ...head,
    };
  }
  return {
    code: 'WRITTEN_IN_PART',
    message:
      `Written in part: ${written.join('; ')}; then the job stopped (${why ?? view.status}). ` +
      `Not written: ${notWritten.join('; ') || 'nothing else'}. Nothing was retried, and nothing will be.`,
    jobId: view.id,
    written,
    notWritten,
    journal,
    hint: resumable
      ? `Read the pages before doing anything else. Then repeat this same request to finish it: it resumes from what is ` +
        `there now and writes only what is left. bridge_journal_lookup with jobId ${view.id} shows each write.`
      : `Read the pages before doing anything else. Do not repeat this request: make a new, smaller one for what was not ` +
        `written. bridge_journal_lookup with jobId ${view.id} shows each write.`,
    ...head,
  };
}

function parseError(r: McpToolResult): unknown {
  const first = r.content[0];
  if (!first || first.type !== 'text') return null;
  try {
    return (JSON.parse(first.text.split('\n')[0]!) as { error?: unknown }).error ?? null;
  } catch {
    return null;
  }
}

/**
 * I1.2 (ADR 0097, part 8): CANON_ONLY_LINT on the new text a write adds to current canon (headings and phrases of design
 * history, legacy era dates). `refuse`: the error body to return (nothing written or proposed); `warn`: what the result
 * carries as `canonOnly`. A failing lint never stops a write.
 */
export async function canonOnly(
  pd: ProjectDeps,
  tool: string,
  spec: Parameters<NonNullable<NonNullable<ProjectDeps['services']>['canonLint']>>[2],
): Promise<{ refuse?: { error: ToolErrorBody }; warn?: Record<string, unknown> }> {
  let lint: Awaited<ReturnType<NonNullable<NonNullable<ProjectDeps['services']>['canonLint']>>>;
  try {
    lint = (await pd.services?.canonLint?.(pd.project.id, tool, spec)) ?? null;
  } catch {
    lint = null;
  }
  if (lint?.mode === 'refuse')
    return {
      refuse: {
        error: {
          code: 'CANON_ONLY',
          message: `${tool}: this write would add design history to current canon (CANON_ONLY_LINT is refuse). Nothing was written or proposed. Write the setting as it stands; design history belongs in the Legacy Canon Archive (get_bridge_guide section "Current canon only").`,
          findings: lint.findings,
        },
      },
    };
  if (lint?.mode === 'warn')
    return {
      warn: {
        warning:
          'This write adds what reads as design history to current canon (CANON_ONLY_LINT). Current canon states the setting as it stands: move such text to the Legacy Canon Archive, or rewrite it (get_bridge_guide section "Current canon only").',
        findings: lint.findings,
      },
    };
  return {};
}
