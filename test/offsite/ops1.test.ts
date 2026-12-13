/**
 * OPS1 (ADR 0111): off-site operations that report what they are doing. Fixtures, the fake rclone and the mock Google
 * only: nothing reaches Google, Drive or the live bridge.
 *
 * - The fresh database copy's failures of 1 to 13 December 2026 were time-out kills: a deliberately slow backup script
 *   under the old fixed limit reproduces the bare "Command failed: bash …backup.sh offsite" with nothing after it. The
 *   copy now has a limit scaled with the databases' sizes, and a failure says why in full.
 * - A restore says each step as it starts and finishes, rclone's progress during each pull, and the checking phase's
 *   progress; --wiki-only pulls and checks just the wiki.
 * - A start marks runs whose process has gone as interrupted, with when, and removes leftover temporary directories.
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  backupScriptCopy,
  databaseBytes,
  databaseCopyLimitMs,
  DatabaseCopyError,
  DB_COPY_MAX_MS,
  DB_COPY_MIN_MS,
  pidAlive,
  progressText,
} from '../../src/offsite/runner.js';
import { databaseCopyMissed } from '../../src/offsite/service.js';
import { WikiService } from '../../src/wiki/service.js';
import { ARKONA_CALENDAR } from '../wiki/helpers.js';
import { makeWorld, type World } from './world.js';

const HAS_SQLITE3 = (() => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let w: World;
beforeEach(async () => {
  w = await makeWorld();
});
afterEach(async () => {
  await w.close();
});

/** Whether a process is still running (a zombie, killed but not reaped by the container's init, has stopped). */
function running(pid: number): boolean {
  if (!pidAlive(pid)) return false;
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'));
  } catch {
    return false;
  }
}

