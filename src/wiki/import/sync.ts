/**
 * W2a (ADR 0105): the shadow period's sync (WIKI_SHADOW_SYNC, only with WIKI_ENABLED). The snapshot service's hooks
 * call it; it never makes a LegendKeeper request and reads the bridge's database through its own read-only handle.
 *
 * - After a change snapshot: the pages it took are re-imported as importer revisions (only the subjects they belong
 *   to; everything else is planned, not written). Changes arriving while one runs are gathered into the next run.
 * - After a full snapshot: the wiki is checked against it without writing (a `check` run, its drift in the report).
 *
 * Nothing happens until the wiki has been imported once (the first import is the owner's command).
 */
import type { SnapshotSource } from '../../audits/reader.js';
import type { WikiService } from '../service.js';
import { runImport, type ImportOptions, type ImportProgress } from './importer.js';
import type { ImportReport } from './report.js';
import type { BridgeReader } from './source.js';
import { acquireWikiLock, BRIDGE_PREFIX, WikiLockedError } from '../writer-lock.js';

export interface ShadowSyncOptions {
  readonly wiki: () => WikiService | null;
  readonly bridge: () => BridgeReader;
  readonly source: (projectId: string) => SnapshotSource;
  /** The wiki's slug for a project (its name). */
  readonly slugOf: (projectId: string) => string | null;
  /**
   * W2b (ADR 0108): the image pass's settings for a project: the image directory, conversions at once, the converter's
   * limits, and the governed fetch of an image no snapshot holds (a change snapshot never downloads one). Absent: no
   * image pass.
   */
  readonly images?: (
    projectId: string,
  ) => Pick<ImportOptions, 'imageDir' | 'imageConcurrency' | 'imageLimits' | 'fetchImage'>;
  readonly log?: { info(o: object, m: string): void; warn(o: object, m: string): void };
  /** OPS3 (ADR 0115): how long a re-import refused by another writer's lock waits before trying again (default 60 s). */
  readonly lockRetryMs?: number;
}

/** OPS3 (ADR 0115): the last time a run of the sync found the wiki held by another writer, and by whom. */
export interface SyncHeld {
  readonly projectId: string;
  readonly kind: 'catch-up' | 'change' | 'check';
  readonly at: number;
  /** The refusal in full: who holds it, running or frozen since when, and how to end it. */
  readonly message: string;
  readonly frozen: boolean;
}

/** OPS1 (ADR 0111): the run the sync is doing now, with its progress. */
export interface SyncRunning {
  readonly projectId: string;
  /** `catch-up`: the owner's "Catch up now"; `change`: after a change snapshot; `check`: the drift check. */
  readonly kind: 'catch-up' | 'change' | 'check';
  readonly startedAt: number;
  progress: ImportProgress;
}

/** OPS1 (ADR 0111): how the owner's last catch-up ended (kept until the bridge restarts). */
export interface CatchUpResult {
  readonly projectId: string;
  readonly requestedAt: number;
  readonly startedAt: number | null;
  readonly finishedAt: number;
  readonly ok: boolean;
  /** One plain sentence: what it did, or why it failed. */
  readonly summary: string;
  readonly fetched: number;
  readonly stillMissing: number;
  readonly revisions: number;
  readonly failures: number;
}

/** OPS1: the answer to "Catch up now". */
export type CatchUpAnswer = 'queued' | 'already' | 'not_imported';

