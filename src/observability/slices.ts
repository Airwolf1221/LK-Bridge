/**
 * R4 B12 (review finding A8-01): a long synchronous pass gives the event loop a turn.
 *
 * The bridge serves every request, MCP call and scheduled task on one event loop. A whole-repository pass (the nightly
 * audit's checks over 1,500 pages, the consistency check over every character) that runs to its end in one stretch
 * holds them all: a request made meanwhile waits for the stretch, and the watchdog (EVENT_LOOP_LAG_WARN_MS) logs a block.
 * A pass written as **steps** (a generator that `yield`s where it may stop, typically once a page) is run by
 * {@link runSliced}, which gives the loop a turn whenever {@link SLICE_MS} has passed since the last one; the same steps
 * run without a turn through {@link drain} (a test, a pass over one page). A pass that is already `async` keeps a
 * {@link Slicer} and calls `await slicer.maybe()` in its loop.
 *
 * Never inside a database transaction or an open statement iterator: a turn lets other code use the connection.
 */
import { performance } from 'node:perf_hooks';

/** The longest a pass runs before it gives the event loop a turn (ms). */
export const SLICE_MS = 20;

/** Gives the event loop a turn: the timers, the I/O and the requests waiting run before the pass goes on. */
export const yieldToLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A pass's clock: a turn is due once `sliceMs` has passed since the last one. */
export class Slicer {
  private at = performance.now();
  /** How many turns the pass gave (for the measurements). */
  turns = 0;

  constructor(private readonly sliceMs: number = SLICE_MS) {}

  due(): boolean {
    return performance.now() - this.at >= this.sliceMs;
  }

  /** Gives the loop a turn now, and starts the next slice. */
  async turn(): Promise<void> {
    await yieldToLoop();
    this.turns++;
    this.at = performance.now();
  }

  /** Gives the loop a turn when one is due. */
  async maybe(): Promise<void> {
    if (this.due()) await this.turn();
  }
}

/** A long pass as steps: it `yield`s where the loop may be given a turn, and returns its result. */
export type Steps<T> = Generator<void, T, void>;

/** Runs the steps to their end without a turn. */
export function drain<T>(steps: Steps<T>): T {
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

/** Runs the steps, giving the event loop a turn whenever a slice has passed. */
export async function runSliced<T>(steps: Steps<T>, slicer: Slicer = new Slicer()): Promise<T> {
  let r = steps.next();
  while (!r.done) {
    if (slicer.due()) await slicer.turn();
    r = steps.next();
  }
  return r.value;
}
