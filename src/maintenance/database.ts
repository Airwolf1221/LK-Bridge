/**
 * OPS2 (ADR 0112): the bridge database stops growing without limit.
 *
 * One prune, reporting what it removed (which table, how many rows, how much data, how much of the file it freed: the
 * OPS1 principle, ADR 0111), an incremental vacuum after it, and a measurement of the largest tables for the
 * Maintenance page's Database card:
 *
 * - **Budget samples** older than BUDGET_SAMPLE_RETENTION_DAYS (default 14). Their only reader is the Budgets page,
 *   which charts at most the last 48 hours (`/budgets?hours=` is capped at 48); the governor never reads them. So no
 *   hourly summary is kept: the setting cannot go below two days.
 *
 * W7a.5 (ADR 0145): the prunes of finished jobs' payloads, retag audit runs' pages and the write journal went with the
 * job engine; nothing writes those tables any more.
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

/**
 * W7a.5 (ADR 0145): the finished jobs' payloads, the retag runs' pages and the write journal's own prune went with the
 * job engine and the audits; nothing writes those tables any more, and their rows stay (no data is dropped).
 */
export type PruneName = 'budget-samples';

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
}

export interface DatabaseUpkeepOptions {
  readonly db: Db;
  readonly settings: DatabaseUpkeepSettings;
  readonly now?: () => number;
  /** Rows per transaction (tests use a small one to exercise the batching). Default 5,000. */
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

export const PRUNE_NAMES: readonly PruneName[] = ['budget-samples'];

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
