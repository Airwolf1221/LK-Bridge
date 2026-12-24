/**
 * Chunk 8 (review item 16): the backup and the restore procedure, run for real against a SQLite database in WAL mode
 * that is still open (as the bridge's is when the nightly backup runs). Needs the sqlite3 and gzip commands (the server
 * has them; skipped with a reason where they are not installed).
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { ProjectStore } from '../../src/projects/index.js';

const deployDir = new URL('../../deploy/', import.meta.url).pathname;
const have = (cmd: string) => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0;
const tools = have('sqlite3') && have('gzip');

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function sh(script: string, args: string[], env: Record<string, string>) {
  const r = spawnSync('bash', [join(deployDir, script), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

describe.skipIf(!tools)('backup.sh and restore.sh (chunk 8)', () => {
  it('backs up a live WAL database, and restores it after moving the old files aside', () => {
    dir = mkdtempSync(join(tmpdir(), 'lkb-restore-'));
    const dbPath = join(dir, 'bridge.db');
    const backups = join(dir, 'backups');
    // A stopped service, as far as restore.sh can tell.
    const stopped = join(dir, 'systemctl-stopped');
    writeFileSync(stopped, '#!/usr/bin/env bash\nexit 3\n');
    chmodSync(stopped, 0o755);
    const running = join(dir, 'systemctl-running');
    writeFileSync(running, '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(running, 0o755);
    const env = { DB_PATH: dbPath, BACKUP_DIR: backups, LKB_ENV_FILE: join(dir, 'none.env') };

    // The bridge's database, open, with rows still in the WAL.
    const db = openDatabase(dbPath);
    runMigrations(db);
    // v2 A1: journal rows belong to a registered project (migration 0600).
    new ProjectStore(db, () => 1).insert({
      id: 'proj_backup',
      name: 'test',
      displayName: null,
      verifiedAt: 1,
    });
    db.prepare(
      `INSERT INTO write_journal (project_id, at, op_id, risk, target_kind, bytes)
       VALUES ('proj_backup', 1, 'createResource', 'safe', 'resource', 0)`,
    ).run();
    db.prepare(`INSERT INTO runtime_settings (key, value, updated_at) VALUES ('k', '"before"', 1)`).run();
    expect(existsSync(`${dbPath}-wal`)).toBe(true);

    const b = sh('backup.sh', ['nightly'], env);
    expect(b.status, b.err).toBe(0);
    const [file] = readdirSync(backups).filter((f) => f.endsWith('.db.gz'));
    expect(file).toMatch(/^nightly-\d{8}T\d{6}Z\.db\.gz$/);
    expect(statSync(join(backups, file!)).mode & 0o777).toBe(0o600);

    // Changes after the backup are what a restore gives up.
    db.prepare(`UPDATE runtime_settings SET value = '"after"' WHERE key = 'k'`).run();

    // Refused while the service runs; nothing is touched.
    const refused = sh('restore.sh', [join(backups, file!)], { ...env, LKB_SYSTEMCTL: running });
    expect(refused.status).not.toBe(0);
    expect(refused.err).toMatch(/is running/);
    expect(existsSync(dbPath)).toBe(true);

    // The service stops (the database is closed), then the restore.
    db.close();
    const r = sh('restore.sh', [join(backups, file!)], { ...env, LKB_SYSTEMCTL: stopped });
    expect(r.status, r.err).toBe(0);
    const aside = readdirSync(dir).find((f) => f.startsWith('restore-aside-'));
    expect(aside).toBeDefined();
    expect(readdirSync(join(dir, aside!))).toContain('bridge.db');
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(statSync(dbPath).mode & 0o777).toBe(0o600);

    // The restored database is whole, has every migration, and holds the state at backup time.
    const restored = openDatabase(dbPath);
    try {
      expect(restored.pragma('integrity_check', { simple: true })).toBe('ok');
      expect(runMigrations(restored).applied).toEqual([]);
      expect(restored.prepare(`SELECT value FROM runtime_settings WHERE key = 'k'`).get()).toEqual({
        value: '"before"',
      });
      expect(restored.prepare('SELECT project_id FROM write_journal').all()).toEqual([
        { project_id: 'proj_backup' },
      ]);
    } finally {
      restored.close();
    }
  });

  it('refuses a damaged or foreign backup without touching the database', () => {
    dir = mkdtempSync(join(tmpdir(), 'lkb-restore-'));
    const dbPath = join(dir, 'bridge.db');
    const db = openDatabase(dbPath);
    runMigrations(db);
    db.close();
    const stopped = join(dir, 'systemctl-stopped');
    writeFileSync(stopped, '#!/usr/bin/env bash\nexit 3\n');
    chmodSync(stopped, 0o755);
    const env = { DB_PATH: dbPath, LKB_SYSTEMCTL: stopped, LKB_ENV_FILE: join(dir, 'none.env') };
    const junk = join(dir, 'junk.db');
    writeFileSync(junk, 'this is not a database');
    const foreign = join(dir, 'foreign.db');
    spawnSync('sqlite3', [foreign, 'CREATE TABLE t (x);']);
    for (const bad of [junk, foreign]) {
      const r = sh('restore.sh', [bad], env);
      expect(r.status).not.toBe(0);
      expect(r.err).toMatch(/Nothing was changed/);
    }
    expect(readdirSync(dir).some((f) => f.startsWith('restore-aside-'))).toBe(false);
    expect(readdirSync(dir).some((f) => f.startsWith('.restore-'))).toBe(false);
  });
});

describe.skipIf(!tools)('backup.sh and restore.sh --wiki (W2b, ADR 0108)', () => {
  it('backs up the wiki beside the bridge, and restores it only when every image it refers to is there and whole', async () => {
    const { WikiService } = await import('../../src/wiki/service.js');
    const { WikiImageFiles, relativePathOf } = await import('../../src/wiki/images/store.js');
    const { ARKONA_CALENDAR } = await import('../wiki/helpers.js');
    const sharp = (await import('sharp')).default;
    dir = mkdtempSync(join(tmpdir(), 'lkb-restore-'));
    const dbPath = join(dir, 'bridge.db');
    const wikiPath = join(dir, 'wiki.db');
    const images = join(dir, 'wiki-images');
    const backups = join(dir, 'backups');
    const stopped = join(dir, 'systemctl-stopped');
    writeFileSync(stopped, '#!/usr/bin/env bash\nexit 3\n');
    chmodSync(stopped, 0o755);
    const env = {
      DB_PATH: dbPath,
      BACKUP_DIR: backups,
      LKB_ENV_FILE: join(dir, 'none.env'),
      LKB_SYSTEMCTL: stopped,
    };
    const bridge = openDatabase(dbPath);
    runMigrations(bridge);
    bridge.close();

    // The wiki, open, in WAL mode, with two images.
    const svc = WikiService.open(wikiPath);
    svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
    const files = new WikiImageFiles(svc.db, images);
    const shas: string[] = [];
    for (const r of [20, 200]) {
      const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r, g: 0, b: 0 } } })
        .png()
        .toBuffer();
      shas.push((await files.put(png)).sha256);
    }
    const b = sh('backup.sh', ['nightly'], env);
    expect(b.status, b.err).toBe(0);
    const names = readdirSync(backups).sort();
    expect(names).toHaveLength(2);
    expect(names[0]).toMatch(/^nightly-\d{8}T\d{6}Z\.db\.gz$/);
    expect(names[1]).toMatch(/^wiki-nightly-\d{8}T\d{6}Z\.db\.gz$/);
    const copy = join(backups, names[1]!);
    expect(statSync(copy).mode & 0o777).toBe(0o600);
    svc.edit('arkona', { author: 'test' }, [
      { op: 'create_entity', type: 'polity', name: 'After the backup' },
    ]);
    svc.close();

    // A missing image refuses the restore, touching nothing.
    const one = join(images, relativePathOf(shas[0]!));
    const kept = readFileSync(one);
    rmSync(one);
    const refused = sh('restore.sh', ['--wiki', copy], env);
    expect(refused.status).not.toBe(0);
    expect(refused.err).toMatch(/1 of the wiki's 2 images are missing and 0 damaged/);
    expect(readdirSync(dir).some((f) => f.startsWith('restore-aside-'))).toBe(false);
    // A damaged one too.
    writeFileSync(one, 'damaged');
    expect(sh('restore.sh', ['--wiki', copy], env).err).toMatch(
      /0 of the wiki's 2 images are missing and 1 damaged/,
    );
    writeFileSync(one, kept);

    // The bridge's copy is not the wiki's.
    const foreign = sh('restore.sh', ['--wiki', join(backups, names[0]!)], env);
    expect(foreign.err).toMatch(/not the wiki's database/);

    const r = sh('restore.sh', ['--wiki', copy], env);
    expect(r.status, r.err).toBe(0);
    expect(r.err + r.out).toMatch(/All 2 images the wiki refers to are in/);
    const aside = readdirSync(dir).find((f) => f.startsWith('restore-aside-'))!;
    expect(readdirSync(join(dir, aside))).toContain('wiki.db');
    expect(existsSync(dbPath)).toBe(true); // the bridge's database is untouched
    const back = WikiService.open(wikiPath);
    try {
      expect(() => back.entity('arkona', 'After the backup')).toThrow();
    } finally {
      back.close();
    }
  });
});

describe.skipIf(!tools)('restore.sh --wiki and images deleted for good (FB-140, ADR 0162)', () => {
  it('FB-140 a restore passes over an image deleted on purpose, and still stops for one that is missing', async () => {
    const { WikiService } = await import('../../src/wiki/service.js');
    const { WikiImageFiles, relativePathOf } = await import('../../src/wiki/images/store.js');
    const { listDeleted } = await import('../../src/wiki/images/bin.js');
    const { ARKONA_CALENDAR } = await import('../wiki/helpers.js');
    const sharp = (await import('sharp')).default;
    dir = mkdtempSync(join(tmpdir(), 'lkb-restore-fb140-'));
    const dbPath = join(dir, 'bridge.db');
    const images = join(dir, 'wiki-images');
    const backups = join(dir, 'backups');
    const stopped = join(dir, 'systemctl-stopped');
    writeFileSync(stopped, '#!/usr/bin/env bash\nexit 3\n');
    chmodSync(stopped, 0o755);
    const env = {
      DB_PATH: dbPath,
      BACKUP_DIR: backups,
      LKB_ENV_FILE: join(dir, 'none.env'),
      LKB_SYSTEMCTL: stopped,
    };
    const bridge = openDatabase(dbPath);
    runMigrations(bridge);
    bridge.close();
    const svc = WikiService.open(join(dir, 'wiki.db'));
    svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
    const files = new WikiImageFiles(svc.db, images);
    const shas: string[] = [];
    for (const r of [20, 200]) {
      const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r, g: 0, b: 0 } } })
        .png()
        .toBuffer();
      shas.push((await files.put(png)).sha256);
    }
    expect(sh('backup.sh', ['nightly'], env).status).toBe(0);
    svc.close();
    const copy = join(
      backups,
      readdirSync(backups).find((n) => n.startsWith('wiki-'))!,
    );
    // The first was deleted for good after the backup: gone from disk, and listed.
    rmSync(join(images, relativePathOf(shas[0]!)));
    listDeleted(images, [
      { sha256: shas[0]!, name: 'Gone on purpose', deletedAt: new Date(0).toISOString() },
    ]);
    // The second goes missing too, unlisted: the restore still stops, naming only it.
    const second = join(images, relativePathOf(shas[1]!));
    const kept = readFileSync(second);
    rmSync(second);
    const refused = sh('restore.sh', ['--wiki', copy], env);
    expect(refused.status).not.toBe(0);
    expect(refused.err).toMatch(/1 of the wiki's 2 images are missing and 0 damaged/);
    expect(refused.err).not.toContain(shas[0]!);
    writeFileSync(second, kept);
    const r = sh('restore.sh', ['--wiki', copy], env);
    expect(r.status, r.err).toBe(0);
    expect(r.err + r.out).toMatch(
      /All 1 images the wiki refers to are in .* and whole; 1 deleted for good on purpose \(deleted-images\.json\) passed over\./,
    );
  });
});

describe.skipIf(!tools)('backup.sh is faster and says where the time goes (OPS4, ADR 0137)', () => {
  /** A bridge database with a few rows, closed. */
  function bridgeDb(): { dbPath: string; backups: string } {
    dir = mkdtempSync(join(tmpdir(), 'lkb-backup-'));
    const dbPath = join(dir, 'bridge.db');
    const db = openDatabase(dbPath);
    runMigrations(db);
    db.prepare(`INSERT INTO runtime_settings (key, value, updated_at) VALUES ('k', '"v"', 1)`).run();
    db.close();
    return { dbPath, backups: join(dir, 'backups') };
  }
  const gunzipCheck = (file: string) => {
    const out = join(dir!, 'unpacked.db');
    const u = spawnSync('bash', ['-c', 'gunzip -c -- "$1" > "$2"', 'x', file, out]);
    expect(u.status).toBe(0);
    const r = spawnSync('sqlite3', [out, 'PRAGMA integrity_check;'], { encoding: 'utf8' });
    rmSync(out, { force: true });
    return r.stdout.trim();
  };

  it('BACKUP-1 backup.sh with a recorded wiki that is missing: the bridge’s copy is written, and the exit is non-zero', () => {
    dir = mkdtempSync(join(tmpdir(), 'lkb-restore-'));
    const dbPath = join(dir, 'bridge.db');
    const backups = join(dir, 'backups');
    const stopped = join(dir, 'systemctl-stopped');
    writeFileSync(stopped, '#!/usr/bin/env bash\nexit 3\n');
    chmodSync(stopped, 0o755);
    const env = {
      DB_PATH: dbPath,
      BACKUP_DIR: backups,
      LKB_ENV_FILE: join(dir, 'none.env'),
      LKB_SYSTEMCTL: stopped,
    };
    const db = openDatabase(dbPath);
    runMigrations(db);
    // No record: a missing wiki.db is passed over without a word, as before (a bridge with no wiki).
    const before = sh('backup.sh', ['nightly'], env);
    expect(before.status, before.err).toBe(0);
    expect(before.err).not.toMatch(/ERROR/);
    rmSync(backups, { recursive: true, force: true });
    db.prepare(
      'INSERT INTO wiki_installation (id, slug, primary_since, recorded_at) VALUES (1, ?, ?, ?)',
    ).run('arkona', 1, 1);
    db.close();
    const b = sh('backup.sh', ['nightly'], env);
    expect(b.status).not.toBe(0);
    expect(b.err).toMatch(
      /^ERROR: bridge\.db records that this installation has the wiki arkona, but its database is missing/m,
    );
    // The bridge's own copy is written first, and whole.
    const names = readdirSync(backups).filter((f) => f.endsWith('.db.gz'));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^nightly-\d{8}T\d{6}Z\.db\.gz$/);
    expect(b.out).toMatch(/Backup written: .*nightly-/);
    expect(existsSync(join(dir, 'wiki.db'))).toBe(false);

    // restore.sh of the bridge's database alone says the wiki is missing, and gives the --wiki command.
    const r = sh('restore.sh', [join(backups, names[0]!)], env);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/WARNING: the wiki's database is missing .* records the wiki arkona/);
    expect(r.out).toContain(`restore.sh --wiki ${join(backups, `wiki-${names[0]!}`)}`);
  });

  it('compresses with pigz when it is there, and prints a time for the copy, the check and the compression', () => {
    const { dbPath, backups } = bridgeDb();
    // A stand-in pigz that says it ran and writes gzip, so the test does not depend on pigz being installed.
    const pigz = join(dir!, 'pigz');
    const called = join(dir!, 'pigz.called');
    writeFileSync(
      pigz,
      `#!/usr/bin/env bash\necho "$*" >> '${called}'\nfile="\${!#}"\nexec gzip -6 --stdout -- "$file"\n`,
    );
    chmodSync(pigz, 0o755);
    const r = sh('backup.sh', ['nightly'], { DB_PATH: dbPath, BACKUP_DIR: backups, LKB_PIGZ: pigz });
    expect(r.status, r.err).toBe(0);
    expect(readFileSync(called, 'utf8')).toMatch(/^-6 --processes \d+ --stdout /);
    expect(r.out).toMatch(/^Copying .*bridge\.db \(\d+ bytes\) \.\.\.$/m);
    expect(r.out).toMatch(/^ {2}copied in \d+\.\d s \(\d+ bytes, compacted\)$/m);
    expect(r.out).toMatch(/^ {2}checked \(integrity_check\) in \d+\.\d s$/m); // nightly keeps the full check
    expect(r.out).toMatch(/^ {2}compressed \(pigz, \d+ threads\) in \d+\.\d s$/m);
    expect(r.out).toMatch(/^Backup written: .*nightly-\d{8}T\d{6}Z\.db\.gz \(\d+ bytes\)$/m);
    expect(r.out).toMatch(/^Backup timings: copy \d+\.\d s, check \d+\.\d s, compress \d+\.\d s$/m);
    expect(r.out).not.toMatch(/pigz is not installed/);
    const [file] = readdirSync(backups);
    expect(file).toMatch(/^nightly-\d{8}T\d{6}Z\.db\.gz$/);
    expect(gunzipCheck(join(backups, file!))).toBe('ok');
  });

  it('falls back to gzip -6 without pigz, saying so; pre-deploy uses quick_check', () => {
    const { dbPath, backups } = bridgeDb();
    const r = sh('backup.sh', ['pre-deploy'], {
      DB_PATH: dbPath,
      BACKUP_DIR: backups,
      LKB_PIGZ: join(dir!, 'no-such-pigz'),
    });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(
      /pigz is not installed: compressing with gzip -6 on one core instead .*sudo apt install -y pigz/,
    );
    expect(r.out).toMatch(/^ {2}checked \(quick_check\) in \d+\.\d s$/m);
    expect(r.out).toMatch(/^ {2}compressed \(gzip -6, one core\) in \d+\.\d s$/m);
    const [file] = readdirSync(backups);
    expect(file).toMatch(/^pre-deploy-\d{8}T\d{6}Z\.db\.gz$/);
    expect(statSync(join(backups, file!)).mode & 0o777).toBe(0o600);
    expect(gunzipCheck(join(backups, file!))).toBe('ok');
  });

  it('takes a consistent copy under an active writer, quickly, that the existing restore path restores', async () => {
    const { dbPath, backups } = bridgeDb();
    // The writer: another process committing two rows at a time (one in each table, in one transaction) every few
    // milliseconds, as the running bridge does. `.backup` restarted on every such commit; VACUUM INTO must not.
    const writer = join(dir!, 'writer.mjs');
    const ready = join(dir!, 'writer.ready');
    writeFileSync(
      writer,
      `import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const Database = createRequire(${JSON.stringify(new URL('../../package.json', import.meta.url).pathname)})('better-sqlite3');
const db = new Database(${JSON.stringify(dbPath)});
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 30000');
db.exec('CREATE TABLE IF NOT EXISTS pair_a (n INTEGER PRIMARY KEY, pad TEXT); CREATE TABLE IF NOT EXISTS pair_b (n INTEGER PRIMARY KEY, pad TEXT);');
const a = db.prepare('INSERT INTO pair_a (n, pad) VALUES (?, ?)');
const b = db.prepare('INSERT INTO pair_b (n, pad) VALUES (?, ?)');
const pad = 'x'.repeat(2000);
const both = db.transaction((n) => { a.run(n, pad); b.run(n, pad); });
let n = 0;
db.transaction(() => { for (; n < 3000; n++) both(n); })(); // some bulk first, so the copy has pages to read
writeFileSync(${JSON.stringify(ready)}, '');
setInterval(() => { for (let i = 0; i < 20; i++) both(n++); }, 2);
`,
    );
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, [writer], { stdio: 'ignore' });
    try {
      const start = Date.now();
      while (!existsSync(ready)) {
        if (Date.now() - start > 30_000) throw new Error('the writer did not start');
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 200));
      const t0 = Date.now();
      const b = await new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
        const p = spawn('bash', [join(deployDir, 'backup.sh'), 'nightly'], {
          env: { ...process.env, DB_PATH: dbPath, BACKUP_DIR: backups },
        });
        let out = '';
        let err = '';
        p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
        p.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
        p.on('close', (status) => resolve({ status, out, err }));
      });
      expect(b.status, b.err).toBe(0);
      expect(Date.now() - t0).toBeLessThan(60_000);
    } finally {
      child.kill('SIGKILL');
      await new Promise((r) => child.once('exit', r));
    }
    const [file] = readdirSync(backups);
    // Restored by restore.sh, as on the server: whole, and consistent (every transaction all or nothing).
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    const stopped = join(dir!, 'systemctl-stopped');
    writeFileSync(stopped, '#!/usr/bin/env bash\nexit 3\n');
    chmodSync(stopped, 0o755);
    const r = sh('restore.sh', [join(backups, file!)], {
      DB_PATH: dbPath,
      LKB_SYSTEMCTL: stopped,
      LKB_ENV_FILE: join(dir!, 'none.env'),
    });
    expect(r.status, r.err).toBe(0);
    const restored = openDatabase(dbPath);
    try {
      expect(restored.pragma('integrity_check', { simple: true })).toBe('ok');
      const a = restored.prepare('SELECT count(*) AS c FROM pair_a').get() as { c: number };
      const bb = restored.prepare('SELECT count(*) AS c FROM pair_b').get() as { c: number };
      expect(a.c).toBeGreaterThanOrEqual(3000);
      expect(bb.c).toBe(a.c);
      expect(runMigrations(restored).applied).toEqual([]);
    } finally {
      restored.close();
    }
  }, 120_000);
});
