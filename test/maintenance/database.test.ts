/**
 * OPS2 (ADR 0112): the database prunes, the vacuum after them, and every reader of what they delete, tested against a
 * pruned database (fixtures and the mock LegendKeeper only).
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/db/open.js';
import { runMigrations } from '../../src/db/migrate.js';
import { vacuumDatabase } from '../../src/db/vacuum.js';
import { DatabaseUpkeep, type DatabaseUpkeepSettings } from '../../src/maintenance/database.js';
import { harness, origin, PROJECT, queue, type EngineHandle, type Harness } from '../jobs/helpers.js';

const DAY = 86_400_000;
const SETTINGS: DatabaseUpkeepSettings = {
  budgetSampleRetentionDays: 14,
  retagRunsKept: 3,
  journal: { retentionDays: 30, maxBytes: 2 * 1024 ** 3 },
};

let h: Harness | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await h?.close();
  h = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function upkeep(db: Db, now: number, s: Partial<DatabaseUpkeepSettings> = {}): DatabaseUpkeep {
  return new DatabaseUpkeep({
    db,
    settings: { ...SETTINGS, ...s },
    now: () => now,
    batchRows: 7,
    measure: 'inline',
  });
}

/** A stored result (a finished read job with a result artefact), as a maintenance run or a large tool result makes. */
function stored(e: EngineHandle, n: number, failure = false) {
  return e.engine.recordResult({
    project: PROJECT,
    opId: 'test.read',
    params: { query: { n } },
    value: { rows: Array.from({ length: 50 }, (_, i) => `row ${n}.${i} ${'x'.repeat(40)}`) },
    origin,
    ...(failure ? { failure: { code: 'BOOM', message: 'it failed' } } : {}),
  });
}

async function engineWithJobs() {
  h = await harness();
  const e = h.newEngine();
  const t0 = h.clock.now();
  const read = stored(e, 1);
  const failed = stored(e, 2, true);
  const resumable = stored(e, 3, true);
  e.db
    .prepare(
      `UPDATE jobs SET options = json_object('resumable', json_object('kind', 'package')) WHERE id = ?`,
    )
    .run(resumable.jobId);
  const uncertain = stored(e, 4);
  e.db.prepare('UPDATE jobs SET uncertain = 1 WHERE id = ?').run(uncertain.jobId);
  const unreviewed = stored(e, 5);
  e.db
    .prepare(
      `INSERT INTO direct_writes (job_id, project_id, principal_id, profile, tool, created_at)
       VALUES (?, ?, 'agent', 'default', 'write_page', ?)`,
    )
    .run(unreviewed.jobId, PROJECT, t0);
  const lmr = stored(e, 6);
  e.db.prepare(`UPDATE steps SET op_id = 'bridge.lmr' WHERE job_id = ?`).run(lmr.jobId);
  // A real write job, run against the mock LegendKeeper.
  const { jobId: write } = await queue(e.engine, {
    project: PROJECT,
    kind: 'batch_ops',
    origin,
    steps: [{ op: 'createResource', params: { body: { name: 'Kept' } } }],
  });
  await h.drive(e, () => e.engine.queries.getJob(PROJECT, write)?.status === 'succeeded');
  // A read job with a journal entry still held (the prune never touches a job in the journal).
  const inJournal = stored(e, 7);
  e.db
    .prepare(
      `INSERT INTO write_journal (project_id, at, job_id, step_no, op_id, risk, target_kind, bytes, outcome)
       VALUES (?, ?, ?, 1, 'test.read', 'safe', 'resource', 10, 'applied')`,
    )
    .run(PROJECT, t0, inJournal.jobId);
  return { e, t0, read, failed, resumable, uncertain, unreviewed, lmr, write, inJournal };
}

