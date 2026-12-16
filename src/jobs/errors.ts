/**
 * Typed errors of the job engine. `engine.run`, `engine.submit` and the controls throw only `JobsError`
 * subclasses, so callers (MCP tools, the admin API) can branch on `code`. Failures from LegendKeeper itself arrive
 * as `LkOperationError`, which carries the governor's `BridgeLkError` as `lk` (and as `cause`).
 */
import type { BridgeLkError } from '../lk/errors.js';
import type { BudgetTierId } from '../lk/governor/groups.js';

export type JobsErrorCode =
  | 'UNKNOWN_OPERATION'
  | 'INVALID_PARAMS'
  | 'POLICY_DENIED'
  | 'READ_ONLY'
  | 'MEMBER_ADMIN_DISABLED'
  | 'CASCADE_CONFIRM_REQUIRED'
  | 'TEMPLATES_DESTINATION'
  | 'DRAINING'
  /** CR-2026-11-R3 (fix A): the bridge is stopping for a restart and accepts no new work. */
  | 'BRIDGE_RESTARTING'
  | 'UNSUPPORTED_BLOCK_LOSS'
  | 'VERSION_CONFLICT'
  | 'UNCERTAIN_OUTCOME'
  | 'LK_ERROR'
  | 'BUDGET_EXHAUSTED'
  | 'JOB_NOT_FOUND'
  | 'INVALID_CONTROL'
  | 'CANCELLED'
  | 'UNKNOWN_PROJECT'
  | 'PROJECT_UNAVAILABLE'
  | 'CANONICAL_APPROVAL_REQUIRED'
  /** v2 D3 (ADR 0041): an asset delete refused because its bytes could not be kept first. */
  | 'ASSET_BYTES_NOT_KEPT'
  /** v3 F7c (ADR 0075): a step bound to an archive entry whose staged image does not exist yet. */
  | 'ARCHIVE_ENTRY_NOT_STAGED'
  /** v3 F12 (ADR 0081, D3): a page or document delete refused because its restorable copy could not be taken. */
  | 'DELETE_COPY_FAILED'
  | 'BRIDGE_ERROR';

export interface JobRef {
  readonly jobId?: string | undefined;
  readonly stepNo?: number | undefined;
}

export class JobsError extends Error {
  override readonly name: string = 'JobsError';
  readonly code: JobsErrorCode;
  /** The job that recorded the work, when one exists (writes always; inline reads never). */
  readonly jobId: string | undefined;
  readonly stepNo: number | undefined;

  constructor(code: JobsErrorCode, message: string, ref: JobRef = {}, options?: { cause?: unknown }) {
    super(message, options);
    this.code = code;
    this.jobId = ref.jobId;
    this.stepNo = ref.stepNo;
  }

  /** Plain JSON for the steps table, the error table and MCP results. */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      jobId: this.jobId,
      stepNo: this.stepNo,
    };
  }
}

export class UnknownOperationError extends JobsError {
  override readonly name = 'UnknownOperationError';
  constructor(readonly opId: string) {
    super('UNKNOWN_OPERATION', `Unknown LegendKeeper operation: ${opId}`);
  }
  override toJSON() {
    return { ...super.toJSON(), opId: this.opId };
  }
}

export interface ParamIssue {
  readonly path: string;
  readonly message: string;
}

export class InvalidParamsError extends JobsError {
  override readonly name = 'InvalidParamsError';
  constructor(
    readonly opId: string,
    readonly issues: readonly ParamIssue[],
    message?: string,
  ) {
    super(
      'INVALID_PARAMS',
      message ??
        `Invalid params for ${opId}: ${issues
          .slice(0, 5)
          .map((i) => `${i.path || '(root)'}: ${i.message}`)
          .join('; ')}`,
    );
  }
  override toJSON() {
    return { ...super.toJSON(), opId: this.opId, issues: this.issues };
  }
}

/** The policy gate refused the call (or asked for approval and no proposal sink is configured). Nothing was queued. */
export class PolicyDeniedError extends JobsError {
  override readonly name = 'PolicyDeniedError';
  constructor(
    readonly opId: string,
    readonly reason: string,
    readonly principalId: string,
    /** For batch_ops: the index of the step the gate refused. */
    readonly stepIndex?: number,
  ) {
    super(
      'POLICY_DENIED',
      `${opId}${stepIndex !== undefined ? ` (step ${stepIndex + 1})` : ''} is not allowed for ${principalId}: ${reason}`,
    );
  }
  override toJSON() {
    return {
      ...super.toJSON(),
      opId: this.opId,
      reason: this.reason,
      principalId: this.principalId,
      ...(this.stepIndex !== undefined ? { stepIndex: this.stepIndex } : {}),
    };
  }
}

