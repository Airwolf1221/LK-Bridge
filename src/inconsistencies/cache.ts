/**
 * I1.1: the inconsistency sweeps' caches and their one-at-a-time rule.
 *
 * - {@link WeighedCache}: least recently used entries dropped once their weight (passages) passes the bound
 *   (`INCONSISTENCY_CACHE_MAX_PASSAGES`); an entry heavier than the whole bound is never kept.
 * - {@link ProjectLock}: at most one inconsistency computation per project at a time; a caller waits its turn instead of
 *   stacking its synchronous stretches on another's.
 */
import { yieldToLoop } from '../observability/slices.js';

export class WeighedCache<V> {
  private readonly entries = new Map<string, { readonly value: V; readonly weight: number }>();
  private total = 0;

  constructor(private readonly max: () => number) {}

  get(key: string): V | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    // Most recently used last.
    this.entries.delete(key);
    this.entries.set(key, e);
    return e.value;
  }

  set(key: string, value: V, weight: number): void {
    this.delete(key);
    const max = Math.max(0, this.max());
    if (weight > max) return;
    this.entries.set(key, { value, weight });
    this.total += weight;
    this.trim(max);
  }

  delete(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.total -= e.weight;
  }

  /** Drops the least recently used entries until the weight is within `max`. */
  trim(max: number = Math.max(0, this.max())): void {
    for (const [k, e] of this.entries) {
      if (this.total <= max) break;
      this.entries.delete(k);
      this.total -= e.weight;
    }
  }

  clear(): void {
    this.entries.clear();
    this.total = 0;
  }

  get size(): number {
    return this.entries.size;
  }

  /** The weight kept (passages). */
  get weight(): number {
    return this.total;
  }
}

/**
 * One computation per project at a time, in the order asked. The event loop has a turn before each: the next one's first
 * slice never runs on straight from the last slice of the one before.
 */
export class ProjectLock {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(projectId) ?? Promise.resolve();
    const result = prev.then(yieldToLoop).then(fn);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(projectId, tail);
    void tail.then(() => {
      if (this.tails.get(projectId) === tail) this.tails.delete(projectId);
    });
    return result;
  }

  /** Whether a computation runs or waits for the project. */
  busy(projectId: string): boolean {
    return this.tails.has(projectId);
  }
}
