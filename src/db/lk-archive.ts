/**
 * OPS4 (ADR 0137, part 5): LegendKeeper's history leaves bridge.db, once, while the bridge keeps running.
 *
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run db:archive-lk -- --dry-run
 *   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run db:archive-lk
 *
 * LegendKeeper has been frozen since the switch-over (14 December 2026, 22:29 UTC), so OPS2's reasons for keeping the
 * payloads of every job that wrote to it (LegendKeeper-era Revert and Review) no longer hold: nothing can use them. The
 * owner's decisions of 16 December 2026: the LegendKeeper-era history goes into a separate SQLite file beside the
 * backups, `lk-archive-<date>.db.gz`, checked and compressed, sent off-site once and kept there; then it is deleted
 * from bridge.db.
 *
 * What goes (each family's rows, with the rows that hang from them):
 * - **jobs** that finished (succeeded, failed or cancelled) before the switch-over: `jobs`, `steps`, `job_artifacts`,
 *   `job_artifact_items`, and their `job_stops`, `job_reverts` and `direct_writes` (LegendKeeper review) rows;
 * - **the write journal** before the switch-over: `write_journal`, `write_journal_targets`, `write_reconciliations`;
 * - **proposals** made before the switch-over and in a final state: `proposals`, `proposal_ops`;
 * - **the appraisal and audit history** before the switch-over: `appraisal_runs`, `appraisal_findings`, `audit_runs`,
 *   `audit_findings`;
 * - **every snapshot but the last full one of each project**: `snapshots`, `snapshot_pieces`,
 *   `snapshot_page_snapshots`, `snapshot_missing`, `delete_copies`, their manifests (from the snapshot store, as
 *   blobs), and the finished `snapshot_runs` with `snapshot_run_pages` that did not make the kept snapshot.
 *
 * What stays: everything else. In particular the jobs that finished after the switch-over or have not finished, the
 * tool-call audit (`tool_calls`) and the dashboard's audit log, budgets, the off-site copy's records, the projects and
 * their settings, the secrets, the owner's audit acknowledgements and configuration, the appraisal index (derived from
 * the kept snapshot), the retag records, restores and rehearsals, and the wiki (another file, never opened here).
 *
 * In order, each phase on a line with its time:
 * 1. pre-flight: the record (a second run changes nothing), no snapshot being taken, the cutoff, the kept snapshots;
 * 2. selection and sizes (SQLite's dbstat for the tables concerned): `--dry-run` stops here, having changed nothing;
 * 3. the copy into `lk-archive-<date>.db` (attached; the bridge's own writes go on under WAL);
 * 4. the check: PRAGMA integrity_check, and each table's rows against what was selected;
 * 5. compression to `.db.gz` (0600; read back and compared by hash), the uncompressed copy removed;
 * 6. the record (migration 5800): the file and every archived id, so readers can say "archived in <file>" and an
 *    interrupted run continues where it stopped;
 * 7. the deletion, family by family, in short transactions that yield between them (each under about 50 ms, so the
 *    bridge's writes never wait long), with each table's rows and megabytes; snapshots through the page index's own
 *    `forget`, as retention removes them, and their manifest files;
 * 8. the space: with incremental auto-vacuum, given back as the rows go; without it, said plainly, with the one-time
 *    `npm run db:vacuum` and its expected time.
 */
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createGunzip, createGzip } from 'node:zlib';
import Database from 'better-sqlite3';
import { openDatabase, type Db } from './open.js';
import { DEFAULT_ENV_FILE, readEnvFileValues } from './migrate.js';
import { londonDate, lkArchiveRecord, type ArchivedKind } from './lk-archive-record.js';
import { SnapshotPageIndex } from '../snapshots/page-index.js';

/** The switch-over: LegendKeeper frozen since 14 December 2026, 22:29 UTC (the owner's record). */
export const SWITCH_OVER_AT = Date.UTC(2026, 11, 14, 22, 29, 0);

export const LK_ARCHIVE_FORMAT = 'lk-bridge-lk-archive';

/**
 * The rate assumed for `npm run db:vacuum`, in bytes of the file a second, for the expected time printed when the database
 * has no incremental auto-vacuum. Measured for ADR 0137 at about 185 MB/s on a 218 MB fixture (the session's container);
 * a third of that is assumed for the server's disk.
 */
export const VACUUM_BYTES_PER_SECOND = 60 * 1024 * 1024;

type Family = 'jobs' | 'journal' | 'proposals' | 'appraisal' | 'audits' | 'snapshots' | 'snapshot runs';

interface TableSpec {
  readonly table: string;
  readonly family: Family;
  /** Which of the table's rows go, over `main.<table>`, by the selection in `temp.lka`. */
  readonly where: string;
}

const sel = (kind: ArchivedKind, cast = false) =>
  cast
    ? `(SELECT CAST(id AS INTEGER) FROM temp.lka WHERE kind = '${kind}')`
    : `(SELECT id FROM temp.lka WHERE kind = '${kind}')`;