export class ReadOnlyError extends JobsError {
  override readonly name = 'ReadOnlyError';
  /** v2 A1: set when the refusal comes from the project's own read-only flag rather than the bridge-wide one. */
  readonly project: string | undefined;
  constructor(
    readonly opId: string,
    project?: { readonly name: string; readonly projectOnly: boolean },
  ) {
    super(
      'READ_ONLY',
      project?.projectOnly
        ? `Project "${project.name}" is read-only; ${opId} writes and was refused`
        : `The bridge is in read-only mode; ${opId} writes and was refused`,
    );
    this.project = project?.projectOnly ? project.name : undefined;
  }
  override toJSON() {
    return { ...super.toJSON(), opId: this.opId, ...(this.project ? { project: this.project } : {}) };
  }
}

/** v2 A1: a project id the bridge does not know (the engine is only ever given ids; tools resolve names first). */
export class UnknownProjectError extends JobsError {
  override readonly name = 'UnknownProjectError';
  constructor(readonly project: string) {
    super('UNKNOWN_PROJECT', `There is no project ${project} on this bridge`);
  }
  override toJSON() {
    return { ...super.toJSON(), project: this.project };
  }
}

/**
 * v2 A1: the project exists but is not served now (its key was refused or belongs to another project, or LegendKeeper
 * could not be asked at start-up). Nothing was queued or sent.
 */
export class ProjectUnavailableError extends JobsError {
  override readonly name = 'ProjectUnavailableError';
  constructor(
    readonly project: string,
    readonly reason: string,
  ) {
    super('PROJECT_UNAVAILABLE', reason);
  }
  override toJSON() {
    return { ...super.toJSON(), project: this.project };
  }
}

export class MemberAdminDisabledError extends JobsError {
  override readonly name = 'MemberAdminDisabledError';
  constructor(readonly opId: string) {
    super(
      'MEMBER_ADMIN_DISABLED',
      `${opId} changes project members or invites and is disabled (set LK_ALLOW_MEMBER_ADMIN=true to allow it)`,
    );
  }
  override toJSON() {
    return { ...super.toJSON(), opId: this.opId };
  }
}

/**
 * W18 (the write-scope rehearsal, 17 November 2026): LegendKeeper accepts a move to the reserved parent `templates`, and
 * the page then reads with parentId "templates": out of the repository, among the templates. Only the bridge keeps
 * pages in the repository, so it refuses that destination for every caller, at every scope, before anything is queued.
 */
export class TemplatesDestinationError extends JobsError {
  override readonly name = 'TemplatesDestinationError';
  constructor(readonly opId: string) {
    super(
      'TEMPLATES_DESTINATION',
      `${opId} to the parent "templates" is refused: it takes the page out of the repository and makes it a template. Templates are made with saveResourceAsTemplate, by the owner. Nothing was done.`,
    );
  }
  override toJSON() {
    return { ...super.toJSON(), opId: this.opId };
  }
}

export class CascadeConfirmationRequiredError extends JobsError {
  override readonly name = 'CascadeConfirmationRequiredError';
  constructor(readonly opId: string) {
    super(
      'CASCADE_CONFIRM_REQUIRED',
      `${opId} with cascade=true deletes every descendant; pass confirm: "cascade" to proceed`,
    );
  }
  override toJSON() {
    return { ...super.toJSON(), opId: this.opId };
  }
}

export class DrainingError extends JobsError {
  override readonly name = 'DrainingError';
  /**
   * CR-2026-11-R3 (fix A): `restarting` when the bridge is stopping (SIGTERM, a deploy): the code is then
   * `BRIDGE_RESTARTING` and the message says to try again once it is back.
   */
  constructor(restarting = false) {
    super(
      restarting ? 'BRIDGE_RESTARTING' : 'DRAINING',
      restarting
        ? 'The bridge is restarting and accepts no new work until it is back, in about a minute. Nothing was written: ' +
            'make the same call again then. Work already accepted (jobs, proposals) is kept and continues by itself.'
        : 'The bridge is draining (finishing running jobs before a restart) and accepts no new jobs',
    );
  }
}

