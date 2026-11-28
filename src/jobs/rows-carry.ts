/**
 * R4 B14 (ADR 0081's deferred pre-image cost): the rows of a sidebar property a job has just read, carried to its next
 * row writes as their pre-images.
 *
 * Since v3 F12 every sidebar row update keeps a pre-image for Revert, so the engine reads the property's rows before
 * each one, inside the job's lock: a page's seventeen rows, written one request each and chained on each other's
 * versions, cost seventeen reads of the same rows; the Last Major Revision row write read the rows its `bridge.lmr`
 * decision had just read. One read now serves them: what a job read of a property's rows (its check's read, a row
 * write's own, the decision's) stands as the pre-image of each later row write to a row it has not written since, as
 * long as the job sends nothing else to that page in between.
 *
 * Why the carried row is the row's state before the write: the carried write sends an If-Match (the version its
 * decision read, or the previous row write's new version). LegendKeeper accepts it only while the property's rows are
 * as the job left them, and the job's only writes since the read were to other rows of the same property. A write
 * without a version (nothing to chain from) reads as before.
 *
 * In memory only: after a restart a resumed job reads, as it always did. Bounded (the newest jobs).
 */
import { requireOperation } from '../lk/registry.js';
import type { OpParams, StepOptions } from './types.js';
import { opMeta } from './op-meta.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The ops that write one row of a sidebar property (the others to a page drop what was read of it). */
const ROW_WRITE = 'updatePropertyRow';

export class RowsCarry {
  /** job → `resourceId|propertyId` → the property's rows as read, by row id (a row written since is gone). */
  private readonly jobs = new Map<string, Map<string, Map<string, unknown>>>();

  constructor(private readonly maxJobs = 64) {}

  /** What a read of `listPropertyRows` gave, inside the job. */
  read(jobId: string, resourceId: string, propertyId: string, body: unknown): void {
    const data = isObj(body) && Array.isArray(body.data) ? body.data : null;
    if (!data) return;
    const rows = new Map<string, unknown>();
    for (const r of data) if (isObj(r) && typeof r.id === 'string') rows.set(r.id, r);
    let job = this.jobs.get(jobId);
    if (job) this.jobs.delete(jobId);
    else job = new Map();
    this.jobs.set(jobId, job);
    job.set(`${resourceId}|${propertyId}`, rows);
    while (this.jobs.size > this.maxJobs) this.jobs.delete(this.jobs.keys().next().value!);
  }

  /** The row's pre-image, when the job read its property's rows and has not written the row (or the page) since. */
  preImage(jobId: string, resourceId: string, propertyId: string, rowId: string): unknown {
    return this.jobs.get(jobId)?.get(`${resourceId}|${propertyId}`)?.get(rowId);
  }

  /**
   * A write the job is about to send: a row write takes that row out of what was read of its property; any other write
   * to the page takes out everything read of it (a property's version, its rows, may move with it).
   */
  wrote(jobId: string, operationId: string, path: Readonly<Record<string, string>> | undefined): void {
    const job = this.jobs.get(jobId);
    const resourceId = path?.resourceId;
    if (!job || resourceId === undefined) return;
    if (operationId === ROW_WRITE && path?.propertyId !== undefined && path.rowId !== undefined) {
      job.get(`${resourceId}|${path.propertyId}`)?.delete(path.rowId);
      return;
    }
    for (const k of [...job.keys()]) if (k.startsWith(`${resourceId}|`)) job.delete(k);
  }
}

// ============================================================================================ planned reads

/** A planned step, as an estimate sees it. */
export interface PlannedStep {
  readonly op: string;
  readonly params?: OpParams | undefined;
  readonly options?: StepOptions | undefined;
}

/**
 * R4 B14: for each planned step, the reads the engine makes for it, by the step executor's own rule: a write whose op
 * has a reader reads before it sends when it is guarded, versioned with no If-Match given or bound, asked to read first,
 * or keeps a pre-image the tool did not give and no carried read holds (see {@link RowsCarry}); a page write asked to
 * read its blocks back reads once more after. Bridge steps and reads are 0 here (the estimates count their reads
 * themselves). The engine's estimate and the split's preview share it, so the reads they quote are the reads made.
 */