/** A backup script that copies the bridge's database at once, then hangs on the wiki's (as at 00:45 on 13 Dec). */
function slowScript(): { script: string; sleeperPid: string } {
  const script = join(w.dir, 'slow-backup.sh');
  const sleeperPid = join(w.dir, 'sleeper.pid');
  writeFileSync(
    script,
    [
      '#!/usr/bin/env bash',
      'echo "Copying ${DB_PATH} (100 bytes) ..."',
      'echo "Backup written: ${BACKUP_DIR}/offsite-x.db.gz (10 bytes)"',
      'echo "Copying ${WIKI_DB_PATH} (100 bytes) ..."',
      `sleep 30 & echo $! > '${sleeperPid}'`,
      'wait',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { script, sleeperPid };
}

describe('the fresh database copy (journal of 1–13 December 2026)', () => {
  it('confirms the cause: a time-out kill under the old fixed limit is the bare "Command failed" with no stderr', async () => {
    const { script } = slowScript();
    // The old code (execFile with `timeout`, the error's last stderr line or its message): what runs 94 and 95 noted.
    const old = await new Promise<string>((resolve) => {
      execFile(
        'bash',
        [script, 'offsite'],
        {
          env: { PATH: process.env.PATH, DB_PATH: 'b.db', BACKUP_DIR: w.dir, WIKI_DB_PATH: 'wiki.db' },
          timeout: 300,
        },
        (err, _stdout, stderr) => resolve(String(stderr).trim().split('\n').pop() || err!.message),
      );
    });
    expect(old).toMatch(/^Command failed: bash .*slow-backup\.sh offsite\n?$/);
  });

  it('now says it timed out, after how long, and while copying which file; and stops the whole script', async () => {
    const { script, sleeperPid } = slowScript();
    const lines: string[] = [];
    const err = await backupScriptCopy({
      dbPath: join(w.dir, 'data', 'bridge.db'),
      backupDir: w.backupDir,
      wikiDbPath: join(w.dir, 'data', 'wiki.db'),
      script,
      timeoutMs: 1500,
      log: (l) => lines.push(l),
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DatabaseCopyError);
    expect((err as Error).message).toBe(
      'timed out after 2 seconds while copying wiki.db (the limit scales with the databases’ sizes)'.replace(
        '’',
        "'",
      ),
    );
    // Its lines went to the log as they came.
    expect(lines.some((l) => /database-copy: Backup written/.test(l))).toBe(true);
    // The script's whole process group went, not only bash (sqlite3 or gzip would otherwise go on).
    const pid = Number(readFileSync(sleeperPid, 'utf8').trim());
    await new Promise((r) => setTimeout(r, 200));
    expect(running(pid)).toBe(false);
  });

  it('gives the script’s own last stderr line when it fails, never a truncated "Command failed"', async () => {
    const script = join(w.dir, 'failing.sh');
    writeFileSync(
      script,
      '#!/usr/bin/env bash\necho "Copying ${DB_PATH} (1 bytes) ..."\necho "ERROR: database not found at /nowhere." >&2\nexit 1\n',
      { mode: 0o755 },
    );
    const err = await backupScriptCopy({
      dbPath: '/x/bridge.db',
      backupDir: w.dir,
      script,
      timeoutMs: 10_000,
    }).catch((e: unknown) => e as Error);
    expect((err as Error).message).toBe('database not found at /nowhere. (while copying bridge.db)');
  });

  // Needs the sqlite3 command (as the server has); skipped where it is not installed.
  it.skipIf(!HAS_SQLITE3)('runs the real backup.sh to the end, naming each file as it starts', async () => {
    const lines: string[] = [];
    const line = await backupScriptCopy({
      dbPath: w.dbPath,
      backupDir: w.backupDir,
      log: (l) => lines.push(l),
    });
    expect(line).toMatch(/^Backup written: .*offsite-\d{8}T\d{6}Z\.db\.gz/);
    expect(lines[0]).toMatch(/database-copy: Copying .*bridge\.db \(\d+ bytes\) \.\.\./);
  });

  it('scales its limit with the databases’ sizes, calibrated on the December timings', async () => {
    const GiB = 2 ** 30;
    expect(databaseCopyLimitMs(0)).toBe(DB_COPY_MIN_MS);
    expect(databaseCopyLimitMs(0.5 * GiB)).toBe(30 * 60_000);
    expect(databaseCopyLimitMs(1.5 * GiB)).toBe(45 * 60_000);
    expect(databaseCopyLimitMs(3 * GiB)).toBe(90 * 60_000);
    expect(databaseCopyLimitMs(100 * GiB)).toBe(DB_COPY_MAX_MS);
    // 13 Dec: a 396,878,247-byte compressed copy (the database itself a few times that) copied in at most 7½ minutes
    // when it succeeded; the limit for even a 1.2 GB database is several times that, and it grows with the files.
    expect(databaseCopyLimitMs(1.2e9)).toBeGreaterThanOrEqual(4 * 7.5 * 60_000);
    // The old fixed 10 minutes is what failed: the new limit is never as short.
    expect(databaseCopyLimitMs(0)).toBeGreaterThan(10 * 60_000);
    expect(databaseCopyLimitMs(1.6e9)).toBeGreaterThan(databaseCopyLimitMs(1.2e9));
    // The files measured: each database with its WAL, missing ones counting nothing.
    writeFileSync(join(w.dir, 'x.db'), Buffer.alloc(1000));
    writeFileSync(join(w.dir, 'x.db-wal'), Buffer.alloc(24));
    expect(await databaseBytes([join(w.dir, 'x.db'), join(w.dir, 'missing.db'), undefined])).toBe(1024);
  });

  it('records the real reason in the run’s note, in full, and the dashboard reads it from the run', async () => {
    const reason =
      'timed out after 34 minutes while copying wiki.db (the limit scales with the databases’ sizes)';
    const id = await w
      .runner({ takeDatabaseCopy: () => Promise.reject(new DatabaseCopyError(reason)) })
      .copy('schedule');
    const run = w.store.run(id)!;
    expect(run.state).toBe('succeeded'); // the run's other steps carry on as before
    expect(run.message).toContain(`Note: the fresh database copy could not be taken (${reason});`);
    expect(databaseCopyMissed(run)).toBe(reason);
    const ok = await w.runner().copy('schedule');
    expect(databaseCopyMissed(w.store.run(ok))).toBeNull();
  });
});

describe('a restore says what it is doing', () => {
  it('prints each step as it starts and finishes, rclone’s progress during each pull, and the checking phase', async () => {
    await w.runner().copy('request');
    w.env.FAKE_RCLONE_PROGRESS = '1';
    const lines: string[] = [];
    const r = await w.runner({ log: (l) => lines.push(l) }).restore({ dest: join(w.dir, 'restored') });
    expect(r.ok).toBe(true);
    const text = lines.join('\n');
    expect(text).toMatch(/Step: pulling the snapshot store’s objects \(the longest step\) \.\.\./);
    expect(text).toMatch(
      / {4}objects: 1 of 3 files, \d+ bytes of \d+ bytes, 1 min 1 s so far, about 1 min 0 s to go/,
    );
    expect(text).toMatch(/Step done: the snapshot store’s objects \(the longest step\): 3 files, /);
    expect(text).toMatch(/Step: checking the snapshot store/);
    expect(text).toMatch(/ {4}checking objects: 0 of 3\n {4}checking objects: 1 of 3/);
    expect(text).toMatch(/ {4}checking objects: 3 of 3/);
    expect(text).toMatch(/ {4}checking manifests: 1 of 1/);
    expect(text).toMatch(/Step done: checked 3 objects and 1 manifests in \d+ s: all good\./);
    expect(text).toMatch(/Step: checking the database copy nightly-20261113T041500Z\.db\.gz/);
    // Steps start before they finish, in order.
    const at = (re: RegExp) => lines.findIndex((l) => re.test(l));
    expect(at(/^Step: pulling the snapshot store’s objects/)).toBeLessThan(
      at(/^Step done: the snapshot store’s objects/),
    );
    expect(at(/^Step done: the snapshot store’s objects/)).toBeLessThan(
      at(/^Step: pulling the snapshot store’s manifests/),
    );
    expect(r.report.at(-1)).toMatch(/^took /);
  });

  it('words rclone’s stats as progress, with or without totals', () => {
    expect(
      progressText(
        {
          bytes: 1_500_000,
          totalBytes: 3_000_000,
          files: 12_345,
          totalFiles: 26_974,
          checks: 0,
          totalChecks: null,
          eta: 720,
          elapsed: 300,
        },
        0,
      ),
    ).toBe('12,345 of 26,974 files, 1.5 MB of 3.0 MB, 5 min 0 s so far, about 12 min 0 s to go');
    expect(
      progressText(
        {
          bytes: 0,
          totalBytes: null,
          files: 0,
          totalFiles: null,
          checks: 40,
          totalChecks: 100,
          eta: null,
          elapsed: null,
        },
        65_000,
      ),
    ).toBe('0 files, 0 bytes, 40 of 100 checked, 1 min 5 s so far');
  });
});

/** A wiki's database copy as backup.sh names it, with no images. */
function wikiCopy(at = '20261113T041600Z'): void {
  const path = join(w.dir, 'data', 'wiki.db');
  const svc = WikiService.open(path);
  svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
  svc.close();
  writeFileSync(join(w.backupDir, `wiki-nightly-${at}.db.gz`), gzipSync(readFileSync(path)), { mode: 0o600 });
}

describe('restore --wiki-only', () => {
  it('pulls and checks just the wiki’s newest database copy (not the store, not the bridge’s database)', async () => {
    wikiCopy();
    await w.runner().copy('request');
    w.clearCalls();
    const dest = join(w.dir, 'restored');
    const r = await w.runner().restore({ dest, wikiOnly: true });
    expect(r.report.join('\n')).toMatch(
      /wiki database copy wiki-nightly-20261113T041600Z\.db\.gz: integrity_check ok/,
    );
    expect(r.ok).toBe(true);
    expect(existsSync(join(dest, 'wiki.db'))).toBe(true);
    expect(existsSync(join(dest, 'snapshots'))).toBe(false);
    expect(existsSync(join(dest, 'bridge.db'))).toBe(false);
    const pulled = w
      .calls()
      .filter((c) => ['copy', 'copyto'].includes(c.cmd))
      .map((c) => c.argv[1]);
    expect(pulled).toEqual(['lkcrypt:database/wiki-nightly-20261113T041600Z.db.gz']);
  });

  it('fails, and says why, when the copy holds no wiki', async () => {
    await w.runner().copy('request');
    const r = await w.runner().restore({ dest: join(w.dir, 'restored'), wikiOnly: true });
    expect(r.ok).toBe(false);
    expect(r.report.join('\n')).toMatch(
      /database_missing: database\/wiki-\* the copy holds no copy of the wiki’s database/,
    );
  });
});

describe('interrupted runs and what they left', () => {
  /** A process id that has certainly gone (a child that has finished). */
  const deadPid = () =>
    new Promise<number>((resolve) => {
      const c = spawn(process.execPath, ['-e', '0']);
      c.on('close', () => resolve(c.pid!));
    });

  it('marks a run whose process has gone as interrupted, with the time this was found', async () => {
    const pid = await deadPid();
    const id = w.store.startRun({ kind: 'restore', trigger: 'cli', folder: 'x', pid });
    const lines: string[] = [];
    const r = await w.runner({ log: (l) => lines.push(l) }).startUp();
    expect(r.interrupted).toEqual([id]);
    const run = w.store.run(id)!;
    expect(run.state).toBe('interrupted');
    expect(run.message).toMatch(
      new RegExp(
        `^Interrupted: its process \\(pid ${pid}\\) had gone when this was found at \\d{4}-\\d{2}-\\d{2}T`,
      ),
    );
    expect(run.endedAt).not.toBeNull();
    expect(lines).toContain(`Marked run ${id} interrupted: its process (pid ${pid}) had gone.`);
    // A run whose process is alive is left alone.
    const live = w.store.startRun({ kind: 'copy', trigger: 'cli', folder: 'x', pid: process.pid });
    await w.runner().startUp();
    expect(w.store.run(live)!.state).toBe('running');
  });

  it('removes this user’s leftover temporary directories whose process has gone, and says so', async () => {
    const gone = join(w.tmpRoot, 'lkb-offsite-gone01');
    const legacy = join(w.tmpRoot, 'lkb-offsite-legacy');
    const mine = join(w.tmpRoot, 'lkb-offsite-inuse1');
    const other = join(w.tmpRoot, 'something-else');
    for (const d of [gone, legacy, mine, other]) mkdirSync(d, { mode: 0o700 });
    writeFileSync(join(gone, 'pid'), `${await deadPid()}\n`);
    writeFileSync(join(gone, 'rclone.conf'), '[lkdrive]\ntoken = {"refresh_token":"x"}\n', { mode: 0o600 });
    writeFileSync(join(legacy, 'rclone.conf'), 'x'); // from a release before OPS1: no pid file
    writeFileSync(join(mine, 'pid'), `${process.pid}\n`);
    const lines: string[] = [];
    const r = await w.runner({ log: (l) => lines.push(l) }).startUp();
    expect(r.removed.sort()).toEqual([gone, legacy].sort());
    expect(readdirSync(w.tmpRoot).sort()).toEqual(['lkb-offsite-inuse1', 'something-else']);
    expect(lines).toContain(
      `Removed a leftover temporary directory ${gone} (its process had gone; it held a temporary rclone config with the Drive credentials).`,
    );
  });

  it('writes its own process id into each temporary directory it makes', async () => {
    let seen: string | null = null;
    await w
      .runner({
        onConfig: (cfg) => {
          seen = readFileSync(join(cfg, '..', 'pid'), 'utf8').trim();
        },
      })
      .copy('request');
    expect(seen).toBe(String(process.pid));
  });
});
