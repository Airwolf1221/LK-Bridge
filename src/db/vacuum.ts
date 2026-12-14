/**
 * OPS2 (ADR 0112): the one full VACUUM that switches an existing bridge database to incremental auto-vacuum, so the
 * nightly prunes can give the space they free back to the file system. With the bridge STOPPED:
 *
 *   sudo systemctl stop lk-bridge
 *   sudo -u lkbridge npm run db:vacuum -- --db /var/lib/lk-bridge/bridge.db [--dry-run]
 *   sudo systemctl start lk-bridge
 *
 * It says what it is doing as it goes (the OPS1 principle, ADR 0111) and ends with a clear result:
 *
 * 1. the file's size (and its write-ahead log's);
 * 2. that nothing else has the database open (it switches the file out of WAL mode, which SQLite allows only to the
 *    sole connection; a running bridge makes it stop, saying so, before anything is changed);
 * 3. that there is free disk of at least the file's size where the file is, and where SQLite writes its temporary copy
 *    (SQLITE_TMPDIR, TMPDIR, /var/tmp, /usr/tmp, /tmp: the first that exists), twice that if they are the same disk;
 * 4. the VACUUM itself, in a worker thread, with a line every 30 seconds (time so far, the rollback journal's size);
 * 5. WAL mode back on, and the time taken, the size before and after and the auto-vacuum mode.
 *
 * `--dry-run` does 1 to 3 only. Exit codes: 0 done (or nothing to do), 1 refused or failed, 2 usage.
 */