/** Every table that goes into the archive, by family. */
export const ARCHIVE_TABLES: readonly TableSpec[] = [
  { table: 'jobs', family: 'jobs', where: `id IN ${sel('job')}` },
  { table: 'steps', family: 'jobs', where: `job_id IN ${sel('job')}` },
  { table: 'job_artifacts', family: 'jobs', where: `job_id IN ${sel('job')}` },
  {
    table: 'job_artifact_items',
    family: 'jobs',
    where: `artifact_id IN (SELECT id FROM main.job_artifacts WHERE job_id IN ${sel('job')})`,
  },
  { table: 'job_stops', family: 'jobs', where: `job_id IN ${sel('job')}` },
  { table: 'job_reverts', family: 'jobs', where: `job_id IN ${sel('job')}` },
  { table: 'direct_writes', family: 'jobs', where: `job_id IN ${sel('job')}` },
  { table: 'write_journal', family: 'journal', where: `id IN ${sel('journal', true)}` },
  { table: 'write_journal_targets', family: 'journal', where: `journal_id IN ${sel('journal', true)}` },
  // How an unknown outcome was settled (ADR 0067): it hangs from its entry (and would go with it, ON DELETE CASCADE).
  { table: 'write_reconciliations', family: 'journal', where: `journal_id IN ${sel('journal', true)}` },
  { table: 'proposals', family: 'proposals', where: `id IN ${sel('proposal')}` },
  { table: 'proposal_ops', family: 'proposals', where: `proposal_id IN ${sel('proposal')}` },
  { table: 'appraisal_runs', family: 'appraisal', where: `id IN ${sel('appraisal_run')}` },
  {
    table: 'appraisal_findings',
    family: 'appraisal',
    where: `(project_id, run_id) IN (SELECT project_id, id FROM main.appraisal_runs WHERE id IN ${sel('appraisal_run')})`,
  },
  { table: 'audit_runs', family: 'audits', where: `id IN ${sel('audit_run')}` },
  { table: 'audit_findings', family: 'audits', where: `id IN ${sel('audit_finding', true)}` },
  { table: 'snapshots', family: 'snapshots', where: `id IN ${sel('snapshot')}` },
  { table: 'snapshot_pieces', family: 'snapshots', where: `snapshot_id IN ${sel('snapshot')}` },
  { table: 'snapshot_page_snapshots', family: 'snapshots', where: `snapshot_id IN ${sel('snapshot')}` },
  { table: 'snapshot_missing', family: 'snapshots', where: `snapshot_id IN ${sel('snapshot')}` },
  { table: 'delete_copies', family: 'snapshots', where: `snapshot_id IN ${sel('snapshot')}` },
  { table: 'snapshot_runs', family: 'snapshot runs', where: `id IN ${sel('snapshot_run')}` },
  { table: 'snapshot_run_pages', family: 'snapshot runs', where: `run_id IN ${sel('snapshot_run')}` },
];

export interface TableReport {
  readonly table: string;
  readonly family: Family;
  /** Rows selected (dry run), copied, or deleted. */
  readonly rows: number;
  /** The table's pages and its indexes', in bytes, before (dbstat), and (after the deletion) after. */
  readonly bytesBefore: number | null;
  readonly bytesAfter: number | null;
  /** Dry run: the share of `bytesBefore` the selected rows are expected to take. */
  readonly estimatedBytes: number | null;
}

export interface ArchiveOptions {
  readonly db: Db;
  readonly backupDir: string;
  readonly snapshotDir: string;
  /** Jobs that finished before this went (default: the switch-over). */
  readonly cutoff?: number;
  readonly dryRun?: boolean;
  readonly now?: () => number;
  readonly out: (line: string) => void;
  /** The longest a delete transaction should take, in ms (default 50). */
  readonly sliceMs?: number;
  /** Free bytes where the archive is written (tests replace it). */
  readonly freeBytes?: (dir: string) => number;
  /** gzip level (default 6, as gzip's own default and backup.sh since OPS4). */
  readonly gzipLevel?: number;
}

export interface ArchiveOutcome {
  readonly code: 0 | 1;
  readonly state: 'dry-run' | 'done' | 'already' | 'refused';
  readonly file: string | null;
  readonly tables: readonly TableReport[];
  readonly reason?: string;
  readonly phases: readonly { readonly phase: string; readonly ms: number }[];
  readonly autoVacuum: 'none' | 'full' | 'incremental';
  /** Bytes the incremental vacuum gave back to the file system. */
  readonly releasedBytes: number;
  /** When the database has no incremental auto-vacuum: the one-time vacuum's expected time, in seconds. */
  readonly vacuumSeconds: number | null;
}

const MB = 1024 * 1024;
const fmtMb = (n: number | null) => (n === null ? '?' : `${(n / MB).toFixed(1)} MB`);
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const yieldToLoop = (): Promise<void> => new Promise((r) => setImmediate(r));
const ident = (t: string) => `"${t.replace(/"/g, '""')}"`;

function tableExists(db: Db, name: string, schema = 'main'): boolean {
  return (
    (
      db
        .prepare(`SELECT count(*) AS n FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`)
        .get(name) as { n: number }
    ).n > 0
  );
}

/** The pages of a table and its indexes, in bytes (dbstat, one b-tree at a time); null when dbstat is unavailable. */
function treeBytes(db: Db, table: string): number | null {
  try {
    const names = [
      table,
      ...(
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?").all(table) as {
          name: string;
        }[]
      ).map((r) => r.name),
    ];
    let total = 0;
    const q = db.prepare(
      "SELECT COALESCE(SUM(pgsize), 0) AS b FROM dbstat WHERE name = ? AND schema = 'main'",
    );
    for (const n of names) total += (q.get(n) as { b: number }).b;
    return total;
  } catch {
    return null;
  }
}

function autoVacuumMode(db: Db): 'none' | 'full' | 'incremental' {
  const v = db.pragma('auto_vacuum', { simple: true }) as number;
  return v === 2 ? 'incremental' : v === 1 ? 'full' : 'none';
}

/** The snapshots kept: per project, the newest complete full snapshot (none complete: the newest full one). */
export function keptSnapshots(db: Db): string[] {
  if (!tableExists(db, 'snapshots')) return [];
  const projects = (
    db.prepare("SELECT DISTINCT project_id FROM snapshots WHERE kind = 'full'").all() as {
      project_id: string;
    }[]
  ).map((r) => r.project_id);
  const out: string[] = [];
  const newest = db.prepare(
    `SELECT id FROM snapshots WHERE project_id = ? AND kind = 'full'
       ORDER BY (state = 'complete') DESC, taken_at DESC, id DESC LIMIT 1`,
  );
  for (const p of projects) {
    const r = newest.get(p) as { id: string } | undefined;
    if (r) out.push(r.id);
  }
  return out;
}

const FINAL_PROPOSALS = "('rejected', 'conflicted', 'expired', 'executed', 'failed')";