/** PLAN §4 rule 2: the write would delete `unsupported` blocks that the block model cannot express. */
export class UnsupportedBlockLossError extends JobsError {
  override readonly name = 'UnsupportedBlockLossError';
  constructor(
    readonly opId: string,
    readonly blockIds: readonly string[],
    ref: JobRef = {},
  ) {
    super(
      'UNSUPPORTED_BLOCK_LOSS',
      `${opId} would delete ${blockIds.length} unsupported block(s) (${blockIds.slice(0, 10).join(', ')}${
        blockIds.length > 10 ? ', …' : ''
      }). Echo them back by id ({ kind: "unsupported", id }), or pass allowUnsupportedLoss: true to delete them.${
        blockIds.some((id) => id.startsWith('(no id)'))
          ? ' Blocks without an id cannot be echoed: run assignBlockIds on the document first.'
          : ''
      }`,
      ref,
    );
  }
  override toJSON() {
    return { ...super.toJSON(), opId: this.opId, blockIds: this.blockIds };
  }
}

/** PLAN §4 rule 1: the entity changed since the version the write was based on. Never retried blindly. */
export class VersionConflictError extends JobsError {
  override readonly name = 'VersionConflictError';
  constructor(
    readonly opId: string,
    readonly sentVersion: string | null,
    readonly currentVersion: string | null,
    ref: JobRef = {},
    cause?: unknown,
  ) {
    super(
      'VERSION_CONFLICT',
      `${opId}: the entity changed since version ${sentVersion ?? '(unknown)'}${
        currentVersion ? ` (now ${currentVersion})` : ''
      }. Re-read it, reapply your change and send the new version.`,
      ref,
      cause === undefined ? undefined : { cause },
    );
  }
  override toJSON() {
    return {
      ...super.toJSON(),
      opId: this.opId,
      sentVersion: this.sentVersion,
      currentVersion: this.currentVersion,
    };
  }
}

/**
 * v2 C2a (ADR 0032): the state a multi-step write was planned on changed before it was written: the bridge's own
 * compare-and-swap inside the lock (`bridge.expect`, or `expectCurrent` on an unversioned write). Nothing was sent.
 * A `VersionConflictError`, so every caller that handles conflicts handles it.
 */
export class StateConflictError extends VersionConflictError {
  override readonly name = 'VersionConflictError';
  constructor(
    opId: string,
    readonly label: string,
    readonly differences: readonly { path: string; expected: unknown; actual: unknown }[],
    sentVersion: string | null,
    currentVersion: string | null,
    ref: JobRef = {},
  ) {
    super(opId, sentVersion, currentVersion, ref);
    this.message =
      `${label} changed since the write was planned (${differences.length} difference(s)` +
      `${differences[0] ? `, first at ${differences[0].path}` : ''}); nothing was written. Read it again and redo the change.`;
  }
  override toJSON() {
    return {
      ...super.toJSON(),
      reason: 'changed_since_planned',
      label: this.label,
      differences: this.differences.slice(0, 20),
    };
  }
}

/**
 * v3 F3a (ADR 0050): a registered check inside the job refused the work with a typed reason (for example
 * `CHARACTER_EXISTS`: the character a package would create appeared after it was planned). Nothing was written. A
 * `VersionConflictError` underneath, so the engine, the proposals and the tools treat it as a conflict (never retried,
 * an approved proposal ends conflicted); its JSON carries the refusal's own code, message and details.
 */
export class CheckRefusedError extends VersionConflictError {
  override readonly name = 'VersionConflictError';
  constructor(
    opId: string,
    readonly refusal: string,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
    ref: JobRef = {},
  ) {
    super(opId, null, null, ref);
    this.message = message;
  }
  override toJSON() {
    return {
      ...super.toJSON(),
      ...this.details,
      code: this.refusal,
      message: this.message,
      reason: 'refused_in_lock',
    };
  }
}

/**
 * v2 C2a (ADR 0032): a write would make a protected canonical change (for example set a page's Status to
 * Authoritative) and the work does not carry the owner's canonical approval. Nothing was sent.
 */