import { accessSync, constants, statfsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';

export interface VacuumOptions {
  readonly out: (line: string) => void;
  readonly dryRun?: boolean;
  /** Free bytes and device of a directory (tests replace it). */
  readonly freeSpace?: (dir: string) => { readonly free: number; readonly device: number };
  /** Where SQLite writes its temporary copy (tests replace it). */
  readonly tempDir?: () => string;
  /** How often to say it is still working, in ms. Default 30 s. */
  readonly progressMs?: number;
}

export interface VacuumOutcome {
  readonly code: 0 | 1;
  readonly reason?: string;
  readonly ms?: number;
  readonly bytesBefore?: number;
  readonly bytesAfter?: number;
  readonly mode?: 'none' | 'full' | 'incremental';
}

const MODES = ['none', 'full', 'incremental'] as const;

function fmt(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  return `${(n / 1024 ** 3).toFixed(2)} GiB`;
}

function dur(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

const sizeOf = (p: string) => {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
};

function defaultFreeSpace(dir: string): { free: number; device: number } {
  const s = statfsSync(dir);
  return { free: s.bavail * s.bsize, device: statSync(dir).dev };
}

/** Where SQLite's unix VFS puts temporary files: the first of these that is a writable directory. */
export function sqliteTempDir(env: NodeJS.ProcessEnv = process.env): string {
  for (const d of [env.SQLITE_TMPDIR, env.TMPDIR, '/var/tmp', '/usr/tmp', '/tmp']) {
    if (!d) continue;
    try {
      if (!statSync(d).isDirectory()) continue;
      accessSync(d, constants.W_OK);
      return d;
    } catch {
      /* the next one */
    }
  }
  return '.';
}

/** Runs the VACUUM on its own connection in a worker thread, so the main thread can report progress. */
function vacuumInWorker(file: string): Promise<void> {
  const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
  const code = `
    const { parentPort, workerData } = require('node:worker_threads');
    const Database = require(workerData.sqlite);
    try {
      const db = new Database(workerData.file, { fileMustExist: true });
      db.pragma('busy_timeout = 0');
      db.pragma('auto_vacuum = INCREMENTAL');
      db.exec('VACUUM');
      db.close();
      parentPort.postMessage({ ok: true });
    } catch (e) {
      parentPort.postMessage({ ok: false, error: e && e.message ? e.message : String(e) });
    }`;
  return new Promise((resolve, reject) => {
    const w = new Worker(code, { eval: true, workerData: { file, sqlite } });
    w.once('message', (m: { ok: boolean; error?: string }) =>
      m.ok ? resolve() : reject(new Error(m.error)),
    );
    w.once('error', reject);
    w.once('exit', (c) => (c !== 0 ? reject(new Error(`the VACUUM stopped (exit ${c})`)) : undefined));
  });
}

export async function vacuumDatabase(file: string, o: VacuumOptions): Promise<VacuumOutcome> {
  const out = o.out;
  const refuse = (reason: string): VacuumOutcome => {
    out(`REFUSED: ${reason}`);
    out('Nothing was changed.');
    return { code: 1, reason };
  };
  // 1. The file.
  let main: number;
  try {
    main = statSync(file).size;
  } catch {
    return refuse(`there is no database at ${file}.`);
  }
  const wal = sizeOf(`${file}-wal`);
  out(
    `Step 1 of 5: the database ${file} is ${fmt(main)} (${main.toLocaleString('en-GB')} bytes), its log ${fmt(wal)}.`,
  );

  // 2. Nothing else has it open.
  out('Step 2 of 5: checking that nothing else has the database open (the bridge must be stopped) ...');
  let db: Database.Database;
  try {
    db = new Database(file, { fileMustExist: true });
  } catch (e) {
    return refuse(`the database could not be opened: ${e instanceof Error ? e.message : String(e)}.`);
  }
  let modeBefore: (typeof MODES)[number];
  try {
    db.pragma('busy_timeout = 0');
    modeBefore = MODES[db.pragma('auto_vacuum', { simple: true }) as number] ?? 'none';
    try {
      db.pragma('journal_mode = DELETE');
    } catch {
      db.close();
      return refuse(
        'another program has the database open: stop the bridge first (sudo systemctl stop lk-bridge), and any ' +
          'sqlite3 shell or backup using it, then run this again.',
      );
    }
    if (String(db.pragma('journal_mode', { simple: true })).toLowerCase() !== 'delete') {
      db.pragma('journal_mode = WAL');
      db.close();
      return refuse('another program has the database open: stop the bridge first, then run this again.');
    }
  } catch (e) {
    db.close();
    return refuse(`the database could not be checked: ${e instanceof Error ? e.message : String(e)}.`);
  }
  out('  Nothing else has it open. (Its log was written into the file; it is out of WAL mode until step 5.)');
  const restoreWal = () => {
    try {
      db.pragma('journal_mode = WAL');
    } catch {
      /* reported by the caller's result */
    }
  };
  const size = statSync(file).size;
  out(`  Auto-vacuum is ${modeBefore} now.`);

  // 3. Free disk.
  const free = o.freeSpace ?? defaultFreeSpace;
  const tmp = (o.tempDir ?? (() => sqliteTempDir()))();
  const here = free(dirname(file));
  const there = free(tmp);
  const same = here.device === there.device;
  const needHere = same ? size * 2 : size;
  out(
    `Step 3 of 5: free disk: ${fmt(here.free)} where the database is${same ? ` (the temporary copy goes to ${tmp}, the same disk)` : `, ${fmt(there.free)} in ${tmp} (the temporary copy)`}; ` +
      `needed: ${fmt(needHere)}${same ? ' (twice the file: the copy and the rollback journal)' : ` there and ${fmt(size)} in ${tmp}`}.`,
  );
  if (here.free < needHere || (!same && there.free < size)) {
    restoreWal();
    db.close();
    return refuse(
      `not enough free disk (the VACUUM writes a full copy of the file${same ? ' and a rollback journal' : ''}). ` +
        'Free some space, or point SQLITE_TMPDIR at a disk with room, and run this again.',
    );
  }
  if (o.dryRun) {
    restoreWal();
    db.close();
    out('Dry run: every check passed. Run it again without --dry-run to vacuum.');
    return { code: 0, bytesBefore: size, mode: modeBefore };
  }
  db.close(); // the worker takes it from here (the file stays out of WAL mode, so a bridge started now waits)

  // 4. The VACUUM.
  const t0 = Date.now();
  out(
    `Step 4 of 5: VACUUM with incremental auto-vacuum: rewriting ${fmt(size)} (a rough guide: a minute or two per GiB) ...`,
  );
  const timer = setInterval(
    () =>
      out(
        `  still vacuuming: ${dur(Date.now() - t0)} so far; rollback journal ${fmt(sizeOf(`${file}-journal`))}.`,
      ),
    o.progressMs ?? 30_000,
  );
  try {
    await vacuumInWorker(file);
  } catch (e) {
    clearInterval(timer);
    const reopened = new Database(file, { fileMustExist: true });
    reopened.pragma('journal_mode = WAL');
    reopened.close();
    out(`FAILED after ${dur(Date.now() - t0)}: ${e instanceof Error ? e.message : String(e)}.`);
    out('SQLite rolls a failed VACUUM back: the database is as it was. WAL mode is back on.');
    return { code: 1, reason: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 };
  }
  clearInterval(timer);
  const ms = Date.now() - t0;

  // 5. WAL back on, and the result.
  const after = new Database(file, { fileMustExist: true });
  after.pragma('journal_mode = WAL');
  const mode = MODES[after.pragma('auto_vacuum', { simple: true }) as number] ?? 'none';
  after.close();
  const bytesAfter = statSync(file).size;
  out(`Step 5 of 5: WAL mode is back on; auto-vacuum is ${mode}.`);
  out(
    `DONE in ${dur(ms)}: ${fmt(size)} before, ${fmt(bytesAfter)} after (${fmt(Math.max(0, size - bytesAfter))} given back). ` +
      'Start the bridge again (sudo systemctl start lk-bridge); from now on the nightly prunes give their space back.',
  );
  return { code: 0, ms, bytesBefore: size, bytesAfter, mode };
}

export async function runVacuum(argv: readonly string[], out: (s: string) => void): Promise<number> {
  const at = argv.indexOf('--db');
  const file = at >= 0 ? argv[at + 1] : undefined;
  if (!file) {
    out(
      'usage: npm run db:vacuum -- --db /var/lib/lk-bridge/bridge.db [--dry-run]   (with the bridge stopped)',
    );
    return 2;
  }
  return (await vacuumDatabase(file, { out, dryRun: argv.includes('--dry-run') })).code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runVacuum(process.argv.slice(2), (s) => process.stdout.write(`${s}\n`)).then((c) => process.exit(c));
}