/** The tables whose foreign keys refer to any of `parents`. */
function tablesWithKeysTo(db: Db, parents: ReadonlySet<string>): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT m.name AS name FROM sqlite_master m, pragma_foreign_key_list(m.name) k
          WHERE m.type = 'table' ORDER BY m.name`,
      )
      .all() as { name: string }[]
  )
    .map((r) => r.name)
    .filter((t) =>
      (db.prepare(`SELECT "table" AS p FROM pragma_foreign_key_list(?)`).all(t) as { p: string }[]).some(
        (k) => parents.has(k.p),
      ),
    );
}

/** Fills `temp.lka` (kind, id) with what the rules select. Returns the count by kind. */
function select(db: Db, cutoff: number, kept: readonly string[]): Record<string, number> {
  db.exec('DROP TABLE IF EXISTS temp.lka');
  db.exec(
    'CREATE TEMP TABLE lka (kind TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID',
  );
  const keptJson = JSON.stringify(kept);
  const rules: [ArchivedKind, string, string, unknown[]][] = [
    [
      'job',
      'jobs',
      "SELECT 'job', id FROM jobs WHERE status IN ('succeeded', 'failed', 'cancelled') AND finished_at IS NOT NULL AND finished_at < ?",
      [cutoff],
    ],
    // Their stored results, so a result handle of an archived job says where it went (bridge_result_page).
    [
      'artifact',
      'job_artifacts',
      "SELECT 'artifact', id FROM job_artifacts WHERE job_id IN (SELECT id FROM temp.lka WHERE kind = 'job')",
      [],
    ],
    [
      'journal',
      'write_journal',
      "SELECT 'journal', CAST(id AS TEXT) FROM write_journal WHERE at < ?",
      [cutoff],
    ],
    [
      'proposal',
      'proposals',
      `SELECT 'proposal', id FROM proposals WHERE created_at < ? AND state IN ${FINAL_PROPOSALS}`,
      [cutoff],
    ],
    [
      'appraisal_run',
      'appraisal_runs',
      "SELECT 'appraisal_run', id FROM appraisal_runs WHERE started_at < ?",
      [cutoff],
    ],
    [
      'audit_run',
      'audit_runs',
      "SELECT 'audit_run', id FROM audit_runs WHERE started_at < ? AND state <> 'running'",
      [cutoff],
    ],
    [
      'audit_finding',
      'audit_findings',
      "SELECT 'audit_finding', CAST(id AS TEXT) FROM audit_findings WHERE COALESCE(last_seen_at, first_seen_at) < ?",
      [cutoff],
    ],
    [
      'snapshot',
      'snapshots',
      "SELECT 'snapshot', id FROM snapshots WHERE id NOT IN (SELECT value FROM json_each(?))",
      [keptJson],
    ],
    [
      'snapshot_run',
      'snapshot_runs',
      `SELECT 'snapshot_run', id FROM snapshot_runs WHERE state <> 'running'
         AND (snapshot_id IS NULL OR snapshot_id NOT IN (SELECT value FROM json_each(?)))`,
      [keptJson],
    ],
  ];
  const counts: Record<string, number> = {};
  for (const [kind, table, sql, args] of rules) {
    counts[kind] = tableExists(db, table)
      ? db.prepare(`INSERT INTO temp.lka ${sql}`).run(...args).changes
      : 0;
  }
  return counts;
}

/** `temp.lka` from the record's ids (the deletion, and a run that continues an interrupted one). */
function selectFromRecord(db: Db): void {
  db.exec('DROP TABLE IF EXISTS temp.lka');
  db.exec(
    'CREATE TEMP TABLE lka (kind TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID',
  );
  db.exec('INSERT INTO temp.lka SELECT kind, id FROM main.lk_archive_ids');
}

function countSelected(db: Db, spec: TableSpec): number {
  if (!tableExists(db, spec.table)) return 0;
  return (
    db.prepare(`SELECT count(*) AS n FROM main.${ident(spec.table)} WHERE ${spec.where}`).get() as {
      n: number;
    }
  ).n;
}

function rowsOf(db: Db, table: string): number {
  return (db.prepare(`SELECT count(*) AS n FROM main.${ident(table)}`).get() as { n: number }).n;
}

/** The archive's file name for a day: lk-archive-2026-12-16.db (UTC date, as the backups' stamps). */
export function archiveName(at: number): string {
  return `lk-archive-${new Date(at).toISOString().slice(0, 10)}.db`;
}

async function hashFile(path: string, gunzip = false): Promise<string> {
  const h = createHash('sha256');
  const sink = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      h.update(chunk);
      cb();
    },
  });
  if (gunzip) await pipeline(createReadStream(path), createGunzip(), sink);
  else await pipeline(createReadStream(path), sink);
  return h.digest('hex');
}

function fsyncFile(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Runs `fn` over `keys` in transactions whose size adapts so each takes about `sliceMs`, yielding between them. */
async function inSlices<K>(
  db: Db,
  keys: readonly K[],
  sliceMs: number,
  fn: (key: K) => void,
  progress?: (done: number) => void,
): Promise<void> {
  let size = 8;
  let i = 0;
  let lastProgress = performance.now();
  while (i < keys.length) {
    const chunk = keys.slice(i, i + size);
    const t0 = performance.now();
    db.transaction(() => {
      for (const k of chunk) fn(k);
    })();
    const ms = performance.now() - t0;
    i += chunk.length;
    if (ms > sliceMs * 2 && size > 1) size = Math.max(1, Math.floor(size / 2));
    else if (ms < sliceMs / 2 && size < 2000) size *= 2;
    if (progress && performance.now() - lastProgress > 10_000) {
      progress(i);
      lastProgress = performance.now();
    }
    await yieldToLoop();
  }
}

/** Gives the free pages back (incremental auto-vacuum only), a step at a time with passive checkpoints. */
async function giveBack(db: Db): Promise<number> {
  if (autoVacuumMode(db) !== 'incremental') return 0;
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  const pages = () => db.pragma('page_count', { simple: true }) as number;
  const before = pages();
  let left = db.pragma('freelist_count', { simple: true }) as number;
  while (left > 0) {
    db.exec('PRAGMA incremental_vacuum(2048)');
    db.pragma('wal_checkpoint(PASSIVE)');
    const now = db.pragma('freelist_count', { simple: true }) as number;
    if (now >= left) break;
    left = now;
    await yieldToLoop();
  }
  return Math.max(0, before - pages()) * pageSize;
}

const DEFAULT_FREE = (dir: string): number => {
  const s = statfsSync(dir);
  return Number(s.bavail) * Number(s.bsize);
};

/** The archive, as the module's comment says. Never throws for an expected refusal: `code` 1 with `reason`. */
export async function archiveLkHistory(o: ArchiveOptions): Promise<ArchiveOutcome> {
  const db = o.db;
  const out = o.out;
  const now = o.now ?? Date.now;
  const sliceMs = o.sliceMs ?? 50;
  const phases: { phase: string; ms: number }[] = [];
  const mode = autoVacuumMode(db);
  let phaseStart = performance.now();
  const phase = (name: string, line: string) => {
    const ms = Math.round(performance.now() - phaseStart);
    phases.push({ phase: name, ms });
    out(`${line} (${(ms / 1000).toFixed(1)} s)`);
    phaseStart = performance.now();
  };
  const base = { phases, autoVacuum: mode, releasedBytes: 0, vacuumSeconds: null };
  const refuse = (reason: string): ArchiveOutcome => {
    out(`REFUSED: ${reason} Nothing was changed.`);
    return { ...base, code: 1, state: 'refused', file: null, tables: [], reason };
  };

  // ------------------------------------------------------------------------------------------ 1. pre-flight
  if (!tableExists(db, 'lk_archive'))
    return refuse('the database has no archive record yet (migration 5800): deploy this release first.');
  const record = lkArchiveRecord(db);
  const cutoff = record?.cutoff ?? o.cutoff ?? SWITCH_OVER_AT;
  if (record?.state === 'done') {
    const kept = record.keptSnapshots;
    select(db, cutoff, kept);
    const fresh = (
      db
        .prepare(
          'SELECT count(*) AS n FROM temp.lka l WHERE NOT EXISTS (SELECT 1 FROM main.lk_archive_ids a WHERE a.kind = l.kind AND a.id = l.id)',
        )
        .get() as { n: number }
    ).n;
    db.exec('DROP TABLE IF EXISTS temp.lka');
    out(
      `Already archived on ${londonDate(record.createdAt)} into ${record.path}; the archive is made once, so nothing ` +
        'was changed.' +
        (fresh > 0
          ? ` (${plural(fresh, 'row')} now match the archive's rules but were not in it; they stay in the database.)`
          : ''),
    );
    return { ...base, code: 0, state: 'already', file: record.path, tables: [] };
  }
  const running = tableExists(db, 'snapshot_runs')
    ? (db.prepare("SELECT count(*) AS n FROM snapshot_runs WHERE state = 'running'").get() as { n: number }).n
    : 0;
  if (running > 0 && !record)
    return refuse(
      `a snapshot run is in progress (${plural(running, 'run')}); run the archive again once it has finished.`,
    );
  const kept = record ? [...record.keptSnapshots] : keptSnapshots(db);
  out(
    `LegendKeeper-era history: jobs that finished before ${new Date(cutoff).toISOString()} (the switch-over), the ` +
      `journal, proposals, appraisal and audit runs before it, and every snapshot but the last full one of each project (kept: ${kept.length ? kept.join(', ') : 'none'}).`,
  );
  out(
    `Database: ${db.name}; auto-vacuum ${mode}. Archive directory: ${o.backupDir}.${o.dryRun ? ' DRY RUN: nothing will be changed.' : ''}`,
  );
  phase('pre-flight', 'Phase 1/8, pre-flight: done');

  // ------------------------------------------------------------------------------------------ 2. selection and sizes
  if (record) selectFromRecord(db);
  else select(db, cutoff, kept);
  const present = ARCHIVE_TABLES.filter((s) => tableExists(db, s.table));
  const reports = new Map<string, TableReport>();
  let estimated = 0;
  for (const s of present) {
    const rows = countSelected(db, s);
    const before = treeBytes(db, s.table);
    const total = rowsOf(db, s.table);
    const est = before === null ? null : total === 0 ? 0 : Math.round((before * rows) / total);
    estimated += est ?? 0;
    reports.set(s.table, {
      table: s.table,
      family: s.family,
      rows,
      bytesBefore: before,
      bytesAfter: null,
      estimatedBytes: est,
    });
  }
  for (const r of reports.values())
    out(
      `  ${r.table}: ${plural(r.rows, 'row')}, about ${fmtMb(r.estimatedBytes)} (of ${fmtMb(r.bytesBefore)})`,
    );
  phase('selection', `Phase 2/8, selection and sizes: about ${fmtMb(estimated)} to archive`);
  const fileBytes = statSync(db.name, { throwIfNoEntry: false })?.size ?? null;
  const vacuumSecondsFor = (remaining: number) => Math.max(1, Math.ceil(remaining / VACUUM_BYTES_PER_SECOND));
  if (o.dryRun) {
    if (mode !== 'incremental' && fileBytes !== null) {
      const remaining = Math.max(0, fileBytes - estimated);
      out(
        `This database has no incremental auto-vacuum: the deleted rows' space would stay inside the file until the one-time npm run db:vacuum (bridge stopped), expected about ${vacuumSecondsFor(remaining)} s for the ${fmtMb(remaining)} left.`,
      );
    }
    out('DRY RUN: nothing was changed.');
    db.exec('DROP TABLE IF EXISTS temp.lka');
    return { ...base, code: 0, state: 'dry-run', file: null, tables: [...reports.values()] };
  }

  mkdirSync(o.backupDir, { recursive: true, mode: 0o700 });
  const createdAt = record?.createdAt ?? now();
  const dbName = archiveName(createdAt);
  const tmpDb = join(o.backupDir, `.${dbName}.partial`);
  const gzPath = record?.path ?? join(o.backupDir, `${dbName}.gz`);
  const gzPartial = `${gzPath}.partial`;

  if (!record) {
    // An interrupted earlier run left these: they are ours, and nothing refers to them.
    for (const f of [tmpDb, `${tmpDb}-journal`, gzPartial, gzPath]) {
      if (existsSync(f)) {
        out(`Removing ${f}, left by an interrupted earlier run (no record refers to it).`);
        rmSync(f, { force: true });
      }
    }
    const free = (o.freeBytes ?? DEFAULT_FREE)(o.backupDir);
    const need = Math.ceil(estimated * 1.6) + 64 * MB;
    if (free < need)
      return refuse(
        `${o.backupDir} has ${fmtMb(free)} free; the archive needs about ${fmtMb(need)} while it is written (the copy and its compressed file).`,
      );

    // ---------------------------------------------------------------------------------------- 3. copy
    const copied: Record<string, number> = {};
    db.pragma('foreign_keys = OFF');
    db.prepare('ATTACH DATABASE ? AS arch').run(tmpDb);
    try {
      db.pragma('arch.journal_mode = OFF');
      db.pragma('arch.synchronous = OFF');
      for (const s of present) {
        const sql = (
          db.prepare("SELECT sql FROM main.sqlite_master WHERE type = 'table' AND name = ?").get(s.table) as {
            sql: string;
          }
        ).sql;
        db.exec(
          sql.replace(
            /^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?("?)([A-Za-z0-9_]+)\1/i,
            `CREATE TABLE arch.${ident(s.table)}`,
          ),
        );
        const t0 = performance.now();
        copied[s.table] = db
          .prepare(`INSERT INTO arch.${ident(s.table)} SELECT * FROM main.${ident(s.table)} WHERE ${s.where}`)
          .run().changes;
        out(
          `  copied ${s.table}: ${plural(copied[s.table]!, 'row')} (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
        );
      }
      // The snapshots' manifests, from the snapshot store (gzipped JSON, as stored).
      db.exec(
        'CREATE TABLE arch.snapshot_manifests (snapshot_id TEXT PRIMARY KEY, path TEXT NOT NULL, data BLOB)',
      );
      let manifests = 0;
      let missingManifests = 0;
      if (tableExists(db, 'snapshots')) {
        const ins = db.prepare(
          'INSERT INTO arch.snapshot_manifests (snapshot_id, path, data) VALUES (?, ?, ?)',
        );
        for (const r of db
          .prepare(`SELECT id, path FROM main.snapshots WHERE id IN ${sel('snapshot')}`)
          .all() as { id: string; path: string }[]) {
          let data: Buffer | null = null;
          try {
            if (r.path.startsWith('manifests/')) data = readFileSync(join(o.snapshotDir, r.path));
          } catch {
            data = null;
          }
          if (data) manifests++;
          else missingManifests++;
          ins.run(r.id, r.path, data);
        }
      }
      copied['snapshot_manifests'] = manifests;
      db.exec('CREATE TABLE arch.archive_info (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      const info = db.prepare('INSERT INTO arch.archive_info (key, value) VALUES (?, ?)');
      for (const [k, v] of Object.entries({
        format: LK_ARCHIVE_FORMAT,
        version: '1',
        created_at: new Date(createdAt).toISOString(),
        cutoff: new Date(cutoff).toISOString(),
        source: resolve(db.name),
        kept_snapshots: JSON.stringify(kept),
        counts: JSON.stringify(copied),
        missing_manifests: String(missingManifests),
        note: 'LegendKeeper-era history of the LK-Bridge database (OPS4, ADR 0137). The tables have the bridge database’s own schema; snapshot_manifests holds the snapshot store’s manifest files (gzipped JSON). The pieces’ bytes are in the snapshot store and its off-site copy only while a kept snapshot uses them.',
      }))
        info.run(k, v);
      if (missingManifests > 0)
        out(
          `  ${plural(missingManifests, 'snapshot manifest')} could not be read from ${o.snapshotDir}; their index rows are archived without them.`,
        );
    } catch (e) {
      try {
        db.exec('DETACH DATABASE arch');
      } catch {
        /* not attached */
      }
      db.pragma('foreign_keys = ON');
      rmSync(tmpDb, { force: true });
      throw e;
    }
    db.exec('DETACH DATABASE arch');
    db.pragma('foreign_keys = ON');
    phase('copy', `Phase 3/8, copy into ${tmpDb}: done`);

    // ---------------------------------------------------------------------------------------- 4. check
    const check = new Database(tmpDb, { readonly: true });
    try {
      const ok = check.pragma('integrity_check', { simple: true });
      if (ok !== 'ok') {
        check.close();
        rmSync(tmpDb, { force: true });
        return refuse(`the archive failed SQLite's integrity check (${String(ok)}); it was discarded.`);
      }
      for (const s of present) {
        const n = (check.prepare(`SELECT count(*) AS n FROM ${ident(s.table)}`).get() as { n: number }).n;
        if (n !== copied[s.table] || n !== reports.get(s.table)!.rows) {
          check.close();
          rmSync(tmpDb, { force: true });
          return refuse(
            `${s.table}: ${n} row(s) in the archive, ${copied[s.table]} copied, ${reports.get(s.table)!.rows} selected; it was discarded.`,
          );
        }
      }
    } finally {
      if (check.open) check.close();
    }
    phase('check', 'Phase 4/8, check: integrity_check ok, every table’s rows as selected');

    // ---------------------------------------------------------------------------------------- 5. compress
    const dbBytes = statSync(tmpDb).size;
    const plain = await hashFile(tmpDb);
    await pipeline(
      createReadStream(tmpDb),
      createGzip({ level: o.gzipLevel ?? 6 }),
      createWriteStream(gzPartial, { mode: 0o600 }),
    );
    fsyncFile(gzPartial);
    if ((await hashFile(gzPartial, true)) !== plain) {
      rmSync(gzPartial, { force: true });
      rmSync(tmpDb, { force: true });
      return refuse('the compressed archive did not read back as the archive; both were discarded.');
    }
    renameSync(gzPartial, gzPath);
    rmSync(tmpDb, { force: true });
    const gzBytes = statSync(gzPath).size;
    const gzSha = await hashFile(gzPath);
    phase(
      'compress',
      `Phase 5/8, compression: ${gzPath} (${fmtMb(gzBytes)} from ${fmtMb(dbBytes)}; read back and compared)`,
    );

    // ---------------------------------------------------------------------------------------- 6. record
    db.transaction(() => {
      db.prepare(
        `INSERT INTO lk_archive (id, file, path, cutoff, created_at, state, sha256, bytes, db_bytes, counts, kept_snapshots)
         VALUES (1, ?, ?, ?, ?, 'written', ?, ?, ?, ?, ?)`,
      ).run(
        basename(gzPath),
        gzPath,
        cutoff,
        createdAt,
        gzSha,
        gzBytes,
        dbBytes,
        JSON.stringify(copied),
        JSON.stringify(kept),
      );
      // A job's, proposal's or journal entry's project and principal go with it: an agent hears only of its own.
      db.exec(
        `INSERT OR IGNORE INTO lk_archive_ids (kind, id, project_id, principal_id)
           SELECT l.kind, l.id,
                  COALESCE(j.project_id, aj.project_id, p.project_id, w.project_id),
                  COALESCE(j.principal_id, aj.principal_id, p.principal_id, w.principal_id)
             FROM temp.lka l
             LEFT JOIN main.jobs j ON l.kind = 'job' AND j.id = l.id
             LEFT JOIN main.job_artifacts a ON l.kind = 'artifact' AND a.id = l.id
             LEFT JOIN main.jobs aj ON aj.id = a.job_id
             LEFT JOIN main.proposals p ON l.kind = 'proposal' AND p.id = l.id
             LEFT JOIN main.write_journal w ON l.kind = 'journal' AND w.id = CAST(l.id AS INTEGER)`,
      );
      if (tableExists(db, 'audit_log'))
        db.prepare(
          'INSERT INTO audit_log (at, actor, action, target, before, after) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(
          now(),
          'system',
          'lk_history.archive',
          gzPath,
          null,
          JSON.stringify({ path: gzPath, sha256: gzSha, bytes: gzBytes, cutoff, counts: copied, kept }),
        );
    })();
    phase('record', 'Phase 6/8, record: the archive and every archived id are recorded in the database');
  } else {
    if (!existsSync(record.path))
      return refuse(
        `the record says the archive is ${record.path}, but the file is not there. Put it back (from the off-site copy) before the rows are deleted.`,
      );
    out(
      `Continuing an interrupted run: the archive ${record.path} is written and recorded (state ${record.state}).`,
    );
    phase('record', 'Phases 3 to 6 done by the earlier run');
  }

  // ------------------------------------------------------------------------------------------ 7. delete
  db.prepare("UPDATE lk_archive SET state = 'deleting' WHERE id = 1").run();
  const deleted = new Map<string, number>();
  const add = (t: string, n: number) => deleted.set(t, (deleted.get(t) ?? 0) + n);
  let released = 0;
  const has = (t: string) => present.some((s) => s.table === t);
  const ids = (kind: ArchivedKind) =>
    (db.prepare('SELECT id FROM temp.lka WHERE kind = ? ORDER BY id').all(kind) as { id: string }[]).map(
      (r) => r.id,
    );
  const stmt = (sql: string) => db.prepare(sql);
  // Foreign keys stay on: a row the bridge still uses that points at one of these refuses the delete (the slice rolls
  // back, nothing is lost, and a second run continues from the record). Without statistics SQLite may look up each
  // parent's children through the project_id index (one project: every child row), which made each delete scan the
  // table (measured: 8.7 ms a job at 4,000 jobs, growing with the table). A sampled ANALYZE of the tables involved (what
  // the nightly PRAGMA optimize keeps up to date anyway) lets it use the job_id indexes: 0.06 ms a job at 16,000 jobs.
  {
    const t0 = performance.now();
    db.pragma('analysis_limit = 1000');
    for (const s of present) db.exec(`ANALYZE main.${ident(s.table)}`);
    out(
      `  statistics for the deletion (sampled ANALYZE of ${present.length} tables): ${((performance.now() - t0) / 1000).toFixed(1)} s`,
    );
  }
  {
    // Jobs, with everything that hangs from them.
    {
      const t0 = performance.now();
      const q = {
        items: has('job_artifact_items')
          ? stmt(
              'DELETE FROM job_artifact_items WHERE artifact_id IN (SELECT id FROM job_artifacts WHERE job_id = ?)',
            )
          : null,
        artifacts: has('job_artifacts') ? stmt('DELETE FROM job_artifacts WHERE job_id = ?') : null,
        steps: has('steps') ? stmt('DELETE FROM steps WHERE job_id = ?') : null,
        stops: has('job_stops') ? stmt('DELETE FROM job_stops WHERE job_id = ?') : null,
        reverts: has('job_reverts') ? stmt('DELETE FROM job_reverts WHERE job_id = ?') : null,
        direct: has('direct_writes') ? stmt('DELETE FROM direct_writes WHERE job_id = ?') : null,
        job: has('jobs') ? stmt('DELETE FROM jobs WHERE id = ?') : null,
      };
      const jobIds = ids('job');
      await inSlices(
        db,
        jobIds,
        sliceMs,
        (id) => {
          if (q.items) add('job_artifact_items', q.items.run(id).changes);
          if (q.artifacts) add('job_artifacts', q.artifacts.run(id).changes);
          if (q.steps) add('steps', q.steps.run(id).changes);
          if (q.stops) add('job_stops', q.stops.run(id).changes);
          if (q.reverts) add('job_reverts', q.reverts.run(id).changes);
          if (q.direct) add('direct_writes', q.direct.run(id).changes);
          if (q.job) add('jobs', q.job.run(id).changes);
        },
        (n) => out(`  jobs: ${n.toLocaleString('en-GB')} of ${jobIds.length.toLocaleString('en-GB')} …`),
      );
      released += await giveBack(db);
      out(
        `  jobs: ${plural(deleted.get('jobs') ?? 0, 'job')} deleted with their steps and artefacts (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
      );
    }
    // The write journal.
    if (has('write_journal')) {
      const t0 = performance.now();
      const targets = has('write_journal_targets')
        ? stmt('DELETE FROM write_journal_targets WHERE journal_id = ?')
        : null;
      const settled = has('write_reconciliations')
        ? stmt('DELETE FROM write_reconciliations WHERE journal_id = ?')
        : null;
      const entry = stmt('DELETE FROM write_journal WHERE id = ?');
      await inSlices(db, ids('journal').map(Number), sliceMs, (id) => {
        if (targets) add('write_journal_targets', targets.run(id).changes);
        if (settled) add('write_reconciliations', settled.run(id).changes);
        add('write_journal', entry.run(id).changes);
      });
      released += await giveBack(db);
      out(
        `  write journal: ${plural(deleted.get('write_journal') ?? 0, 'entry', 'entries')} deleted (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
      );
    }
    // Proposals.
    if (has('proposals')) {
      const t0 = performance.now();
      const ops = has('proposal_ops') ? stmt('DELETE FROM proposal_ops WHERE proposal_id = ?') : null;
      const p = stmt('DELETE FROM proposals WHERE id = ?');
      await inSlices(db, ids('proposal'), sliceMs, (id) => {
        if (ops) add('proposal_ops', ops.run(id).changes);
        add('proposals', p.run(id).changes);
      });
      released += await giveBack(db);
      out(
        `  proposals: ${plural(deleted.get('proposals') ?? 0, 'proposal')} deleted (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
      );
    }
    // The appraisal and audit history.
    {
      const t0 = performance.now();
      if (has('appraisal_runs')) {
        const run = stmt('SELECT project_id FROM appraisal_runs WHERE id = ?');
        const f = has('appraisal_findings')
          ? stmt('DELETE FROM appraisal_findings WHERE project_id = ? AND run_id = ?')
          : null;
        const r = stmt('DELETE FROM appraisal_runs WHERE id = ?');
        await inSlices(db, ids('appraisal_run'), sliceMs, (id) => {
          const p = run.get(id) as { project_id: string } | undefined;
          if (p && f) add('appraisal_findings', f.run(p.project_id, id).changes);
          add('appraisal_runs', r.run(id).changes);
        });
      }
      if (has('audit_findings')) {
        const f = stmt('DELETE FROM audit_findings WHERE id = ?');
        await inSlices(db, ids('audit_finding').map(Number), sliceMs, (id) =>
          add('audit_findings', f.run(id).changes),
        );
      }
      if (has('audit_runs')) {
        const r = stmt('DELETE FROM audit_runs WHERE id = ?');
        await inSlices(db, ids('audit_run'), sliceMs, (id) => add('audit_runs', r.run(id).changes));
      }
      released += await giveBack(db);
      out(
        `  appraisal and audits: ${plural((deleted.get('appraisal_runs') ?? 0) + (deleted.get('audit_runs') ?? 0), 'run')} and ${plural((deleted.get('appraisal_findings') ?? 0) + (deleted.get('audit_findings') ?? 0), 'finding')} deleted (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
      );
    }
    // Snapshots: out of the page index first (as retention does), then their rows, then their manifest files.
    if (has('snapshots')) {
      const t0 = performance.now();
      const index = new SnapshotPageIndex(db);
      const pathOf = stmt('SELECT path FROM snapshots WHERE id = ?');
      const pagesLeft = has('snapshot_page_snapshots')
        ? stmt('SELECT count(*) AS n FROM snapshot_page_snapshots WHERE snapshot_id = ?')
        : null;
      const pieces = has('snapshot_pieces')
        ? stmt(
            'DELETE FROM snapshot_pieces WHERE rowid IN (SELECT rowid FROM snapshot_pieces WHERE snapshot_id = ? LIMIT ?)',
          )
        : null;
      const missing = has('snapshot_missing')
        ? stmt('DELETE FROM snapshot_missing WHERE snapshot_id = ?')
        : null;
      const copies = has('delete_copies') ? stmt('DELETE FROM delete_copies WHERE snapshot_id = ?') : null;
      const snap = stmt('DELETE FROM snapshots WHERE id = ?');
      const snapIds = ids('snapshot');
      let manifestsRemoved = 0;
      let lastProgress = performance.now();
      for (let i = 0; i < snapIds.length; i++) {
        const id = snapIds[i]!;
        const path = (pathOf.get(id) as { path: string } | undefined)?.path ?? null;
        const pagesBefore = pagesLeft ? (pagesLeft.get(id) as { n: number }).n : 0;
        await index.forget(id);
        add('snapshot_page_snapshots', pagesBefore);
        if (pieces) {
          let batch = 2000;
          for (;;) {
            const t1 = performance.now();
            const n = pieces.run(id, batch).changes;
            add('snapshot_pieces', n);
            const ms = performance.now() - t1;
            if (ms > sliceMs * 2 && batch > 100) batch = Math.floor(batch / 2);
            else if (ms < sliceMs / 2 && batch < 50_000) batch *= 2;
            await yieldToLoop();
            if (n === 0) break;
          }
        }
        db.transaction(() => {
          if (missing) add('snapshot_missing', missing.run(id).changes);
          if (copies) add('delete_copies', copies.run(id).changes);
          add('snapshots', snap.run(id).changes);
        })();
        if (path?.startsWith('manifests/') && !path.includes('..')) {
          const file = join(o.snapshotDir, path);
          if (existsSync(file)) {
            rmSync(file, { force: true });
            manifestsRemoved++;
          }
        }
        if (performance.now() - lastProgress > 10_000) {
          out(`  snapshots: ${i + 1} of ${snapIds.length} …`);
          lastProgress = performance.now();
        }
        await yieldToLoop();
      }
      if (has('snapshot_runs')) {
        const runPages = has('snapshot_run_pages')
          ? stmt('DELETE FROM snapshot_run_pages WHERE run_id = ?')
          : null;
        const run = stmt('DELETE FROM snapshot_runs WHERE id = ?');
        await inSlices(db, ids('snapshot_run'), sliceMs, (id) => {
          if (runPages) add('snapshot_run_pages', runPages.run(id).changes);
          add('snapshot_runs', run.run(id).changes);
        });
      }
      released += await giveBack(db);
      out(
        `  snapshots: ${plural(deleted.get('snapshots') ?? 0, 'snapshot')} deleted, with ${plural(manifestsRemoved, 'manifest file')} from the snapshot store; the pieces only they used are collected by the nightly snapshot retention (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
      );
    }
  }
  // Nothing left pointing at a row that went (each table's foreign keys, checked once): with the keys on this cannot
  // happen, so anything here is a fault, and the run stops before it reports success.
  const dangling = new Map<string, number>();
  for (const t of tablesWithKeysTo(db, new Set(present.map((x) => x.table)))) {
    const n = db.prepare(`PRAGMA foreign_key_check(${ident(t)})`).all().length;
    if (n > 0) dangling.set(t, n);
  }
  if (dangling.size > 0)
    throw new Error(
      `rows still point at archived rows: ${[...dangling].map(([t, n]) => `${t} ${n}`).join(', ')} (PRAGMA foreign_key_check). Nothing was lost (every archived row is in the archive); the database needs looking at before the archive is finished.`,
    );
  else out('  foreign keys: no row points at an archived one (foreign_key_check)');
  db.pragma('wal_checkpoint(TRUNCATE)');

  const tables: TableReport[] = [];
  for (const s of present) {
    const r = reports.get(s.table)!;
    tables.push({ ...r, rows: deleted.get(s.table) ?? 0, bytesAfter: treeBytes(db, s.table) });
  }
  for (const t of tables)
    out(
      `  ${t.table}: ${plural(t.rows, 'row')} deleted, ${t.bytesBefore === null || t.bytesAfter === null ? '?' : fmtMb(t.bytesBefore - t.bytesAfter)} (${fmtMb(t.bytesBefore)} → ${fmtMb(t.bytesAfter)})`,
    );
  const freedInside = tables.reduce(
    (a, t) => a + (t.bytesBefore !== null && t.bytesAfter !== null ? t.bytesBefore - t.bytesAfter : 0),
    0,
  );
  phase('delete', `Phase 7/8, deletion: ${fmtMb(freedInside)} of tables and indexes freed`);

  // ------------------------------------------------------------------------------------------ 8. space
  let vacuumSeconds: number | null = null;
  const fileAfter = statSync(db.name, { throwIfNoEntry: false })?.size ?? null;
  if (mode === 'incremental') {
    phase(
      'space',
      `Phase 8/8, space: incremental auto-vacuum gave ${fmtMb(released)} back to the file system as the rows went; bridge.db is now ${fmtMb(fileAfter)}`,
    );
  } else {
    const pageSize = db.pragma('page_size', { simple: true }) as number;
    const free = (db.pragma('freelist_count', { simple: true }) as number) * pageSize;
    const remaining = Math.max(0, (fileAfter ?? 0) - free);
    vacuumSeconds = vacuumSecondsFor(remaining);
    phase(
      'space',
      `Phase 8/8, space: this database has no incremental auto-vacuum (${mode}), so the file keeps its size (${fmtMb(fileAfter)}, of which ${fmtMb(free)} is now free inside it and reused by later writes). To give it back, once, with the bridge stopped: npm run db:vacuum -- --db ${db.name} (runbook, "Reclaiming the database's space"); expected about ${vacuumSeconds} s for the ${fmtMb(remaining)} left`,
    );
  }

  const result = {
    tables: tables.map((t) => ({
      table: t.table,
      rows: t.rows,
      bytesBefore: t.bytesBefore,
      bytesAfter: t.bytesAfter,
    })),
    phases,
    autoVacuum: mode,
    releasedBytes: released,
    vacuumSeconds,
  };
  db.prepare("UPDATE lk_archive SET state = 'done', finished_at = ?, result = ? WHERE id = 1").run(
    now(),
    JSON.stringify(result),
  );
  db.exec('DROP TABLE IF EXISTS temp.lka');
  out(
    `ARCHIVE DONE: ${gzPath}. LegendKeeper's history before ${londonDate(createdAt)} has left the database; the off-site copy sends the file once and keeps it.`,
  );
  return { ...base, code: 0, state: 'done', file: gzPath, tables, releasedBytes: released, vacuumSeconds };
}

/** `npm run db:archive-lk [-- --dry-run] [--before ISO] [--db FILE] [--backup-dir DIR] [--snapshot-dir DIR]`. */
async function main(argv: string[]): Promise<number> {
  const out = (l: string) => process.stdout.write(`${l}\n`);
  const args = [...argv];
  const opt = (name: string): string | undefined => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const flag = (name: string): boolean => {
    const i = args.indexOf(name);
    if (i < 0) return false;
    args.splice(i, 1);
    return true;
  };
  const dryRun = flag('--dry-run');
  const before = opt('--before');
  const envFile = opt('--env-file') ?? process.env.LKB_ENV_FILE ?? DEFAULT_ENV_FILE;
  const env = readEnvFileValues(envFile, ['DB_PATH', 'BACKUP_DIR', 'SNAPSHOT_DIR']);
  const dbPath = opt('--db') ?? process.env.DB_PATH ?? env.DB_PATH ?? './data/bridge.db';
  const backupDir = opt('--backup-dir') ?? env.BACKUP_DIR ?? join(dirname(dbPath), 'backups');
  const snapshotDir = opt('--snapshot-dir') ?? env.SNAPSHOT_DIR ?? join(dirname(dbPath), 'snapshots');
  if (args.length > 0) {
    out(
      `usage: npm run db:archive-lk -- [--dry-run] [--before <ISO time>] [--db FILE] [--backup-dir DIR] [--snapshot-dir DIR] (unknown: ${args.join(' ')})`,
    );
    return 2;
  }
  if (typeof process.getuid === 'function' && process.getuid() === 0 && !process.env.LKB_ALLOW_ROOT) {
    out(
      'Run this as lkbridge, not root: sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run db:archive-lk',
    );
    return 1;
  }
  let cutoff: number | undefined;
  if (before !== undefined) {
    cutoff = Date.parse(before);
    if (!Number.isFinite(cutoff)) {
      out(`--before takes a time such as 2026-12-14T22:29:00Z, not "${before}".`);
      return 2;
    }
  }
  if (!existsSync(dbPath)) {
    out(`ERROR: no bridge database at ${dbPath}.`);
    return 1;
  }
  const db = openDatabase(dbPath);
  try {
    const t0 = performance.now();
    const r = await archiveLkHistory({
      db,
      backupDir,
      snapshotDir,
      ...(cutoff !== undefined ? { cutoff } : {}),
      dryRun,
      out,
    });
    out(`Total time: ${((performance.now() - t0) / 1000).toFixed(1)} s.`);
    return r.code;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      process.stderr.write(`ERROR: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(1);
    },
  );
}
