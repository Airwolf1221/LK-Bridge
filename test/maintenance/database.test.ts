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
import { listBudgetSamples } from '../../src/maintenance/budget-samples.js';
import { DatabaseUpkeep, PRUNE_NAMES, type DatabaseUpkeepSettings } from '../../src/maintenance/database.js';

const PROJECT = 'proj_mock';

const DAY = 86_400_000;
const SETTINGS: DatabaseUpkeepSettings = { budgetSampleRetentionDays: 14 };

const dirs: string[] = [];
const opened: Db[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) {
    try {
      db.close();
    } catch {
      // closed by the test
    }
  }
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

/** A migrated database in a temp file. */
function tempDb(): Db {
  const dir = mkdtempSync(join(tmpdir(), 'lkb-ops2-'));
  dirs.push(dir);
  const db = openDatabase(join(dir, 'bridge.db'));
  runMigrations(db);
  opened.push(db);
  return db;
}

describe('budget samples', () => {
  it('deletes the samples older than the retention, in batches, and reports the table, rows and space', async () => {
    const db = tempDb();
    const now = Date.UTC(2026, 11, 13);
    db.prepare(
      `INSERT INTO projects (id, name, is_default, created_at, updated_at) VALUES (?, 'mock', 1, 0, 0)`,
    ).run(PROJECT);
    const ins = db.prepare('INSERT INTO budget_samples (project_id, at, data) VALUES (?, ?, ?)');
    for (let i = 0; i < 40; i++)
      ins.run(PROJECT, now - (i < 30 ? 20 : 1) * DAY - i, JSON.stringify({ pad: 'y'.repeat(900) }));
    const r = await upkeep(db, now).pruneBudgetSamples();
    expect(r.removed).toHaveLength(1);
    expect(r.removed[0]).toMatchObject({ table: 'budget_samples', rows: 30, how: 'deleted' });
    expect(r.removed[0]!.bytes).toBeGreaterThan(30 * 900);
    expect(r.cutoff).toBe(now - 14 * DAY);
    expect(r.summary).toMatch(/deleted 30 rows from budget_samples .* older than 14 days/);
    expect(listBudgetSamples(db, PROJECT, {})).toHaveLength(10);
    // The Budgets page's 48 hours are untouched, and the result is kept for the Database card.
    expect(upkeep(db, now).lastResults().prunes['budget-samples']).toMatchObject({ summary: r.summary });
  });

  it('is the only prune left (W7a.5, ADR 0145: the job payloads, retag pages and journal went with the engine)', () => {
    expect(PRUNE_NAMES).toEqual(['budget-samples']);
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