export function writeReads(steps: readonly PlannedStep[]): number[] {
  // What the job will have read of each property's rows, by `resourceId|propertyId` (row ids written since removed).
  const carried = new Map<string, Set<string> | 'all'>();
  const drop = (
    resourceId: string | undefined,
    op: string,
    path: Readonly<Record<string, string>> | undefined,
  ) => {
    if (resourceId === undefined) return;
    if (op === ROW_WRITE && path?.propertyId !== undefined && path.rowId !== undefined) {
      const c = carried.get(`${resourceId}|${path.propertyId}`);
      if (c === 'all') carried.set(`${resourceId}|${path.propertyId}`, new Set([path.rowId]));
      else c?.add(path.rowId);
      return;
    }
    for (const k of [...carried.keys()]) if (k.startsWith(`${resourceId}|`)) carried.delete(k);
  };
  const holds = (resourceId: string, propertyId: string, rowId: string) => {
    const c = carried.get(`${resourceId}|${propertyId}`);
    return c === 'all' || (c !== undefined && !c.has(rowId));
  };
  const out: number[] = [];
  // The Last Major Revision decisions (by step number) that read the rows of the row their write sets.
  const decidedOnRead = new Set<number>();
  for (const [i, s] of steps.entries()) {
    const path = s.params?.path;
    if (s.op === 'bridge.lmr') {
      // The decision reads the page's rows (by one or two reads) unless it chains on an earlier row write.
      const b = (s.params?.body ?? {}) as { resourceId?: unknown; propertyId?: unknown; chainFrom?: unknown };
      if (b.chainFrom === undefined) decidedOnRead.add(i + 1);
      if (b.chainFrom === undefined && typeof b.resourceId === 'string' && typeof b.propertyId === 'string')
        carried.set(`${b.resourceId}|${b.propertyId}`, 'all');
      out.push(0);
      continue;
    }
    if (s.op === 'bridge.expect') {
      // A check of a property's rows reads them: the job's next row writes to it take their pre-images from that read.
      const checks = ((s.params?.body ?? {}) as { checks?: unknown }).checks;
      for (const c of Array.isArray(checks) ? (checks as Record<string, unknown>[]) : [])
        if (
          c?.kind === 'propertyRows' &&
          typeof c.resourceId === 'string' &&
          typeof c.propertyId === 'string'
        )
          carried.set(`${c.resourceId}|${c.propertyId}`, 'all');
      out.push(0);
      continue;
    }
    if (s.op.startsWith('bridge.')) {
      out.push(0);
      continue;
    }
    let def;
    try {
      def = requireOperation(s.op);
    } catch {
      out.push(0);
      continue;
    }
    // A read is the caller's to count; it changes nothing.
    if (def.kind === 'read') {
      out.push(0);
      continue;
    }
    const meta = opMeta(s.op);
    if (meta.reader === undefined) {
      out.push(0);
      drop(path?.resourceId, s.op, path);
      continue;
    }
    const o = s.options ?? {};
    const version = s.params?.ifMatch !== undefined || o.ifMatchFrom !== undefined;
    const rowCarried =
      s.op === ROW_WRITE &&
      version &&
      // A Last Major Revision write's row is the one its decision read (its path is bound when the decision runs).
      ((o.decisionFrom !== undefined && decidedOnRead.has(o.decisionFrom.step)) ||
        (path?.resourceId !== undefined &&
          path.propertyId !== undefined &&
          path.rowId !== undefined &&
          holds(path.resourceId, path.propertyId, path.rowId)));
    // The step executor's rule (src/jobs/step-exec.ts, `needRead`), for a step not yet journalled.
    const reads =
      o.readBefore === true ||
      (def.versioned && !version) ||
      meta.guard !== undefined ||
      (o.expectCurrent !== undefined && !version) ||
      (meta.journal === 'pre-image' && o.journalPreImage === undefined && !rowCarried)
        ? 1
        : 0;
    // A page write asked to read its blocks back reads them once more after sending (src/jobs/step-exec.ts verifyWrite).
    out.push(reads + (o.verifyAfterWrite === true && s.op === 'replaceDocumentBlocks' ? 1 : 0));
    // A row write's own read is carried to the next ones.
    if (
      reads === 1 &&
      meta.reader === 'propertyRows' &&
      path?.resourceId !== undefined &&
      path.propertyId !== undefined
    )
      carried.set(`${path.resourceId}|${path.propertyId}`, 'all');
    drop(path?.resourceId, s.op, path);
  }
  return out;
}