describe('budget samples', () => {
  it('deletes the samples older than the retention, in batches, and reports the table, rows and space', async () => {
    h = await harness();
    const e = h.newEngine();
    const now = h.clock.now();
    const ins = e.db.prepare('INSERT INTO budget_samples (project_id, at, data) VALUES (?, ?, ?)');
    for (let i = 0; i < 40; i++)
      ins.run(PROJECT, now - (i < 30 ? 20 : 1) * DAY - i, JSON.stringify({ pad: 'y'.repeat(900) }));
    const r = await upkeep(e.db, now).pruneBudgetSamples();
    expect(r.removed).toHaveLength(1);
    expect(r.removed[0]).toMatchObject({ table: 'budget_samples', rows: 30, how: 'deleted' });
    expect(r.removed[0]!.bytes).toBeGreaterThan(30 * 900);
    expect(r.cutoff).toBe(now - 14 * DAY);
    expect(r.summary).toMatch(/deleted 30 rows from budget_samples .* older than 14 days/);
    expect(e.engine.queries.listBudgetSamples(PROJECT, {})).toHaveLength(10);
    // The Budgets page's 48 hours are untouched, and the result is kept for the Database card.
    expect(upkeep(e.db, now).lastResults().prunes['budget-samples']).toMatchObject({ summary: r.summary });
  });
});

describe('finished jobs', () => {
  it('empties only finished jobs that wrote nothing, past the journal window, and says what it kept and why', async () => {
    const f = await engineWithJobs();
    const u = upkeep(f.e.db, f.t0 + 40 * DAY);
    // As the journal prune would have done by day 30: the write job's undo information has gone. It is still kept,
    // because it wrote (Revert of a create reads its steps, not the journal).
    f.e.db.prepare('DELETE FROM write_journal WHERE job_id = ?').run(f.write);
    const artBefore = f.e.db.prepare('SELECT COUNT(*) AS n FROM job_artifacts').get() as { n: number };
    const r = await u.pruneJobPayloads();
    expect(r.kept).toEqual({ resumable: 1, uncertain: 1, unreviewed: 1, wrote: 2, inJournal: 1 });
    const jobs = r.removed.find((t) => t.table === 'jobs')!;
    expect(jobs.rows).toBe(2); // the plain read and the failed (not resumable) read
    expect(r.removed.find((t) => t.table === 'job_artifacts')!.rows).toBe(2);
    expect(r.summary).toMatch(/emptied 2 jobs .* deleted 2 rows from job_artifacts/);
    expect(r.summary).toMatch(/Kept: .*that can be resumed.*with an uncertain step/);
    const artAfter = f.e.db.prepare('SELECT COUNT(*) AS n FROM job_artifacts').get() as { n: number };
    expect(artBefore.n - artAfter.n).toBe(2);
    // The rows stay: the Jobs page's history.
    const read = f.e.engine.queries.getJob(PROJECT, f.read.jobId)!;
    expect(read.status).toBe('succeeded');
    expect(read.payloadsPrunedAt).toBe(f.t0 + 40 * DAY);
    expect(read.result).toMatchObject({ resultArtifactId: f.read.artifactId });
    expect(read.steps).toHaveLength(1);
    expect(read.steps[0]).toMatchObject({
      status: 'succeeded',
      opId: 'test.read',
      params: null,
      resultSummary: null,
    });
    // A second run finds nothing new.
    const again = await u.pruneJobPayloads();
    expect(again.removed.find((t) => t.table === 'jobs')!.rows).toBe(0);
  });

  it('touches nothing inside the window', async () => {
    const f = await engineWithJobs();
    const r = await upkeep(f.e.db, f.t0 + 10 * DAY).pruneJobPayloads();
    expect(r.removed.every((t) => t.rows === 0)).toBe(true);
    expect(r.kept).toEqual({});
  });

  it('follows the size cap when it has cut the journal shorter than its retention', async () => {
    const f = await engineWithJobs();
    const u = upkeep(f.e.db, f.t0 + 10 * DAY, { journal: { retentionDays: 30, maxBytes: 5 } });
    // The journal is at its cap (10 bytes held, 5 allowed): its window starts at its oldest entry (t0).
    expect(u.journalWindowStart()).toEqual({ cutoff: f.t0, by: 'size' });
  });

  describe('every reader, on a pruned database', () => {
    it('stepRecords and stepParams give empty values, never a crash; a kept write job keeps everything', async () => {
      const f = await engineWithJobs();
      await upkeep(f.e.db, f.t0 + 40 * DAY).pruneJobPayloads();
      expect(f.e.engine.stepRecords(PROJECT, f.read.jobId)).toEqual([
        expect.objectContaining({ params: {}, result: null }),
      ]);
      // Review and Revert read a write job's steps (src/review/service.ts record, targets.ts): untouched.
      const w = f.e.engine.stepRecords(PROJECT, f.write)!;
      expect(w[0]!.params).toMatchObject({ body: { name: 'Kept' } });
      expect(w[0]!.result).not.toBeNull();
      // The later-LMR scan (review/service.ts laterLmr) reads bridge.lmr steps: kept.
      expect(f.e.engine.stepRecords(PROJECT, f.lmr.jobId)![0]!.params).toMatchObject({ query: { n: 6 } });
      // A resumable job keeps its payloads (src/resume).
      expect(f.e.engine.stepRecords(PROJECT, f.resumable.jobId)![0]!.params).toMatchObject({
        query: { n: 3 },
      });
    });

    it('a pruned job is never retried or resumed, saying why', async () => {
      const f = await engineWithJobs();
      await upkeep(f.e.db, f.t0 + 40 * DAY).pruneJobPayloads();
      expect(() => f.e.engine.controls.retryStep(PROJECT, f.failed.jobId, 1)).toThrow(
        /deleted by the nightly database prune .* cannot be retried or resumed/,
      );
      expect(() => f.e.engine.controls.resumeStopped(PROJECT, f.failed.jobId)).toThrow(
        /nightly database prune/,
      );
    });

    it('a stored result handle (bridge_result_page, the Jobs page artefact link) is gone and is recognised as pruned', async () => {
      const f = await engineWithJobs();
      expect(
        f.e.engine.queries.readArtifact(PROJECT, f.read.artifactId, { offset: 0, limit: 10 }),
      ).toBeDefined();
      await upkeep(f.e.db, f.t0 + 40 * DAY).pruneJobPayloads();
      expect(
        f.e.engine.queries.readArtifact(PROJECT, f.read.artifactId, { offset: 0, limit: 10 }),
      ).toBeUndefined();
      expect(f.e.engine.queries.prunedArtifactJob(PROJECT, f.read.artifactId)).toEqual({
        jobId: f.read.jobId,
        at: f.t0 + 40 * DAY,
      });
      // A kept job's handle still pages.
      expect(
        f.e.engine.queries.readArtifact(PROJECT, f.inJournal.artifactId, { offset: 0, limit: 10 }),
      ).toBeDefined();
      expect(f.e.engine.queries.prunedArtifactJob(PROJECT, 'art_nonexistent')).toBeUndefined();
    });
  });
});

