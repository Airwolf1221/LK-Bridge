/**
 * #389 (ADR 0172): the wiki's write-ahead log is checkpointed off the event loop.
 *
 * SQLite's automatic checkpoint runs inside the COMMIT that takes the log past 1,000 pages, on the connection that
 * committed: for the wiki, the event loop. It copies the log into the database file and syncs both, so on a slow or
 * busy disk one ordinary commit (a slice of the enrichment drain, a one-row `INSERT`) held the loop for over 100 ms
 * (`test/wiki/perf/due.perf.ts`, six CI runs; reproduced locally under disk load, and gone with the automatic checkpoint
 * off).
 *
 * So a wiki opened from a file turns its automatic checkpoint off, and a small worker thread with its own connection
 * runs a passive checkpoint instead, which never blocks the writer:
 * - every {@link CHECK_MS} the log file is looked at, asynchronously; the worker starts only once the log reaches
 *   {@link START_BYTES} (about where SQLite's own checkpoint would have run), so a short-lived wiki starts none;
 * - once started, it checkpoints whenever the log has changed since the last look;
 * - if the worker can't start, fails or stops, the connection's automatic checkpoint is turned back on, as before #389.
 * Closing the wiki ends the monitor and lets the worker close its connection; whichever connection closes last runs
 * SQLite's final checkpoint, as before.
 */
import { stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import type Database from 'better-sqlite3';
import { databaseFile } from '../db/open.js';

type Db = Database.Database;

/** How often the log file is looked at (ms). */
export const CHECK_MS = 1_000;
/** The log size at which the worker starts: SQLite's default automatic checkpoint, 1,000 pages of 4 KiB. */
export const START_BYTES = 1_000 * 4_096;
/** SQLite's default `wal_autocheckpoint`, restored when the worker can't do the job. */
const AUTOCHECKPOINT_PAGES = 1_000;

// A CommonJS worker given as source, so it needs no build step and no TypeScript loader in the tests.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const Database = require(workerData.module);
const db = new Database(workerData.file, { fileMustExist: true });
db.pragma('busy_timeout = 0');
parentPort.on('message', (m) => {
  if (m === 'close') {
    db.close();
    process.exit(0);
  }
  try {
    const [r] = db.pragma('wal_checkpoint(PASSIVE)');
    parentPort.postMessage({ ok: true, log: r.log, checkpointed: r.checkpointed, busy: r.busy });
  } catch (e) {
    parentPort.postMessage({ ok: false, error: String(e && e.message || e) });
  }
});
`;

/** What the checkpointer has done (for the tests and the measurements). */
export interface CheckpointerState {
  /** monitoring: autocheckpoint off, worker not yet needed; worker: the worker checkpoints; fallback: SQLite's own. */
  readonly mode: 'monitoring' | 'worker' | 'fallback' | 'closed';
  readonly checkpoints: number;
  readonly lastError?: string;
}

export interface Checkpointer {
  state(): CheckpointerState;
  /** Looks at the log now (the monitor does this every {@link CHECK_MS}); resolves once any checkpoint it asked for is done. */
  check(): Promise<void>;
  /** Ends the monitor and the worker. Synchronous, so the wiki's close can call it before closing its own connection. */
  close(): void;
}

export interface CheckpointerOptions {
  readonly checkMs?: number;
  readonly startBytes?: number;
  /** The worker's source (tests: one that fails). */
  readonly workerSource?: string;
}

const checkpointers = new WeakMap<Db, Checkpointer>();

/** The checkpointer of a wiki connection, if it has one. */
export function checkpointerOf(db: Db): Checkpointer | undefined {
  return checkpointers.get(db);
}

/**
 * Starts checkpointing a wiki connection's log off the event loop. Does nothing (and returns undefined) for an
 * in-memory or read-only database, or one not in WAL mode.
 */
export function startCheckpointer(db: Db, options: CheckpointerOptions = {}): Checkpointer | undefined {
  const file = databaseFile(db);
  if (!file || db.readonly) return undefined;
  if (String(db.pragma('journal_mode', { simple: true })).toLowerCase() !== 'wal') return undefined;
  const existing = checkpointers.get(db);
  if (existing) return existing;
  const wal = `${file}-wal`;
  const startBytes = options.startBytes ?? START_BYTES;
  let mode: CheckpointerState['mode'] = 'monitoring';
  let checkpoints = 0;
  let lastError: string | undefined;
  let worker: Worker | undefined;
  let seen: { size: number; mtimeMs: number } | undefined;
  let busy: Promise<void> | undefined;

  db.pragma('wal_autocheckpoint = 0');

  const fallback = (why: string) => {
    if (mode === 'closed' || mode === 'fallback') return;
    lastError = why;
    mode = 'fallback';
    clearInterval(timer);
    const w = worker;
    worker = undefined;
    void w?.terminate();
    if (db.open) db.pragma(`wal_autocheckpoint = ${AUTOCHECKPOINT_PAGES}`);
  };

  const startWorker = (): Worker | undefined => {
    try {
      const w = new Worker(options.workerSource ?? WORKER_SOURCE, {
        eval: true,
        workerData: { file, module: createRequire(import.meta.url).resolve('better-sqlite3') },
      });
      w.unref();
      w.on('error', (e: Error) => fallback(`checkpoint worker failed: ${e.message}`));
      w.on('exit', (code) => {
        if (worker === w) fallback(`checkpoint worker stopped (exit ${code})`);
      });
      return w;
    } catch (e) {
      fallback(`checkpoint worker could not start: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  };

  const checkpoint = (w: Worker) =>
    new Promise<void>((resolve) => {
      const done = (m: { ok: boolean; error?: string }) => {
        w.off('exit', gone);
        if (m.ok) checkpoints++;
        else lastError = m.error;
        resolve();
      };
      const gone = () => {
        w.off('message', done);
        resolve();
      };
      w.once('message', done);
      w.once('exit', gone);
      w.postMessage('checkpoint');
    });

  const look = async (): Promise<void> => {
    if (mode === 'closed' || mode === 'fallback') return;
    let now: { size: number; mtimeMs: number };
    try {
      const s = await stat(wal);
      now = { size: s.size, mtimeMs: s.mtimeMs };
    } catch {
      return; // no log yet, or the wiki closed and removed it
    }
    if (mode === 'monitoring') {
      if (now.size < startBytes) return;
      worker = startWorker();
      if (!worker) return;
      mode = 'worker';
    } else if (seen && seen.size === now.size && seen.mtimeMs === now.mtimeMs) return;
    seen = now;
    if (worker) await checkpoint(worker);
  };

  const check = (): Promise<void> => {
    busy ??= look().finally(() => {
      busy = undefined;
    });
    return busy;
  };

  const timer = setInterval(() => void check(), options.checkMs ?? CHECK_MS);
  timer.unref();

  const self: Checkpointer = {
    state: () => ({ mode, checkpoints, ...(lastError ? { lastError } : {}) }),
    check,
    close: () => {
      if (mode === 'closed') return;
      mode = 'closed';
      clearInterval(timer);
      const w = worker;
      worker = undefined;
      // The worker closes its connection and exits; it never holds up a shutdown.
      w?.postMessage('close');
      checkpointers.delete(db);
    },
  };
  checkpointers.set(db, self);
  return self;
}
