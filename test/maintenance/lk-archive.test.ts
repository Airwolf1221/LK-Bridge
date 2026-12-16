/**
 * OPS4 (ADR 0136, part 5): LegendKeeper's history leaves bridge.db (`npm run db:archive-lk`, src/db/lk-archive.ts). On a
 * fixture database built through the real migrations, in temporary directories: every archived row is in the archive
 * file, which opens and passes its integrity check; nothing current is touched; a second run changes nothing; a dry
 * run changes nothing; a database without incremental auto-vacuum is told the one-time vacuum; the last full snapshot is
 * kept through every retention prune; and the readers of what went say where it went.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/open.js';
import { ARCHIVE_TABLES, archiveLkHistory, type ArchiveOutcome } from '../../src/db/lk-archive.js';
import {
  archivedAnswer,
  archivedIn,
  LK_ARCHIVED,
  LkArchiveView,
  lkArchiveRecord,
  lkHistoryNote,
  withArchivedNote,
} from '../../src/db/lk-archive-record.js';
import { DEFAULT_SNAPSHOT_SETTINGS } from '../../src/config/tools.js';
import { SnapshotService, type SnapshotServiceOptions } from '../../src/snapshots/service.js';
import { AGENT, AFTER, makeFixture, P, type Fixture } from './lk-archive-fixture.js';

const NOW = Date.UTC(2026, 11, 16, 12);
const FILE = 'lk-archive-2026-12-16.db.gz';
const ARCHIVED_TABLES = new Set(ARCHIVE_TABLES.map((t) => t.table));
/** What the archive itself writes (its record and audit entry), and the page index it keeps in step. */
const BOOKKEEPING = new Set([
  'lk_archive',
  'lk_archive_ids',
  'audit_log',
  'snapshot_pages',
  'snapshot_hash_refs',
  'snapshot_totals',
  'sqlite_sequence',
  'sqlite_stat1',
  'sqlite_stat4',
]);

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'lkb-lk-archive-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const tables = (db: Db): string[] =>
  (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
      name: string;
    }[]
  ).map((r) => r.name);

/** Every row of `table`, as sorted JSON. */
const rowsOf = (db: Db, table: string, where = '1'): string[] =>
  db
    .prepare(`SELECT * FROM "${table}" WHERE ${where}`)
    .all()
    .map((r) => JSON.stringify(r))
    .sort();

const dump = (db: Db, skip: ReadonlySet<string> = new Set()) =>
  Object.fromEntries(
    tables(db)
      .filter((t) => !skip.has(t))
      .map((t) => [t, rowsOf(db, t)]),
  );

const run = (f: Fixture, o: { dryRun?: boolean } = {}) => {
  const lines: string[] = [];
  return archiveLkHistory({
    db: f.db,
    backupDir: f.backupDir,
    snapshotDir: f.snapshotDir,
    now: () => NOW,
    out: (l) => lines.push(l),
    ...o,
  }).then((outcome) => ({ outcome, lines }));
};

/** The rows the archive must hold, by table, read before it ran (each spec's own selection, over the fixture's ids). */
function expectedRows(f: Fixture): Record<string, string[]> {
  const ids = (xs: readonly (string | number)[]) => xs.map((x) => `'${String(x)}'`).join(', ');
  const jobs = ids(f.archived.jobs);
  const snaps = ids(f.archived.snapshots);
  const journal = f.archived.journal.join(', ');
  const where: Record<string, string> = {
    jobs: `id IN (${jobs})`,
    steps: `job_id IN (${jobs})`,
    job_artifacts: `job_id IN (${jobs})`,
    job_artifact_items: `artifact_id IN (SELECT id FROM job_artifacts WHERE job_id IN (${jobs}))`,
    job_stops: `job_id IN (${jobs})`,
    job_reverts: `job_id IN (${jobs})`,
    direct_writes: `job_id IN (${jobs})`,
    write_journal: `id IN (${journal})`,
    write_journal_targets: `journal_id IN (${journal})`,
    write_reconciliations: `journal_id IN (${journal})`,
    proposals: `id IN (${ids(f.archived.proposals)})`,
    proposal_ops: `proposal_id IN (${ids(f.archived.proposals)})`,
    appraisal_runs: `id IN (${ids(f.archived.appraisalRuns)})`,
    appraisal_findings: `run_id IN (${ids(f.archived.appraisalRuns)})`,
    audit_runs: `id IN (${ids(f.archived.auditRuns)})`,
    audit_findings: `first_seen_run IN (${ids(f.archived.auditRuns)})`,
    snapshots: `id IN (${snaps})`,
    snapshot_pieces: `snapshot_id IN (${snaps})`,
    snapshot_page_snapshots: `snapshot_id IN (${snaps})`,
    snapshot_missing: `snapshot_id IN (${snaps})`,
    delete_copies: `snapshot_id IN (${snaps})`,
    snapshot_runs: `id IN (${ids(f.archived.snapshotRuns)})`,
    snapshot_run_pages: `run_id IN (${ids(f.archived.snapshotRuns)})`,
  };
  for (const t of ARCHIVED_TABLES) expect(where[t], `the test knows ${t}`).toBeDefined();
  return Object.fromEntries(Object.entries(where).map(([t, w]) => [t, rowsOf(f.db, t, w)]));
}

