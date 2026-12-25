/**
 * PERF-5 (issue #398; ADR 0144, amendment of 25 December 2026): how a pass that runs after the bridge is listening writes
 * many records without stopping it answering.
 *
 * A revision is one synchronous transaction: while it applies, nothing else runs, `/healthz` included. On the deploy of
 * 25 December the once-only pass `event-titles-undated` wrote 1,577 renames as one revision; it held the event loop for
 * 62 s, `/healthz` went unanswered, and the deploy reported failure although the release was running. So a pass that
 * runs after `app.listen` (reads in steps with {@link runSliced}, then writes) writes through {@link writeInSlices}:
 *
 * - its operations go in several revisions, each signed and summarised as the pass's, each on Review with Revert;
 * - each revision is sized from the last one's time to take about {@link SLICE_TARGET_MS}, never more than twice the last
 *   one's operations, so no single turn of the loop comes near {@link SLICE_LIMIT_MS};
 * - the loop is given a turn between revisions, so requests made meanwhile are answered;
 * - it stops between revisions when the wiki is detached (`alive`), keeping the revisions already applied: each is whole,
 *   and the pass, not yet recorded, finds only what is left at the next start.
 *
 * Passes in `UPGRADES` (src/wiki/upgrades.ts) run before the server listens, and stay bounded by their own budgets
 * (`test/wiki/perf/startup.perf.ts`).
 */
import { performance } from 'node:perf_hooks';
import { yieldToLoop } from '../observability/slices.js';
import type { WikiService } from './service.js';

/** What one revision of a sliced write aims to take (ms). */
export const SLICE_TARGET_MS = 80;
/** What no turn of the loop given to a sliced write may take (ms): the standing rule for the wiki. */
export const SLICE_LIMIT_MS = 200;
/** The operations in the first revision, before any has been timed. */
export const FIRST_SLICE = 10;

export interface SlicedWriteOptions {
  /** False once the wiki has been detached: the write stops between revisions. */
  readonly alive?: () => boolean;
  /** The operations in the first revision (default {@link FIRST_SLICE}). */
  readonly first?: number;
  /** The time each revision aims at (default {@link SLICE_TARGET_MS}). */
  readonly targetMs?: number;
}

export interface SlicedWrite {
  /** The revisions applied, in order. */
  readonly revisions: readonly string[];
  /** The operations written (all of them unless `stopped`). */
  readonly written: number;
  /** The wiki was detached before every operation was written. */
  readonly stopped: boolean;
  /** The time spent applying, summed over the revisions (ms, whole). */
  readonly writeMs: number;
  /** The longest single revision (ms, whole): the longest the loop was held. */
  readonly longestMs: number;
}

/**
 * Writes `ops` to the wiki `slug` as several revisions by `author`, each summarised as `summary(part)` (part counts from
 * 1), giving the loop a turn between them. Operations are applied in the order given, never split from one another
 * within an operation, so a pass whose operations depend on earlier ones still holds.
 */
export async function writeInSlices(
  svc: WikiService,
  slug: string,
  author: string,
  summary: (part: number) => string,
  ops: readonly unknown[],
  o: SlicedWriteOptions = {},
): Promise<SlicedWrite> {
  const alive = o.alive ?? (() => true);
  const target = o.targetMs ?? SLICE_TARGET_MS;
  const revisions: string[] = [];
  let size = Math.max(1, o.first ?? FIRST_SLICE);
  let at = 0;
  let writeMs = 0;
  let longestMs = 0;
  while (at < ops.length) {
    if (revisions.length) {
      await yieldToLoop();
      if (!alive() || !svc.db.open) break;
    }
    const slice = ops.slice(at, at + size);
    const t = performance.now();
    const r = svc.edit(slug, { author, summary: summary(revisions.length + 1) }, slice);
    const ms = performance.now() - t;
    revisions.push(r.revision);
    at += slice.length;
    writeMs += ms;
    longestMs = Math.max(longestMs, ms);
    // The next revision sized to the target from this one's pace: at most twice as many, at least one.
    const perOp = ms / slice.length;
    size = Math.max(1, Math.min(slice.length * 2, Math.floor(target / Math.max(perOp, 0.001))));
  }
  return {
    revisions,
    written: at,
    stopped: at < ops.length,
    writeMs: Math.round(writeMs),
    longestMs: Math.round(longestMs),
  };
}
