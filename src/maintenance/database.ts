/**
 * OPS2 (ADR 0112): the bridge database stops growing without limit.
 *
 * Three prunes, each reporting what it removed (which table, how many rows, how much data, how much of the file it
 * freed: the OPS1 principle, ADR 0111), an incremental vacuum after each, and a measurement of the largest tables for
 * the Maintenance page's Database card:
 *
 * - **Budget samples** older than BUDGET_SAMPLE_RETENTION_DAYS (default 14). Their only reader is the Budgets page,
 *   which charts at most the last 48 hours (`/budgets?hours=` is capped at 48); the governor never reads them. So no
 *   hourly summary is kept: the setting cannot go below two days.
 * - **Finished jobs' payloads**: the artefacts and the steps' params and results of a job that finished before the
 *   write journal's window (JOURNAL_RETENTION_DAYS, or the size cap's, whichever is shorter). The job's row, summary
 *   and step rows (operation, status, error, timings) stay: the Jobs page's history. Never a job that is not finished,
 *   one with an uncertain step, one that can be resumed (`job_stops`, or `resumable` in its options), one the Review
 *   page has not had reviewed, one with an entry still in the journal, or one that wrote anything (a write or upload
 *   step, a bridge record or a Last Major Revision decision): Revert of a create, the Review page's targets, a
 *   proposal's "propose the rest" and the later-LMR scan read those steps whatever the journal holds (ADR 0112).
 * - **Retag audit runs' pages**: a run beyond the newest RETAG_RUNS_KEPT of its project (default 3; the latest is
 *   always kept) loses its pages, its row stays; never a run an open reconciliation or a batch still being proposed or
 *   run names.
 *
 * Deleting rows does not shrink the file: freed pages go on SQLite's free list. With incremental auto-vacuum on (a new
 * database has it; an existing one needs `npm run db:vacuum` once, with the bridge stopped), the free pages are given
 * back to the file system in small steps after each prune.
 */
import { statSync } from 'node:fs';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { databaseFile, type Db } from '../db/open.js';
import { databaseSizes, type SizesReport } from '../db/sizes.js';

const DAY = 86_400_000;

export type PruneName = 'budget-samples' | 'job-payloads' | 'retag-pages' | 'journal';

/** Rows removed from one table (or emptied of their payload), and the data they held. */
export interface TableRemoval {
  readonly table: string;
  readonly rows: number;
  /** The bytes of data removed (the JSON text's length). */
  readonly bytes: number;
  /** `deleted`: rows deleted; `emptied`: rows kept with their payload columns cleared. */
  readonly how: 'deleted' | 'emptied';
}

export interface PruneResult {
  readonly prune: PruneName;
  readonly at: number;
  readonly ms: number;
  /** What was older than this was eligible (null: no age cut, such as the retag runs). */
  readonly cutoff: number | null;
  readonly removed: readonly TableRemoval[];
  /** Why rows that were otherwise eligible were kept, with their counts. */
  readonly kept: Readonly<Record<string, number>>;
  /** Pages the prune put on SQLite's free list, times the page size: the file's space it freed for reuse. */
  readonly freedBytes: number;
  readonly summary: string;
}

export interface VacuumResult {
  readonly at: number;
  readonly ms: number;
  readonly mode: AutoVacuumMode;
  readonly pagesBefore: number;
  readonly pagesAfter: number;
  readonly freePagesBefore: number;
  readonly freePagesAfter: number;
  /** The space given back to the file system (pages released times the page size). */
  readonly releasedBytes: number;
  readonly fileBytesBefore: number | null;
  readonly fileBytesAfter: number | null;
  readonly summary: string;
}

export type AutoVacuumMode = 'none' | 'full' | 'incremental';

export interface SizesMeasurement extends SizesReport {
  readonly at: number;
  readonly ms: number;
}

export interface DatabaseUpkeepSettings {
  /** BUDGET_SAMPLE_RETENTION_DAYS. */
  readonly budgetSampleRetentionDays: number;
  /** RETAG_RUNS_KEPT. */
  readonly retagRunsKept: number;
  /** JOURNAL_RETENTION_DAYS and JOURNAL_MAX_BYTES (the engine's own settings). */
  readonly journal: { readonly retentionDays: number; readonly maxBytes: number };
}