export class CanonicalApprovalRequiredError extends JobsError {
  override readonly name = 'CanonicalApprovalRequiredError';
  constructor(
    readonly opId: string,
    readonly reason: string,
    readonly changes: readonly unknown[],
    ref: JobRef = {},
  ) {
    super(
      'CANONICAL_APPROVAL_REQUIRED',
      `${opId}: ${reason}. Only the owner's "Approve and accept as canon" can make this change; nothing was written.`,
      ref,
    );
  }
  override toJSON() {
    return { ...super.toJSON(), opId: this.opId, reason: this.reason, changes: this.changes };
  }
}

/** The outcome of a sent write could not be established without risking a duplicate. */
export class UncertainOutcomeError extends JobsError {
  override readonly name = 'UncertainOutcomeError';
  constructor(
    readonly opId: string,
    readonly reason: string,
    ref: JobRef = {},
  ) {
    super('UNCERTAIN_OUTCOME', `${opId}: outcome uncertain: ${reason}`, ref);
  }
  override toJSON() {
    return { ...super.toJSON(), opId: this.opId, reason: this.reason, uncertain: true };
  }
}

/** LegendKeeper (or the governor) refused or failed the call. `lk` is the governor's error. */
export class LkOperationError extends JobsError {
  override readonly name = 'LkOperationError';
  readonly lk: BridgeLkError;
  constructor(lk: BridgeLkError, ref: JobRef = {}) {
    super('LK_ERROR', lk.message, ref, { cause: lk });
    this.lk = lk;
  }
  get status() {
    return this.lk.status;
  }
  get lkCode() {
    return this.lk.code;
  }
  get requestId() {
    return this.lk.requestId;
  }
  get classification() {
    return this.lk.classification;
  }
  get retryable() {
    return this.lk.retryable;
  }
  override toJSON() {
    return { ...super.toJSON(), lk: this.lk.toJSON() };
  }
}

/** An inline read could not run before `retryAtMs` (writes park as `waiting_budget` jobs instead). */
export class BudgetExhaustedError extends JobsError {
  override readonly name = 'BudgetExhaustedError';
  constructor(
    readonly opId: string,
    readonly tier: BudgetTierId,
    readonly retryAtMs: number,
    cause?: unknown,
  ) {
    // v3 F9 amendment 1 (ADR 0074): the governor's account of the wait (tier, floor, when it frees), when it gave one.
    const waiting = (cause as { wait?: { text?: unknown } } | undefined)?.wait?.text;
    super(
      'BUDGET_EXHAUSTED',
      `Rate budget exhausted (${tier})${typeof waiting === 'string' ? `: ${waiting}` : ''}; retry at ${new Date(retryAtMs).toISOString()}`,
      {},
      cause === undefined ? undefined : { cause },
    );
    this.waiting = typeof waiting === 'string' ? waiting : null;
  }
  /** v3 F9 amendment 1: what held the call, in words, or null. */
  readonly waiting: string | null;
  override toJSON() {
    return {
      ...super.toJSON(),
      opId: this.opId,
      tier: this.tier,
      retryAtMs: this.retryAtMs,
      ...(this.waiting ? { waiting: this.waiting } : {}),
    };
  }
}

export class JobNotFoundError extends JobsError {
  override readonly name = 'JobNotFoundError';
  /** `archived` (OPS4, ADR 0136): the sentence saying the job went into the LegendKeeper-era archive, and where. */
  constructor(jobId: string, archived?: string | null) {
    super('JOB_NOT_FOUND', archived ? `No job ${jobId}. ${archived}` : `No job ${jobId}`, { jobId });
  }
}

export class InvalidControlError extends JobsError {
  override readonly name = 'InvalidControlError';
  constructor(message: string, ref: JobRef = {}) {
    super('INVALID_CONTROL', message, ref);
  }
}

export class CancelledError extends JobsError {
  override readonly name = 'CancelledError';
  constructor(ref: JobRef = {}) {
    super('CANCELLED', 'Cancelled', ref);
  }
}

/** Serialises any error for storage (steps.error, jobs.last_error). */
export function errorToJson(error: unknown): Record<string, unknown> {
  if (error instanceof JobsError) return error.toJSON();
  if (error && typeof error === 'object' && 'toJSON' in error && typeof error.toJSON === 'function') {
    return (error as { toJSON(): Record<string, unknown> }).toJSON();
  }
  if (error instanceof Error) return { name: error.name, code: 'BRIDGE_ERROR', message: error.message };
  return { name: 'Error', code: 'BRIDGE_ERROR', message: String(error) };
}
