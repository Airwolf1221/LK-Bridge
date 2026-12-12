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
import { runImport, type ImportOptions } from './importer.js';
import type { ImportReport } from './report.js';
import type { BridgeReader } from './source.js';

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
}

export class ShadowSync {
  private readonly pending = new Map<string, Set<string>>();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly reports: ImportReport[] = [];

  constructor(private readonly o: ShadowSyncOptions) {}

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
        const r = await runImport(svc, this.o.bridge(), this.o.source(projectId), {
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
    const svc = this.o.wiki();
    const slug = this.o.slugOf(projectId);
    if (!svc || !slug || !this.imported(svc, slug) || !this.o.images) return false;
    this.chain = this.chain.then(async () => {
      try {
        const r = await runImport(svc, this.o.bridge(), this.o.source(projectId), {
          wiki: slug,
          project: projectId,
          kind: 'full',
          ...(this.o.images?.(projectId) ?? {}),
        });
        this.keep(r);
        this.o.log?.info(
          {
            project: projectId,
            fetched: r.imagePass?.bytes.fetched ?? 0,
            missing: r.imagePass?.missing.length ?? 0,
            failures: r.failures.length,
            ms: r.ms,
          },
          'wiki: missing images fetched through the governor',
        );
      } catch (e) {
        this.o.log?.warn({ project: projectId, err: e }, 'wiki: fetching the missing images failed');
      }
    });
    return true;
  }

  afterFull(projectId: string): void {
    this.chain = this.chain.then(async () => {
      const svc = this.o.wiki();
      const slug = this.o.slugOf(projectId);
      if (!svc || !slug || !this.imported(svc, slug)) return;
      try {
        const r = await runImport(svc, this.o.bridge(), this.o.source(projectId), {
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
        this.o.log?.warn({ project: projectId, err: e }, 'wiki shadow sync: the drift check failed');
      }
    });
  }
}