export interface DatabaseUpkeepOptions {
  readonly db: Db;
  readonly settings: DatabaseUpkeepSettings;
  readonly now?: () => number;
  /** Rows per transaction (tests use a small one to exercise the batching). Default 5,000 (jobs: 200). */
  readonly batchRows?: number;
  /** Pages per incremental-vacuum step. Default 2,048 (8 MiB at 4 KiB pages). */
  readonly vacuumStepPages?: number;
  /**
   * How the sizes are measured: `worker` reads `dbstat` in a worker thread with its own read-only connection, so the
   * bridge's event loop never waits on a scan of a 2 GB file; `inline` on this connection (tests, an in-memory
   * database). Default: `worker` for a file-backed database when running from the build, else `inline`.
   */
  readonly measure?: 'worker' | 'inline';
  readonly log?: { warn(o: Record<string, unknown>, m: string): void };
}

/** The `database_upkeep` row names. */
const ROW = {
  prune: (n: PruneName) => `prune:${n}`,
  vacuum: 'vacuum',
  sizes: 'sizes',
} as const;

export const PRUNE_NAMES: readonly PruneName[] = ['budget-samples', 'job-payloads', 'retag-pages', 'journal'];

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** Bytes in words (binary units, as `db:sizes` and the Snapshots page show them). */
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export class DatabaseUpkeep {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly batchRows: number;
  private readonly vacuumStep: number;
  private readonly measureMode: 'worker' | 'inline';
  private measuring: Promise<SizesMeasurement> | null = null;

  constructor(private readonly o: DatabaseUpkeepOptions) {
    this.db = o.db;
    this.now = o.now ?? Date.now;
    this.batchRows = Math.max(1, o.batchRows ?? 5000);
    this.vacuumStep = Math.max(1, o.vacuumStepPages ?? 2048);
    const built = import.meta.url.endsWith('.js');
    this.measureMode = o.measure ?? (built && databaseFile(o.db) !== null ? 'worker' : 'inline');
  }

  get settings(): DatabaseUpkeepSettings {
    return this.o.settings;
  }

  // ============================================================================================ reading

  private pageSize(): number {
    return this.db.pragma('page_size', { simple: true }) as number;
  }

  private freePages(): number {
    return this.db.pragma('freelist_count', { simple: true }) as number;
  }

  /** The page size, the pages in the file and those on the free list. */
  pageState(): { readonly pageSize: number; readonly pages: number; readonly freePages: number } {
    return {
      pageSize: this.pageSize(),
      pages: this.db.pragma('page_count', { simple: true }) as number,
      freePages: this.freePages(),
    };
  }

  autoVacuum(): AutoVacuumMode {
    const v = this.db.pragma('auto_vacuum', { simple: true }) as number;
    return v === 2 ? 'incremental' : v === 1 ? 'full' : 'none';
  }

  /** The file's size on disk (the main file, and its write-ahead log), or nulls for an in-memory database. */
  fileBytes(): { readonly file: string | null; readonly main: number | null; readonly wal: number | null } {
    const file = databaseFile(this.db);
    if (!file) return { file: null, main: null, wal: null };
    const size = (p: string) => {
      try {
        return statSync(p).size;
      } catch {
        return 0;
      }
    };
    return { file, main: size(file), wal: size(`${file}-wal`) };
  }

  /** Each prune's last result, the last vacuum and the last measurement (null where none has run yet). */
  lastResults(): {
    readonly prunes: Readonly<Record<PruneName, PruneResult | null>>;
    readonly vacuum: VacuumResult | null;
    readonly sizes: SizesMeasurement | null;
  } {
    const rows = this.db.prepare('SELECT name, result FROM database_upkeep').all() as {
      name: string;
      result: string;
    }[];
    const by = new Map(rows.map((r) => [r.name, r.result]));
    const read = <T>(name: string): T | null => {
      const v = by.get(name);
      if (v === undefined) return null;
      try {
        return JSON.parse(v) as T;
      } catch {
        return null;
      }
    };
    const prunes = Object.fromEntries(PRUNE_NAMES.map((n) => [n, read<PruneResult>(ROW.prune(n))])) as Record<
      PruneName,
      PruneResult | null
    >;
    return { prunes, vacuum: read<VacuumResult>(ROW.vacuum), sizes: read<SizesMeasurement>(ROW.sizes) };
  }

  /** The write journal as it stands (OPS2 point 5: its settings and size, for the owner to decide). */
  journalState(): {
    readonly retentionDays: number;
    readonly maxBytes: number;
    readonly entries: number;
    readonly bytes: number;
    readonly oldestAt: number | null;
  } {
    const r = this.db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b, MIN(at) AS oldest FROM write_journal')
      .get() as { n: number; b: number; oldest: number | null };
    return {
      retentionDays: this.o.settings.journal.retentionDays,
      maxBytes: this.o.settings.journal.maxBytes,
      entries: r.n,
      bytes: r.b,
      oldestAt: r.oldest,
    };
  }

  private save(name: string, at: number, result: unknown): void {
    this.db
      .prepare(
        `INSERT INTO database_upkeep (name, at, result) VALUES (?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET at = excluded.at, result = excluded.result`,
      )
      .run(name, at, JSON.stringify(result));
  }

  private finish(
    prune: PruneName,
    t0: number,
    at: number,
    cutoff: number | null,
    removed: TableRemoval[],
    kept: Record<string, number>,
    freedPages: number,
    describe: (r: Omit<PruneResult, 'summary'>) => string,
  ): PruneResult {
    const base = {
      prune,
      at,
      ms: Math.round(performance.now() - t0),
      cutoff,
      removed,
      kept,
      freedBytes: Math.max(0, freedPages) * this.pageSize(),
    };
    const result: PruneResult = { ...base, summary: describe(base) };
    this.save(ROW.prune(prune), at, result);
    return result;
  }

  // ============================================================================================ 1. budget samples

  /** Deletes the budget samples older than BUDGET_SAMPLE_RETENTION_DAYS, in batches (each its own transaction). */
  async pruneBudgetSamples(): Promise<PruneResult> {
    const t0 = performance.now();
    const at = this.now();
    const days = this.o.settings.budgetSampleRetentionDays;
    const cutoff = at - days * DAY;
    const free0 = this.freePages();
    let rows = 0;
    let bytes = 0;
    const pick = this.db.prepare(
      'SELECT rowid AS id, length(data) AS len FROM budget_samples WHERE at < ? ORDER BY at LIMIT ?',
    );
    const del = this.db.prepare('DELETE FROM budget_samples WHERE rowid = ?');
    for (;;) {
      const batch = pick.all(cutoff, this.batchRows) as { id: number; len: number }[];
      if (batch.length === 0) break;
      this.db.transaction(() => {
        for (const r of batch) del.run(r.id);
      })();
      rows += batch.length;
      for (const r of batch) bytes += r.len;
      if (batch.length < this.batchRows) break;
      await yieldToLoop();
    }
    return this.finish(
      'budget-samples',
      t0,
      at,
      cutoff,
      [{ table: 'budget_samples', rows, bytes, how: 'deleted' }],
      {},
      this.freePages() - free0,
      (r) =>
        `Budget samples: deleted ${plural(rows, 'row')} from budget_samples (${fmtBytes(bytes)} of data) older than ${days} days; ${fmtBytes(r.freedBytes)} of the file freed.`,
    );
  }

  // ============================================================================================ 2. finished jobs

  /**
   * Where the write journal's window starts: JOURNAL_RETENTION_DAYS ago, or, when the size cap has cut the journal
   * shorter (it is at its cap, or the last journal prune removed entries by size), its oldest entry, whichever is later.
   */
  journalWindowStart(at = this.now()): { readonly cutoff: number; readonly by: 'age' | 'size' } {
    const byAge = at - this.o.settings.journal.retentionDays * DAY;
    const j = this.journalState();
    const lastPrune = this.lastResults().prunes.journal;
    const cappedBySize =
      j.bytes >= this.o.settings.journal.maxBytes ||
      (lastPrune?.kept['removedBySize'] ?? 0) > 0 ||
      (lastPrune?.removed.some((t) => t.table === 'write_journal (size cap)' && t.rows > 0) ?? false);
    if (cappedBySize && j.oldestAt !== null && j.oldestAt > byAge) return { cutoff: j.oldestAt, by: 'size' };
    return { cutoff: byAge, by: 'age' };
  }

  /**
   * Deletes the artefacts and empties the step payloads of finished jobs whose undo information has left the journal.
   * The job's row, its summary and its step rows stay; `payloads_pruned_at` says when they were emptied.
   */
  async pruneJobPayloads(): Promise<PruneResult> {
    const t0 = performance.now();
    const at = this.now();
    const window = this.journalWindowStart(at);
    const cutoff = window.cutoff;
    const free0 = this.freePages();
    // Every finished job before the window, with the reason it must be kept (or null).
    const candidates = this.db
      .prepare(
        `SELECT j.id,
           CASE
             WHEN j.uncertain = 1 OR EXISTS (SELECT 1 FROM steps s WHERE s.job_id = j.id AND s.status = 'uncertain')
               THEN 'uncertain'
             WHEN EXISTS (SELECT 1 FROM job_stops t WHERE t.job_id = j.id)
               OR json_extract(j.options, '$.resumable') IS NOT NULL THEN 'resumable'
             WHEN EXISTS (SELECT 1 FROM direct_writes d WHERE d.job_id = j.id AND d.reviewed_at IS NULL)
               THEN 'unreviewed'
             WHEN EXISTS (SELECT 1 FROM write_journal w WHERE w.job_id = j.id) THEN 'inJournal'
             WHEN EXISTS (SELECT 1 FROM steps s WHERE s.job_id = j.id
                            AND (s.op_kind IN ('write', 'upload') OR s.op_id IN ('bridge.record', 'bridge.lmr')))
               THEN 'wrote'
             ELSE NULL
           END AS keep
         FROM jobs j
         WHERE j.payloads_pruned_at IS NULL AND j.finished_at IS NOT NULL AND j.finished_at < ?
           AND j.status IN ('succeeded', 'failed', 'cancelled')
         ORDER BY j.finished_at`,
      )
      .all(cutoff) as { id: string; keep: string | null }[];
    const kept: Record<string, number> = {};
    const ids: string[] = [];
    for (const c of candidates) {
      if (c.keep === null) ids.push(c.id);
      else kept[c.keep] = (kept[c.keep] ?? 0) + 1;
    }
    const totals = { artifacts: 0, artifactBytes: 0, items: 0, itemBytes: 0, steps: 0, stepBytes: 0 };
    const jobBatch = Math.max(1, Math.min(200, this.batchRows));
    for (let i = 0; i < ids.length; i += jobBatch) {
      const batch = ids.slice(i, i + jobBatch);
      const marks = batch.map(() => '?').join(', ');
      this.db.transaction(() => {
        // Re-checked inside the transaction: a job resumed, retried or given a journal entry since the selection stays.
        const still = (
          this.db
            .prepare(
              `SELECT j.id FROM jobs j WHERE j.id IN (${marks}) AND j.payloads_pruned_at IS NULL
                 AND j.status IN ('succeeded', 'failed', 'cancelled') AND j.finished_at < ?
                 AND NOT EXISTS (SELECT 1 FROM write_journal w WHERE w.job_id = j.id)
                 AND NOT EXISTS (SELECT 1 FROM job_stops t WHERE t.job_id = j.id)
                 AND json_extract(j.options, '$.resumable') IS NULL
                 AND NOT EXISTS (SELECT 1 FROM steps s WHERE s.job_id = j.id
                   AND (s.op_kind IN ('write', 'upload') OR s.op_id IN ('bridge.record', 'bridge.lmr')))`,
            )
            .all(...batch, cutoff) as { id: string }[]
        ).map((r) => r.id);
        if (still.length === 0) return;
        const m = still.map(() => '?').join(', ');
        const art = this.db
          .prepare(
            `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(length(data), 0)), 0) AS b FROM job_artifacts
             WHERE job_id IN (${m})`,
          )
          .get(...still) as { n: number; b: number };
        const items = this.db
          .prepare(
            `SELECT COUNT(*) AS n, COALESCE(SUM(length(data)), 0) AS b FROM job_artifact_items
             WHERE artifact_id IN (SELECT id FROM job_artifacts WHERE job_id IN (${m}))`,
          )
          .get(...still) as { n: number; b: number };
        const steps = this.db
          .prepare(
            `SELECT COUNT(*) AS n,
               COALESCE(SUM(COALESCE(length(params), 0) + COALESCE(length(result_summary), 0)), 0) AS b
             FROM steps WHERE job_id IN (${m})
               AND (params IS NOT NULL OR result_summary IS NOT NULL OR params_artifact_id IS NOT NULL
                 OR result_artifact_id IS NOT NULL)`,
          )
          .get(...still) as { n: number; b: number };
        this.db
          .prepare(
            `DELETE FROM job_artifact_items WHERE artifact_id IN
          (SELECT id FROM job_artifacts WHERE job_id IN (${m}))`,
          )
          .run(...still);
        this.db.prepare(`DELETE FROM job_artifacts WHERE job_id IN (${m})`).run(...still);
        this.db
          .prepare(
            `UPDATE steps SET params = NULL, params_artifact_id = NULL, result_summary = NULL, result_artifact_id = NULL
             WHERE job_id IN (${m})`,
          )
          .run(...still);
        this.db.prepare(`UPDATE jobs SET payloads_pruned_at = ? WHERE id IN (${m})`).run(at, ...still);
        totals.artifacts += art.n;
        totals.artifactBytes += art.b;
        totals.items += items.n;
        totals.itemBytes += items.b;
        totals.steps += steps.n;
        totals.stepBytes += steps.b;
        kept['jobsPruned'] = (kept['jobsPruned'] ?? 0) + still.length;
      })();
      await yieldToLoop();
    }
    const jobs = kept['jobsPruned'] ?? 0;
    delete kept['jobsPruned'];
    const removed: TableRemoval[] = [
      { table: 'job_artifacts', rows: totals.artifacts, bytes: totals.artifactBytes, how: 'deleted' },
      { table: 'job_artifact_items', rows: totals.items, bytes: totals.itemBytes, how: 'deleted' },
      { table: 'steps', rows: totals.steps, bytes: totals.stepBytes, how: 'emptied' },
      { table: 'jobs', rows: jobs, bytes: 0, how: 'emptied' },
    ];
    const keptWords = Object.entries(kept)
      .map(([k, n]) => `${n} ${KEEP_WORDS[k] ?? k}`)
      .join(', ');
    return this.finish(
      'job-payloads',
      t0,
      at,
      cutoff,
      removed,
      kept,
      this.freePages() - free0,
      (r) =>
        `Finished jobs: emptied ${plural(jobs, 'job')} that finished before ${new Date(cutoff).toISOString()} ` +
        `(the journal's window, by ${window.by === 'age' ? 'its retention' : 'its size cap'}): deleted ` +
        `${plural(totals.artifacts, 'row')} from job_artifacts (${fmtBytes(totals.artifactBytes)}) and ` +
        `${plural(totals.items, 'row')} from job_artifact_items (${fmtBytes(totals.itemBytes)}), emptied the payloads ` +
        `of ${plural(totals.steps, 'step')} (${fmtBytes(totals.stepBytes)}); ${fmtBytes(r.freedBytes)} of the file freed.` +
        (keptWords ? ` Kept: ${keptWords}.` : ''),
    );
  }

  // ============================================================================================ 3. retag runs

  /**
   * Deletes the pages of retag audit runs beyond the newest RETAG_RUNS_KEPT of their project (the latest always stays),
   * keeping the run's row (its counts, policy and scope). Never a run an open reconciliation, or a batch still being
   * proposed or run, names.
   */
  async pruneRetagPages(): Promise<PruneResult> {
    const t0 = performance.now();
    const at = this.now();
    const keep = Math.max(1, this.o.settings.retagRunsKept);
    const free0 = this.freePages();
    const candidates = this.db
      .prepare(
        `SELECT r.id,
           CASE
             WHEN EXISTS (SELECT 1 FROM retag_batches b WHERE b.run_id = r.id AND b.state IN ('proposed', 'running'))
               THEN 'activeBatch'
             WHEN EXISTS (SELECT 1 FROM retag_reconciliations c WHERE c.id = r.reconciliation_id AND c.state = 'open')
               OR EXISTS (SELECT 1 FROM retag_reconciliation_pages p JOIN retag_reconciliations c
                            ON c.id = p.reconciliation_id WHERE p.run_id = r.id AND c.state = 'open')
               THEN 'openReconciliation'
             ELSE NULL
           END AS keep
         FROM retag_runs r
         WHERE r.pages_pruned_at IS NULL
           AND r.id NOT IN (SELECT r2.id FROM retag_runs r2 WHERE r2.project_id = r.project_id
                              ORDER BY r2.created_at DESC, r2.id DESC LIMIT ?)`,
      )
      .all(keep) as { id: string; keep: string | null }[];
    const kept: Record<string, number> = {};
    let runs = 0;
    let rows = 0;
    let bytes = 0;
    for (const c of candidates) {
      if (c.keep !== null) {
        kept[c.keep] = (kept[c.keep] ?? 0) + 1;
        continue;
      }
      this.db.transaction(() => {
        const s = this.db
          .prepare(
            `SELECT COUNT(*) AS n, COALESCE(SUM(length(verdict) + length(name) + length(inputs_hash)), 0) AS b
             FROM retag_run_pages WHERE run_id = ?`,
          )
          .get(c.id) as { n: number; b: number };
        this.db.prepare('DELETE FROM retag_run_pages WHERE run_id = ?').run(c.id);
        this.db.prepare('UPDATE retag_runs SET pages_pruned_at = ? WHERE id = ?').run(at, c.id);
        runs++;
        rows += s.n;
        bytes += s.b;
      })();
      await yieldToLoop();
    }
    const keptWords = Object.entries(kept)
      .map(([k, n]) => `${n} ${KEEP_WORDS[k] ?? k}`)
      .join(', ');
    return this.finish(
      'retag-pages',
      t0,
      at,
      null,
      [
        { table: 'retag_run_pages', rows, bytes, how: 'deleted' },
        { table: 'retag_runs', rows: runs, bytes: 0, how: 'emptied' },
      ],
      kept,
      this.freePages() - free0,
      (r) =>
        `Retag audit runs: deleted ${plural(rows, 'row')} from retag_run_pages (${fmtBytes(bytes)}), the pages of ` +
        `${plural(runs, 'run')} older than the newest ${keep} of each project; ${fmtBytes(r.freedBytes)} of the file freed.` +
        (keptWords ? ` Kept: ${keptWords}.` : ''),
    );
  }

  // ============================================================================================ 4. the journal's own prune

  /**
   * Records the write journal's own prune (the `journal-prune` job, unchanged in what it removes) in the same form, so
   * the Database card shows it beside the others.
   */
  recordJournalPrune(
    r: { readonly removedByAge: number; readonly removedBySize: number; readonly bytes: number },
    before: { readonly bytes: number; readonly free: number; readonly t0: number; readonly at: number },
  ): PruneResult {
    const removedBytes = Math.max(0, before.bytes - r.bytes);
    return this.finish(
      'journal',
      before.t0,
      before.at,
      before.at - this.o.settings.journal.retentionDays * DAY,
      [
        { table: 'write_journal', rows: r.removedByAge, bytes: 0, how: 'deleted' },
        { table: 'write_journal (size cap)', rows: r.removedBySize, bytes: 0, how: 'deleted' },
      ],
      { removedBySize: r.removedBySize },
      this.freePages() - before.free,
      (x) =>
        `Write journal: deleted ${plural(r.removedByAge + r.removedBySize, 'row')} from write_journal ` +
        `(${r.removedByAge} by age, ${r.removedBySize} by size; ${fmtBytes(removedBytes)} of undo information); ` +
        `${fmtBytes(x.freedBytes)} of the file freed. It now holds ${fmtBytes(r.bytes)} of its ` +
        `${fmtBytes(this.o.settings.journal.maxBytes)} cap.`,
    );
  }

  /** What `recordJournalPrune` needs from before the prune. */
  beforeJournalPrune(): {
    readonly bytes: number;
    readonly free: number;
    readonly t0: number;
    readonly at: number;
  } {
    return {
      bytes: this.journalState().bytes,
      free: this.freePages(),
      t0: performance.now(),
      at: this.now(),
    };
  }

  // ============================================================================================ vacuum

  /**
   * Gives the free pages back to the file system, a step at a time (each step its own short write, then a passive
   * checkpoint so the log does not grow). With auto-vacuum not yet switched on it does nothing but say so: the free
   * pages are reused by later writes, and `npm run db:vacuum` (bridge stopped) switches it on.
   */
  async incrementalVacuum(): Promise<VacuumResult> {
    const t0 = performance.now();
    const at = this.now();
    const mode = this.autoVacuum();
    const pageSize = this.pageSize();
    const pages = () => this.db.pragma('page_count', { simple: true }) as number;
    const pagesBefore = pages();
    const freeBefore = this.freePages();
    const fileBefore = this.fileBytes().main;
    if (mode === 'incremental') {
      let left = freeBefore;
      while (left > 0) {
        this.db.exec(`PRAGMA incremental_vacuum(${this.vacuumStep})`);
        if (databaseFile(this.db) !== null) this.db.pragma('wal_checkpoint(PASSIVE)');
        const now = this.freePages();
        if (now >= left) break; // nothing more could be released
        left = now;
        await yieldToLoop();
      }
      if (databaseFile(this.db) !== null) this.db.pragma('wal_checkpoint(TRUNCATE)');
    }
    const pagesAfter = pages();
    const freeAfter = this.freePages();
    const released = Math.max(0, pagesBefore - pagesAfter) * pageSize;
    const fileAfter = this.fileBytes().main;
    const summary =
      mode === 'incremental'
        ? `Vacuum: gave ${fmtBytes(released)} back to the file system (${plural(pagesBefore - pagesAfter, 'page')}).` +
          (fileBefore !== null && fileAfter !== null
            ? ` The file went from ${fmtBytes(fileBefore)} to ${fmtBytes(fileAfter)}.`
            : '')
        : mode === 'full'
          ? 'Vacuum: the database uses full auto-vacuum, which gives pages back as rows are deleted.'
          : `Vacuum: incremental auto-vacuum is not switched on yet, so the file keeps its size (${plural(freeAfter, 'free page')}, ${fmtBytes(freeAfter * pageSize)}, are reused by later writes). Stop the bridge and run npm run db:vacuum once (runbook, "Reclaiming the database's space").`;
    const result: VacuumResult = {
      at,
      ms: Math.round(performance.now() - t0),
      mode,
      pagesBefore,
      pagesAfter,
      freePagesBefore: freeBefore,
      freePagesAfter: freeAfter,
      releasedBytes: released,
      fileBytesBefore: fileBefore,
      fileBytesAfter: fileAfter,
      summary,
    };
    this.save(ROW.vacuum, at, result);
    return result;
  }

  // ============================================================================================ sizes

  /** Whether a measurement is under way. */
  get measuringNow(): boolean {
    return this.measuring !== null;
  }

  /**
   * Measures the largest tables and indexes (`db:sizes`' view, `dbstat`) and keeps the result. One at a time: a second
   * request while one runs gets the same promise.
   */
  measureSizes(top = 12): Promise<SizesMeasurement> {
    if (this.measuring) return this.measuring;
    const run = async (): Promise<SizesMeasurement> => {
      const t0 = performance.now();
      const at = this.now();
      const file = databaseFile(this.db);
      const report =
        this.measureMode === 'worker' && file !== null
          ? await measureInWorker(file, top)
          : databaseSizes(this.db, file ?? ':memory:', top);
      const m: SizesMeasurement = { ...report, at, ms: Math.round(performance.now() - t0) };
      this.save(ROW.sizes, at, m);
      return m;
    };
    this.measuring = run().finally(() => {
      this.measuring = null;
    });
    return this.measuring;
  }
}

const KEEP_WORDS: Record<string, string> = {
  uncertain: 'with an uncertain step',
  resumable: 'that can be resumed',
  unreviewed: 'not yet reviewed on the Review page',
  inJournal: 'with entries still in the journal',
  wrote: 'that wrote (Revert, Review and the proposals read their steps)',
  activeBatch: 'named by a batch being proposed or run',
  openReconciliation: 'named by an open reconciliation',
};

/** `databaseSizes` in a worker thread, on its own read-only connection to the file. */
function measureInWorker(file: string, top: number): Promise<SizesReport> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('../db/sizes-worker.js', import.meta.url), { workerData: { file, top } });
    w.once('message', (m: { ok: true; report: SizesReport } | { ok: false; error: string }) => {
      if (m.ok) resolve(m.report);
      else reject(new Error(m.error));
    });
    w.once('error', reject);
    w.once('exit', (code) => {
      if (code !== 0) reject(new Error(`the size measurement stopped (exit ${code})`));
    });
  });
}