describe('retag audit runs', () => {
  function seed(db: Db, now: number) {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const id = `rr${i}`;
      ids.push(id);
      db.prepare(
        `INSERT INTO retag_runs (id, project_id, pack_id, policy, scope, source, counts, actor, created_at)
         VALUES (?, ?, 'arkona', '{}', '{"all":true}', '{}', '{"pages":2}', 'owner', ?)`,
      ).run(id, PROJECT, now - (10 - i) * DAY);
      for (const p of ['pa', 'pb'])
        db.prepare(
          `INSERT INTO retag_run_pages (run_id, page_id, name, scope, disposition, verdict, inputs_hash)
           VALUES (?, ?, ?, 'grammar', 'correction', ?, 'h')`,
        ).run(id, p, `Page ${p}`, JSON.stringify({ pageId: p, name: `Page ${p}`, pad: 'z'.repeat(500) }));
    }
    // rr0 is named by a batch still proposed; rr1 by an open reconciliation; rr2 by a done batch (no longer live).
    db.prepare(
      `INSERT INTO retag_batches (id, project_id, run_id, pages, state, created_by, created_at, updated_at)
       VALUES ('b0', ?, 'rr0', '[]', 'proposed', 'owner', ?, ?), ('b2', ?, 'rr2', '[]', 'done', 'owner', ?, ?)`,
    ).run(PROJECT, now, now, PROJECT, now, now);
    db.prepare(
      `INSERT INTO retag_reconciliations (id, project_id, name, scope, state, created_by, created_at, updated_at)
       VALUES ('rc', ?, 'all', '{}', 'open', 'owner', ?, ?)`,
    ).run(PROJECT, now, now);
    db.prepare(
      `INSERT INTO retag_reconciliation_pages (reconciliation_id, page_id, name, inputs_hash, run_id, updated_at)
       VALUES ('rc', 'pa', 'Page pa', 'h', 'rr1', ?)`,
    ).run(now);
    return { ids };
  }

  it('keeps the newest RETAG_RUNS_KEPT and every run a live batch or open reconciliation names; the rest lose their pages', async () => {
    h = await harness();
    const e = h.newEngine();
    const now = h.clock.now();
    seed(e.db, now);
    // W7a.4 (ADR 0145): read straight from the tables (the retag engine and its store have gone; the tables stay).
    const pages = (id: string) =>
      (e.db.prepare('SELECT COUNT(*) AS n FROM retag_run_pages WHERE run_id = ?').get(id) as { n: number }).n;
    const run = (id: string) =>
      e.db.prepare('SELECT counts, pages_pruned_at AS prunedAt FROM retag_runs WHERE id = ?').get(id) as {
        counts: string;
        prunedAt: number | null;
      };
    const r = await upkeep(e.db, now).pruneRetagPages();
    expect(r.kept).toEqual({ activeBatch: 1, openReconciliation: 1 });
    expect(r.removed[0]).toMatchObject({ table: 'retag_run_pages', rows: 4, how: 'deleted' }); // rr2, rr3
    expect(r.summary).toMatch(/pages of 2 runs older than the newest 3/);
    for (const id of ['rr0', 'rr1', 'rr4', 'rr5', 'rr6']) expect(pages(id)).toBe(2);
    for (const id of ['rr2', 'rr3']) {
      expect(pages(id)).toBe(0);
      // The row and its counts stay (the Tagging page's run list); readers say why the pages are gone.
      expect(JSON.parse(run(id).counts)).toEqual({ pages: 2 });
      expect(run(id).prunedAt).toBe(now);
    }
  });
});

