/**
 * R4 B18: what one configuration adds to a run, measured so the load other processes put on the machine does not decide
 * it. The rule (F6c's and F6d's 10%) is the caller's, unchanged.
 *
 * - **The event loop's CPU time, not wall time.** Each run's cost is the CPU time the main thread spends on it (user and
 *   system; `process.threadCpuUsage`): the time the run holds the event loop, which is what the audits' rule is about
 *   (an audit must not hold the bridge). Wall time adds whatever the run waited for a CPU another process held, and the
 *   whole process's CPU time adds the garbage collector's helper threads, whose share swings with the load; under the
 *   full suite's parallel load either moved F6d's ratio by more than its margin (it was 0.2% over; under synthetic load,
 *   15%). The wall times are kept for the message.
 * - **The same start for every run.** A full collection before each run, so a run does not pay for the garbage of the
 *   one before it.
 * - **Interleaved pairs, judged pair by pair.** The runs alternate (off, on); each pair's ratio is taken, and their
 *   median judged: a change of the machine's load meets a pair's two runs alike.
 * - **A calibrated margin, never a looser limit.** The pairs' own spread says how far the median can be off (its
 *   standard error, from their median absolute deviation). While the median is within two of those of the limit, the
 *   measurement is too close to call: it takes seven pairs more (at most `maxPairs` in all) and judges on all of them.
 *   On a quiet machine seven pairs decide; on a loaded one, where a run of either setting can take a fifth more CPU
 *   time than the one beside it (a busy core's neighbour slows the thread), more do. A real overhead above the limit
 *   fails however many pairs are taken; only noise is given the chance to average out.
 */
import { appendFileSync } from 'node:fs';
import { gc } from './world.js';

export interface RunCost {
  /** CPU time of the main thread during the run (ms). */
  readonly cpuMs: number;
  /** Wall time of the run (ms). */
  readonly wallMs: number;
}

export interface Overhead {
  /** The median of the pairs' ratios (on / off, the main thread's CPU time): what is judged. */
  readonly ratio: number;
  /** The median CPU time with the configuration on, and off (ms). */
  readonly on: number;
  readonly off: number;
  readonly pairs: number;
  /** Every run, for the failure message and the log. */
  readonly detail: string;
}

const cpuNow = (): number => {
  const u = process.threadCpuUsage();
  return (u.user + u.system) / 1000;
};

/** One run's CPU and wall time, after a full collection. */
export async function runCost(run: () => Promise<unknown>): Promise<RunCost> {
  gc();
  const c0 = cpuNow();
  const t0 = performance.now();
  await run();
  return { cpuMs: cpuNow() - c0, wallMs: performance.now() - t0 };
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const list = (xs: readonly number[]): string => xs.map((x) => Math.round(x)).join(', ');

/**
 * Measures `run` with the configuration off and on, interleaved, and returns the median of the pairs' ratios (see the
 * module comment). `limit` is the ratio the caller will judge against (1.1 for "at most 10% more").
 */
export async function overhead(o: {
  readonly limit: number;
  readonly setOff: () => void;
  readonly setOn: () => void;
  readonly run: () => Promise<unknown>;
  /** Pairs to start with, and to add each time it is too close to call (default 7, F6c's and F6d's). */
  readonly pairs?: number;
  /** At most this many pairs in all (default 35). */
  readonly maxPairs?: number;
  /** A name for the report line (OVERHEAD_LOG). */
  readonly label?: string;
}): Promise<Overhead> {
  const first = o.pairs ?? 7;
  const max = o.maxPairs ?? 35;
  const off: RunCost[] = [];
  const on: RunCost[] = [];
  const take = async (n: number) => {
    try {
      for (let i = 0; i < n; i++) {
        o.setOff();
        off.push(await runCost(o.run));
        o.setOn();
        on.push(await runCost(o.run));
      }
    } finally {
      o.setOn();
    }
  };
  const judge = (): Overhead & { readonly error: number } => {
    const ratios = on.map((x, i) => x.cpuMs / off[i]!.cpuMs);
    const ratio = median(ratios);
    // The median's standard error, from the pairs' spread: 1.4826 × MAD estimates their deviation, and a median's
    // error is about 1.2533 × deviation / √n.
    const mad = median(ratios.map((x) => Math.abs(x - ratio)));
    const error = (1.2533 * 1.4826 * mad) / Math.sqrt(ratios.length);
    return {
      ratio,
      error,
      on: median(on.map((x) => x.cpuMs)),
      off: median(off.map((x) => x.cpuMs)),
      pairs: on.length,
      detail:
        `Pairs ${on.length}, the median's error ±${error.toFixed(3)}. ` +
        `CPU ms (the main thread): on ${list(on.map((x) => x.cpuMs))}; off ${list(off.map((x) => x.cpuMs))}. ` +
        `Wall ms: on ${list(on.map((x) => x.wallMs))}; off ${list(off.map((x) => x.wallMs))}.`,
    };
  };
  await take(first);
  let r = judge();
  // Too close to call: the limit within two standard errors of the median.
  while (Math.abs(r.ratio - o.limit) <= 2 * r.error && on.length < max) {
    await take(Math.min(first, max - on.length));
    r = judge();
  }
  // The measurements, for a report (OVERHEAD_LOG=<file>): the ratio judged, and the wall time's beside it.
  if (process.env.OVERHEAD_LOG) {
    const wall = median(on.map((x, i) => x.wallMs / off[i]!.wallMs));
    appendFileSync(
      process.env.OVERHEAD_LOG,
      `${JSON.stringify({ label: o.label ?? null, cpu: r.ratio, error: r.error, wall, pairs: r.pairs, detail: r.detail, at: new Date().toISOString() })}\n`,
    );
  }
  return r;
}