describe('the LegendKeeper-era archive', () => {
  let f: Fixture;
  let expected: Record<string, string[]>;
  let keptBefore: Record<string, string[]>;
  let untouchedBefore: Record<string, string[]>;
  let auditBefore: string[];
  let outcome: ArchiveOutcome;
  let lines: string[];

  beforeAll(async () => {
    f = await makeFixture(tempDir());
    expected = expectedRows(f);
    // The archived tables' rows that stay (everything not expected to go).
    keptBefore = Object.fromEntries(
      [...ARCHIVED_TABLES].map((t) => [t, rowsOf(f.db, t).filter((r) => !expected[t]!.includes(r))]),
    );
    untouchedBefore = dump(f.db, new Set([...ARCHIVED_TABLES, ...BOOKKEEPING]));
    auditBefore = rowsOf(f.db, 'audit_log');
    ({ outcome, lines } = await run(f));
  });

  it('runs to the end, printing one line per phase with its time', () => {
    expect(outcome).toMatchObject({ code: 0, state: 'done', autoVacuum: 'incremental', vacuumSeconds: null });
    for (let n = 1; n <= 8; n++)
      expect(
        lines.some((l) => new RegExp(`^Phase ${n}/8, .*\\(\\d+\\.\\d s\\)$`).test(l)),
        `phase ${n}`,
      ).toBe(true);
    expect(lines.at(-1)).toMatch(/^ARCHIVE DONE: .*lk-archive-2026-12-16\.db\.gz/);
    // Each table's rows and megabytes.
    expect(lines).toContainEqual(expect.stringMatching(/^ {2}steps: 120 rows deleted, \d+\.\d MB \(/));
  });

  it('writes lk-archive-<date>.db.gz beside the backups, private, and nothing else', () => {
    expect(readdirSync(f.backupDir)).toEqual([FILE]);
    expect(statSync(join(f.backupDir, FILE)).mode & 0o777).toBe(0o600);
  });

  it('holds every archived row, and opens and passes its integrity check', () => {
    const plain = join(tempDir(), 'archive.db');
    writeFileSync(plain, gunzipSync(readFileSync(join(f.backupDir, FILE))));
    const a = new Database(plain, { readonly: true });
    try {
      expect(a.pragma('integrity_check', { simple: true })).toBe('ok');
      for (const t of ARCHIVED_TABLES) {
        expect(rowsOf(a, t), t).toEqual(expected[t]);
        expect(
          expected[t]!.length + (t === 'snapshot_missing' ? 1 : 0),
          `${t} has rows to test`,
        ).toBeGreaterThan(0);
      }
      // The snapshots' manifest files, and what the file is.
      expect(
        (
          a.prepare('SELECT snapshot_id FROM snapshot_manifests ORDER BY snapshot_id').all() as {
            snapshot_id: string;
          }[]
        ).map((r) => r.snapshot_id),
      ).toEqual([...f.archived.snapshots].sort());
      const info = Object.fromEntries(
        (a.prepare('SELECT key, value FROM archive_info').all() as { key: string; value: string }[]).map(
          (r) => [r.key, r.value],
        ),
      );
      expect(info).toMatchObject({ format: 'lk-bridge-lk-archive' });
    } finally {
      a.close();
    }
  });

  it('deletes what it archived, and leaves every current row as it was', () => {
    for (const t of ARCHIVED_TABLES) expect(rowsOf(f.db, t), t).toEqual(keptBefore[t]);
    // Post-switch-over jobs, the running job, the pending proposal, the kept snapshot, the tool-call audit, budget
    // samples, off-site runs, art imports, backups: every table but the archived ones is exactly as it was.
    expect(dump(f.db, new Set([...ARCHIVED_TABLES, ...BOOKKEEPING]))).toEqual(untouchedBefore);
    // The dashboard's audit log: one entry more (the archive's), every earlier one unchanged.
    const audit = rowsOf(f.db, 'audit_log');
    expect(audit.filter((r) => !auditBefore.includes(r))).toEqual([
      expect.stringContaining('"action":"lk_history.archive"'),
    ]);
    for (const id of f.kept.jobs)
      expect(f.db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(id), id).toBeTruthy();
    expect(existsSync(join(f.snapshotDir, 'manifests', P, `${f.kept.snapshot}.json.gz`))).toBe(true);
    for (const id of f.archived.snapshots)
      expect(existsSync(join(f.snapshotDir, 'manifests', P, `${id}.json.gz`)), id).toBe(false);
  });

  it('keeps the page index in step with the snapshots that are left', () => {
    const orphans = f.db
      .prepare(
        'SELECT count(*) AS n FROM snapshot_page_snapshots WHERE snapshot_id NOT IN (SELECT id FROM snapshots)',
      )
      .get() as { n: number };
    expect(orphans.n).toBe(0);
    const pages = f.db.prepare('SELECT page_id, snapshots, last_snapshot_id FROM snapshot_pages').all() as {
      page_id: string;
      snapshots: number;
      last_snapshot_id: string;
    }[];
    expect(pages.length).toBeGreaterThan(0);
    for (const p of pages) {
      expect(p, p.page_id).toMatchObject({ snapshots: 1, last_snapshot_id: f.kept.snapshot });
    }
    const refs = (
      f.db.prepare('SELECT sha256 FROM snapshot_hash_refs WHERE refs > 0 ORDER BY sha256').all() as {
        sha256: string;
      }[]
    ).map((r) => r.sha256);
    const used = (
      f.db
        .prepare(
          "SELECT DISTINCT sha256 FROM snapshot_pieces WHERE sha256 IS NOT NULL AND sha256 <> '' ORDER BY sha256",
        )
        .all() as { sha256: string }[]
    ).map((r) => r.sha256);
    expect(refs).toEqual(used);
  });

  it('records the archive, each id with its project and principal', () => {
    const r = lkArchiveRecord(f.db)!;
    expect(r).toMatchObject({ file: FILE, state: 'done', createdAt: NOW, keptSnapshots: [f.kept.snapshot] });
    expect(
      f.db
        .prepare("SELECT project_id, principal_id FROM lk_archive_ids WHERE kind = 'job' AND id = ?")
        .get(f.archived.jobs[0]),
    ).toEqual({
      project_id: P,
      principal_id: AGENT,
    });
  });

  it('a second run changes nothing', async () => {
    const before = dump(f.db);
    const files = readdirSync(f.backupDir);
    const again = await run(f);
    expect(again.outcome.state).toBe('already');
    expect(again.lines.join('\n')).toMatch(/Already archived on 16 December 2026/);
    expect(dump(f.db)).toEqual(before);
    expect(readdirSync(f.backupDir)).toEqual(files);
  });

  it('the readers of what went say where it went, and to an agent only of its own', () => {
    const job = f.archived.jobs[0]!;
    expect(archivedIn(f.db, 'job', job)).not.toBeNull();
    expect(archivedIn(f.db, 'job', f.kept.jobs[0]!)).toBeNull();
    expect(archivedIn(f.db, 'journal', f.archived.journal[0]!)).not.toBeNull();
    expect(archivedIn(f.db, 'proposal', f.archived.proposals[0]!)).not.toBeNull();
    expect(archivedIn(f.db, 'artifact', `${job}_a0`)).not.toBeNull();
    expect(archivedIn(f.db, 'job', job, { projectId: P, principalId: AGENT })).not.toBeNull();
    expect(archivedIn(f.db, 'job', job, { projectId: P, principalId: 'grant_other' })).toBeNull();
    expect(archivedIn(f.db, 'job', job, { projectId: 'proj_other' })).toBeNull();
    const a = archivedAnswer(f.db, 'job', job, `Job ${job}`)!;
    expect(a).toMatchObject({ code: LK_ARCHIVED, file: FILE });
    expect(a.message).toBe(
      `Job ${job} is LegendKeeper-era history, archived on 16 December 2026 in ${FILE} (beside the backups); it is no longer in the bridge’s database.`,
    );
    expect(
      withArchivedNote(f.db, 'proposal', f.archived.proposals[0]!, 'Proposal p', 'No proposal p'),
    ).toMatch(/^No proposal p\. Proposal p is LegendKeeper-era history/);
    expect(withArchivedNote(f.db, 'proposal', 'prop_never', 'Proposal p', 'No proposal p')).toBe(
      'No proposal p',
    );
    const session = new LkArchiveView(f.db).session();
    expect(session.lkArchive?.note).toBe(lkHistoryNote(lkArchiveRecord(f.db)!));
    expect(session.lkArchive?.note).toMatch(
      /^LegendKeeper’s history before 16 December 2026 is archived in lk-archive-2026-12-16\.db\.gz/,
    );
    expect(session.snapshotNote).toBe(
      'The nightly full LegendKeeper snapshot has stopped (OPS4); the last full one, of 15 December 2026, is kept, whatever the snapshot retention says.',
    );
  });

  it('a database without the archive answers as before', () => {
    const plain: Db = new Database(':memory:');
    expect(lkArchiveRecord(plain)).toBeNull();
    expect(archivedIn(plain, 'job', 'x')).toBeNull();
    expect(withArchivedNote(plain, 'job', 'x', 'Job x', 'No job x')).toBe('No job x');
  });

  it('keeps the last full snapshot through every retention prune', async () => {
    const service = (now: number) =>
      new SnapshotService({
        db: f.db,
        dbPath: f.dbPath,
        now: () => now,
        settings: {
          ...DEFAULT_SNAPSHOT_SETTINGS,
          dataDir: f.snapshotDir,
          keepFullDays: 0,
          keepWeekly: 0,
          keepDays: 0,
        },
      } as unknown as SnapshotServiceOptions);
    const pieces = () =>
      (
        f.db
          .prepare('SELECT count(*) AS n FROM snapshot_pieces WHERE snapshot_id = ?')
          .get(f.kept.snapshot) as {
          n: number;
        }
      ).n;
    const n = pieces();
    expect(n).toBeGreaterThan(0);
    // Retention at its shortest, a year on.
    await service(AFTER + 365 * 86_400_000).prune();
    expect(f.db.prepare('SELECT id FROM snapshots').all()).toEqual([{ id: f.kept.snapshot }]);
    // Even when verification has marked it partial and a newer complete full snapshot exists (the newest-complete rule
    // alone would let it go): the archive's record pins it.
    f.db.prepare("UPDATE snapshots SET state = 'partial' WHERE id = ?").run(f.kept.snapshot);
    f.db
      .prepare(
        `INSERT INTO snapshots (id, project_id, kind, state, taken_at, started_at, pages, pieces, path)
         VALUES ('full_newer', ?, 'full', 'complete', ?, ?, 0, 0, 'manifests/${P}/full_newer.json.gz')`,
      )
      .run(P, AFTER + 2 * 86_400_000, AFTER + 2 * 86_400_000);
    await service(AFTER + 400 * 86_400_000).prune();
    expect(f.db.prepare('SELECT 1 FROM snapshots WHERE id = ?').get(f.kept.snapshot)).toBeTruthy();
    expect(pieces()).toBe(n);
    expect(existsSync(join(f.snapshotDir, 'manifests', P, `${f.kept.snapshot}.json.gz`))).toBe(true);
  });
});

describe('a dry run', () => {
  it('reports the tables and sizes, and changes nothing', async () => {
    const f = await makeFixture(tempDir());
    const before = dump(f.db);
    const { outcome, lines } = await run(f, { dryRun: true });
    expect(outcome.state).toBe('dry-run');
    expect(lines).toContainEqual(expect.stringMatching(/^ {2}write_journal: 40 rows, about \d+\.\d MB/));
    expect(dump(f.db)).toEqual(before);
    expect(readdirSync(f.backupDir)).toEqual([]);
    expect(lkArchiveRecord(f.db)).toBeNull();
  });
});

describe('a database without incremental auto-vacuum', () => {
  it('archives all the same, and gives the one-time vacuum with its expected time', async () => {
    const f = await makeFixture(tempDir(), { autoVacuum: 'none' });
    expect(f.db.pragma('auto_vacuum', { simple: true })).toBe(0);
    const { outcome, lines } = await run(f);
    expect(outcome).toMatchObject({ state: 'done', autoVacuum: 'none' });
    expect(outcome.vacuumSeconds).not.toBeNull();
    expect(lines.join('\n')).toMatch(/npm run db:vacuum/);
    expect(lines.join('\n')).toMatch(/no incremental auto-vacuum/i);
  });
});