describe('vacuum', () => {
  function fileDb(): { db: Db; file: string } {
    const dir = mkdtempSync(join(tmpdir(), 'lkb-ops2-'));
    dirs.push(dir);
    const file = join(dir, 'bridge.db');
    const db = openDatabase(file);
    runMigrations(db);
    return { db, file };
  }

  it('a new database uses incremental auto-vacuum, and the vacuum after a prune gives the space back', async () => {
    const { db } = fileDb();
    const now = Date.UTC(2026, 11, 13);
    db.prepare(
      `INSERT INTO projects (id, name, is_default, created_at, updated_at) VALUES ('p1', 'p', 1, 0, 0)`,
    ).run();
    const ins = db.prepare('INSERT INTO budget_samples (project_id, at, data) VALUES (?, ?, ?)');
    db.transaction(() => {
      for (let i = 0; i < 3000; i++) ins.run('p1', now - 30 * DAY, 'q'.repeat(2000));
    })();
    const u = upkeep(db, now);
    expect(u.autoVacuum()).toBe('incremental');
    const pruned = await u.pruneBudgetSamples();
    expect(pruned.freedBytes).toBeGreaterThan(4_000_000);
    const v = await u.incrementalVacuum();
    expect(v.mode).toBe('incremental');
    expect(v.releasedBytes).toBeGreaterThan(4_000_000);
    expect(v.fileBytesAfter!).toBeLessThan(v.fileBytesBefore!);
    expect(v.summary).toMatch(/gave .* back to the file system/);
    const sizes = await u.measureSizes();
    expect(sizes.top.length).toBeGreaterThan(0);
    expect(u.lastResults()).toMatchObject({ vacuum: { mode: 'incremental' }, sizes: { at: now } });
    db.close();
  });

  it('without auto-vacuum it changes nothing and says how to switch it on', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lkb-ops2-'));
    dirs.push(dir);
    const raw = new Database(join(dir, 'old.db'));
    raw.exec('CREATE TABLE seed (x)'); // made before the mode, as every existing bridge database was
    raw.close();
    const db = openDatabase(join(dir, 'old.db'));
    runMigrations(db);
    const v = await upkeep(db, Date.now()).incrementalVacuum();
    expect(v.mode).toBe('none');
    expect(v.summary).toMatch(/npm run db:vacuum/);
    db.close();
  });
});