export class ShadowSync {
  private readonly pending = new Map<string, Set<string>>();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly reports: ImportReport[] = [];
  private current: SyncRunning | null = null;
  /** OPS1: catch-ups asked for and not finished, by project, with when they were asked for. */
  private readonly catchUps = new Map<string, number>();
  private readonly lastCatchUps = new Map<string, CatchUpResult>();
  /** OPS3: the last refusal by the writer lock, by project; cleared when a run of the project gets the lock. */
  private readonly helds = new Map<string, SyncHeld>();
  /** OPS3: pages of change re-imports refused by the lock, waiting for their retry. */
  private readonly deferred = new Map<string, Set<string>>();
  private readonly retryTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly o: ShadowSyncOptions,
    private readonly now: () => number = Date.now,
  ) {}

  /** OPS1 (ADR 0111): the run going now (any kind), with its progress; null when the sync is idle. */
  running(): SyncRunning | null {
    return this.current ? { ...this.current, progress: { ...this.current.progress } } : null;
  }

  /** OPS1: when a catch-up for the project was asked for and has not finished (queued or running), else null. */
  catchUpPending(projectId: string): number | null {
    return this.catchUps.get(projectId) ?? null;
  }

  /** OPS1: how the owner's last catch-up of the project ended (since the bridge started), or null. */
  lastCatchUp(projectId: string): CatchUpResult | null {
    return this.lastCatchUps.get(projectId) ?? null;
  }

  /** OPS3 (ADR 0115): when a run of the project last found the wiki held by another writer, and why; else null. */
  held(projectId: string): SyncHeld | null {
    return this.helds.get(projectId) ?? null;
  }

  /** Stops the retry timers (shutdown and tests). */
  stop(): void {
    for (const t of this.retryTimers.values()) clearTimeout(t);
    this.retryTimers.clear();
  }

  /**
   * Runs one import with its progress recorded as the current run, holding the wiki's writer lock (OPS3, ADR 0115) for
   * the run: a command-line import, clone or check holding it makes this throw `WikiLockedError`, recorded for the Wiki
   * page; one started while this runs refuses, naming the bridge.
   */
  private async tracked(
    projectId: string,
    kind: SyncRunning['kind'],
    o: ImportOptions,
  ): Promise<ImportReport> {
    const svc = this.o.wiki()!;
    const file = svc.db.name;
    let lock: ReturnType<typeof acquireWikiLock> | null = null;
    if (file && file !== ':memory:') {
      try {
        lock = acquireWikiLock(file, `${BRIDGE_PREFIX}${RUN_WORDS[kind]}`, { now: this.now });
      } catch (e) {
        if (e instanceof WikiLockedError) {
          this.helds.set(projectId, {
            projectId,
            kind,
            at: this.now(),
            message: e.message,
            frozen: e.info.kind === 'frozen',
          });
          this.o.log?.warn(
            { project: projectId, kind, holder: e.holder },
            'wiki shadow sync: the wiki is held by another writer',
          );
        }
        throw e;
      }
      if (lock.tookOver) this.o.log?.info({ project: projectId, kind }, `wiki shadow sync: ${lock.tookOver}`);
    }
    this.helds.delete(projectId);
    const run: SyncRunning = {
      projectId,
      kind,
      startedAt: this.now(),
      progress: {
        phase: 'reading',
        entities: { done: 0, total: 0 },
        pages: { done: 0, total: 0 },
        images: { done: 0, total: 0 },
      },
    };
    this.current = run;
    try {
      return await runImport(svc, this.o.bridge(), this.o.source(projectId), {
        ...o,
        onProgress: (p) => {
          run.progress = p;
        },
      });
    } finally {
      if (this.current === run) this.current = null;
      lock?.release();
    }
  }

  /** OPS3: a change re-import refused by the lock: its pages wait and are tried again after `lockRetryMs`. */
  private defer(projectId: string, pages: Set<string>): void {
    const set = this.deferred.get(projectId) ?? new Set<string>();
    for (const p of pages) set.add(p);
    this.deferred.set(projectId, set);
    if (this.retryTimers.has(projectId)) return;
    const t = setTimeout(() => {
      this.retryTimers.delete(projectId);
      const again = this.deferred.get(projectId);
      this.deferred.delete(projectId);
      if (again?.size) this.afterChange(projectId, [...again]);
    }, this.o.lockRetryMs ?? 60_000);
    t.unref();
    this.retryTimers.set(projectId, t);
  }

  /** The latest runs' reports (newest last; at most 20 kept). */
  recent(): readonly ImportReport[] {
    return this.reports;
  }

  /** Resolves when the queued work is done (tests and shutdown). */
  idle(): Promise<unknown> {
    return this.chain;
  }

  private imported(svc: WikiService, slug: string): boolean {
    try {
      const w = svc.wiki(slug);
      return (
        svc.db.prepare("SELECT 1 FROM import_runs WHERE wiki_id = ? AND kind = 'full' LIMIT 1").get(w.id) !==
        undefined
      );
    } catch {
      return false;
    }
  }

  private keep(r: ImportReport) {
    this.reports.push(r);
    if (this.reports.length > 20) this.reports.shift();
  }

  afterChange(projectId: string, pageIds: readonly string[]): void {
    const set = this.pending.get(projectId) ?? new Set<string>();
    for (const p of pageIds) set.add(p);
    const first = !this.pending.has(projectId);
    this.pending.set(projectId, set);
    if (!first) return;
    this.chain = this.chain.then(async () => {
      const pages = this.pending.get(projectId);
      this.pending.delete(projectId);
      const svc = this.o.wiki();
      const slug = this.o.slugOf(projectId);
      if (!svc || !slug || !pages || !this.imported(svc, slug)) return;
      try {
        const r = await this.tracked(projectId, 'change', {
          wiki: slug,
          project: projectId,
          only: pages,
          kind: 'change',
          ...(this.o.images?.(projectId) ?? {}),
        });
        this.keep(r);
        if (r.refused.length)
          this.o.log?.warn(
            { project: projectId, pages: pages.size, refused: r.refused },
            'wiki shadow sync: the re-import refused to write (its plan is implausible)',
          );
        else
          this.o.log?.info(
            { project: projectId, pages: pages.size, revisions: r.revisions, ms: r.ms },
            'wiki shadow sync: change snapshot re-imported',
          );
      } catch (e) {
        if (e instanceof WikiLockedError) {
          this.defer(projectId, pages);
          return;
        }
        this.o.log?.warn({ project: projectId, err: e }, 'wiki shadow sync: the re-import failed');
      }
    });
  }

  /**
   * W2b.1 (ADR 0109): the owner's "fetch the missing images now", without waiting for a snapshot. The wiki is imported
   * again from the snapshots it already has, here in the running bridge (subjects whose pages are unchanged are
   * skipped by their fingerprint, so this is cheap), and every image no snapshot holds is fetched through the
   * project's governor (P4, paced and budgeted like every other read) and stored. A change snapshot fetches only its
   * own pages' images; this fetches all of them. Queued behind any sync already running; false when the wiki has not
   * been imported yet (the first import is the owner's command) or there is no image pass.
   */
  fetchMissingImages(projectId: string): boolean {
    return this.catchUp(projectId) !== 'not_imported';
  }

  /**
   * OPS1 (ADR 0111): the dashboard's "Catch up now" (what fetchMissingImages did, W2b.1), reporting as it goes: its
   * progress is `running()`, its result `lastCatchUp()`. A second request while one is queued or running is not queued
   * again (`already`).
   */
  catchUp(projectId: string): CatchUpAnswer {
    const svc = this.o.wiki();
    const slug = this.o.slugOf(projectId);
    if (!svc || !slug || !this.imported(svc, slug) || !this.o.images) return 'not_imported';
    if (this.catchUps.has(projectId)) return 'already';
    const requestedAt = this.now();
    this.catchUps.set(projectId, requestedAt);
    this.chain = this.chain.then(async () => {
      let startedAt: number | null = null;
      const finish = (r: Omit<CatchUpResult, 'projectId' | 'requestedAt' | 'startedAt' | 'finishedAt'>) => {
        this.catchUps.delete(projectId);
        this.lastCatchUps.set(projectId, {
          projectId,
          requestedAt,
          startedAt,
          finishedAt: this.now(),
          ...r,
        });
      };
      try {
        startedAt = this.now();
        const r = await this.tracked(projectId, 'catch-up', {
          wiki: slug,
          project: projectId,
          kind: 'full',
          ...(this.o.images?.(projectId) ?? {}),
        });
        this.keep(r);
        const fetched = r.imagePass?.bytes.fetched ?? 0;
        const stillMissing = r.imagePass?.missing.length ?? 0;
        finish({
          ok: r.refused.length === 0 && r.failures.length === 0,
          summary: catchUpSummary(r),
          fetched,
          stillMissing,
          revisions: r.revisions,
          failures: r.failures.length,
        });
        this.o.log?.info(
          { project: projectId, fetched, missing: stillMissing, failures: r.failures.length, ms: r.ms },
          'wiki: caught up (missing images fetched through the governor)',
        );
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (e instanceof WikiLockedError) {
          finish({
            ok: false,
            summary: `The catch-up did not run: ${message.replace(/ then run this again\.$/, ' then ask for it again.')}`,
            fetched: 0,
            stillMissing: 0,
            revisions: 0,
            failures: 0,
          });
          return;
        }
        finish({
          ok: false,
          summary: `The catch-up failed: ${message}`,
          fetched: 0,
          stillMissing: 0,
          revisions: 0,
          failures: 0,
        });
        this.o.log?.warn({ project: projectId, err: e }, 'wiki: the catch-up failed');
      }
    });
    return 'queued';
  }

  afterFull(projectId: string): void {
    this.chain = this.chain.then(async () => {
      const svc = this.o.wiki();
      const slug = this.o.slugOf(projectId);
      if (!svc || !slug || !this.imported(svc, slug)) return;
      try {
        const r = await this.tracked(projectId, 'check', {
          wiki: slug,
          project: projectId,
          dryRun: true,
          kind: 'check',
          ...(this.o.images?.(projectId) ?? {}),
        });
        this.keep(r);
        this.o.log?.info(
          { project: projectId, drift: r.drift.length, ms: r.ms },
          'wiki shadow sync: full snapshot checked against the wiki',
        );
      } catch (e) {
        if (e instanceof WikiLockedError) return; // the next full snapshot checks again; the Wiki page says why

        this.o.log?.warn({ project: projectId, err: e }, 'wiki shadow sync: the drift check failed');
      }
    });
  }
}

/** OPS3: what each kind of run is called in the lock it takes. */
const RUN_WORDS: Record<SyncRunning['kind'], string> = {
  'catch-up': 'catch-up',
  change: 're-import after a change snapshot',
  check: 'drift check after a full snapshot',
};

/** OPS1 (ADR 0111): a catch-up's result in one plain sentence. */
export function catchUpSummary(r: ImportReport): string {
  if (r.refused.length)
    return `Nothing was written: the import's plan looked implausible (${r.refused.join('; ')}).`;
  const fetched = r.imagePass?.bytes.fetched ?? 0;
  const missing = r.imagePass?.missing.length ?? 0;
  const parts = [
    r.revisions === 0
      ? 'every page was already up to date'
      : `${r.revisions} revision${r.revisions === 1 ? '' : 's'} written`,
    `${fetched} image${fetched === 1 ? '' : 's'} fetched`,
    missing === 0
      ? 'no image is missing'
      : `${missing} image${missing === 1 ? ' is' : 's are'} still missing`,
  ];
  if (r.failures.length)
    parts.push(
      `${r.failures.length} subject${r.failures.length === 1 ? '' : 's'} failed (see the run's report)`,
    );
  const text = parts.join('; ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