describe('npm run db:vacuum', () => {
  function oldDb(): string {
    const dir = mkdtempSync(join(tmpdir(), 'lkb-ops2-'));
    dirs.push(dir);
    const file = join(dir, 'bridge.db');
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.exec('CREATE TABLE t (x)');
    const ins = db.prepare('INSERT INTO t VALUES (?)');
    db.transaction(() => {
      for (let i = 0; i < 2000; i++) ins.run('w'.repeat(1000));
    })();
    db.exec('DELETE FROM t WHERE rowid <= 1500');
    db.close();
    return file;
  }
  const plenty = () => ({ free: 1e12, device: 1 });

  it('switches the file to incremental auto-vacuum, reports each step, the time taken and the sizes, and puts WAL back', async () => {
    const file = oldDb();
    const lines: string[] = [];
    const r = await vacuumDatabase(file, {
      out: (l) => lines.push(l),
      freeSpace: plenty,
      tempDir: () => '/tmp',
    });
    expect(r).toMatchObject({ code: 0, mode: 'incremental' });
    expect(r.bytesAfter!).toBeLessThan(r.bytesBefore!);
    const text = lines.join('\n');
    for (const n of [1, 2, 3, 4, 5]) expect(text).toContain(`Step ${n} of 5`);
    expect(text).toMatch(/DONE in \d+ s: .* before, .* after/);
    const db = new Database(file);
    expect(db.pragma('auto_vacuum', { simple: true })).toBe(2);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });

  it('refuses while another program (the bridge) has the database open, changing nothing', async () => {
    const file = oldDb();
    const bridge = new Database(file);
    bridge.prepare('SELECT COUNT(*) FROM t').get();
    const lines: string[] = [];
    const r = await vacuumDatabase(file, {
      out: (l) => lines.push(l),
      freeSpace: plenty,
      tempDir: () => '/tmp',
    });
    expect(r.code).toBe(1);
    expect(lines.join('\n')).toMatch(
      /REFUSED: another program has the database open\. .*SQLite said: .*\. Stop it first: the bridge \(sudo systemctl stop lk-bridge\), the off-site copy/,
    );
    expect(bridge.pragma('auto_vacuum', { simple: true })).toBe(0);
    bridge.close();
  });

  it.runIf(process.platform === 'linux')(
    'OPS3: names the process holding the file (pid, user, command, state: frozen, with the fix) and passes on SQLite’s error',
    async () => {
      const file = oldDb();
      const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
      // Another process holds the database, as the off-site runner did on 14 December 2026; then it is frozen (Ctrl-Z).
      const holder = spawn(
        process.execPath,
        [
          '-e',
          `const D = require(${JSON.stringify(sqlite)}); const d = new D(${JSON.stringify(file)}); d.pragma('journal_mode = WAL'); d.prepare('SELECT COUNT(*) FROM t').get(); console.log('open'); setInterval(() => {}, 1e6);`,
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] },
      );
      try {
        await new Promise((r) => holder.stdout.once('data', r));
        process.kill(holder.pid!, 'SIGSTOP');
        await new Promise((r) => setTimeout(r, 100));
        const lines: string[] = [];
        const r = await vacuumDatabase(file, {
          out: (l) => lines.push(l),
          freeSpace: plenty,
          tempDir: () => '/tmp',
        });
        expect(r.code).toBe(1);
        const text = lines.join('\n');
        expect(text).toMatch(
          new RegExp(
            `REFUSED: another program has the database open\\. Held by pid ${holder.pid} \\(user [^,]+, \`[^\`]*node[^\`]*\`, ` +
              `frozen \\(stopped, e\\.g\\. by Ctrl-Z\\) since .*; end it with: sudo kill -TERM .*${holder.pid}.*\\)`,
          ),
        );
        expect(text).toMatch(/SQLite said: database is locked\./);
        expect(text).toMatch(/Nothing was changed\./);
      } finally {
        holder.kill('SIGKILL');
      }
    },
  );

  it('refuses without free disk of the file’s size (twice it on one disk), changing nothing', async () => {
    const file = oldDb();
    const lines: string[] = [];
    const r = await vacuumDatabase(file, {
      out: (l) => lines.push(l),
      freeSpace: () => ({ free: 1000, device: 1 }),
      tempDir: () => '/tmp',
    });
    expect(r.code).toBe(1);
    expect(lines.join('\n')).toMatch(/REFUSED: not enough free disk/);
    const db = new Database(file);
    expect(db.pragma('auto_vacuum', { simple: true })).toBe(0);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    db.close();
  });

  it('--dry-run checks and changes nothing', async () => {
    const file = oldDb();
    const lines: string[] = [];
    const r = await vacuumDatabase(file, {
      out: (l) => lines.push(l),
      dryRun: true,
      freeSpace: plenty,
      tempDir: () => '/tmp',
    });
    expect(r.code).toBe(0);
    expect(lines.join('\n')).toMatch(/Dry run: every check passed/);
    const db = new Database(file);
    expect(db.pragma('auto_vacuum', { simple: true })).toBe(0);
    db.close();
  });
});
