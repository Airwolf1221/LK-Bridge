/**
 * BACKUP-1 (issue #321): bridge.db records that this installation has a wiki, and a recorded wiki whose file is missing,
 * or holds no wiki, stops the start before anything creates the file. With no record a new installation starts as
 * before; `npm run wiki:start-empty` (the bridge stopped) clears the record for an empty wiki on purpose.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';
import {
  main,
  missingWikiRefusal,
  readWikiRecord,
  recordWiki,
  START_EMPTY_COMMAND,
  wikiFileProblem,
} from '../../src/wiki/installation.js';
import { main as imagesCli } from '../../src/wiki/images/cli.js';
import { markPrimary } from '../../src/wiki/mode.js';
import { WikiService } from '../../src/wiki/service.js';
import { ARKONA_CALENDAR } from './helpers.js';

let dir: string;
let bridgePath: string;
let wikiPath: string;
let bridge: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lkb-backup1-'));
  bridgePath = join(dir, 'bridge.db');
  wikiPath = join(dir, 'wiki.db');
  bridge = openDatabase(bridgePath);
  runMigrations(bridge);
});
afterEach(() => {
  try {
    bridge.close();
  } catch {
    // closed by the test
  }
  rmSync(dir, { recursive: true, force: true });
});

const DEC_17 = Date.UTC(2026, 11, 17);

function makeWiki(path = wikiPath): WikiService {
  const svc = WikiService.open(path);
  svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
  return svc;
}

/** The real server, started as systemd starts it, as far as the wiki's check (it stops there, or is stopped). */
function startServer(): { status: number | null; err: string } {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: new URL('../../', import.meta.url).pathname,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      PATH: process.env.PATH,
      DB_PATH: bridgePath,
      WIKI_ENABLED: 'true',
      WIKI_DB_PATH: wikiPath,
      BRIDGE_PUBLIC_URL: 'https://lk.example.test',
      SESSION_SECRET: randomBytes(32).toString('base64'),
      JWT_SIGNING_KEY: randomBytes(32).toString('base64'),
    },
  });
  return { status: r.status, err: r.stderr };
}

describe('BACKUP-1: the record that this installation has a wiki', () => {
  it('is filled from the wiki that is open: its slug and since when it has been primary', () => {
    expect(readWikiRecord(bridge)).toBeNull();
    const svc = makeWiki();
    expect(recordWiki(bridge, svc.db, DEC_17)).toEqual({
      slug: 'arkona',
      primarySince: null,
      recordedAt: DEC_17,
    });
    markPrimary(svc.db, DEC_17 + 1000);
    // A later start keeps when it was first recorded, and learns since when it is primary.
    expect(recordWiki(bridge, svc.db, DEC_17 + 86_400_000)).toEqual({
      slug: 'arkona',
      primarySince: DEC_17 + 1000,
      recordedAt: DEC_17,
    });
    svc.close();
  });

  it('the wiki:images report never creates a missing wiki file', () => {
    const err: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((c) => (err.push(String(c)), true));
    try {
      expect(imagesCli(['--wiki', wikiPath])).toBe(2);
    } finally {
      spy.mockRestore();
    }
    expect(err.join('')).toContain(`There is no wiki file at ${wikiPath}: nothing was created.`);
    expect(existsSync(wikiPath)).toBe(false);
  });

  it('records nothing from a file that holds no wiki yet', () => {
    const svc = WikiService.open(wikiPath);
    expect(recordWiki(bridge, svc.db, DEC_17)).toBeNull();
    svc.close();
  });
});

describe('BACKUP-1 a recorded wiki that is missing, or empty, stops the start', () => {
  beforeEach(() => {
    bridge
      .prepare('INSERT INTO wiki_installation (id, slug, primary_since, recorded_at) VALUES (1, ?, ?, ?)')
      .run('arkona', DEC_17, DEC_17);
  });

  it('BACKUP-1 a recorded wiki that is missing stops the real start: no file is created, and the message names the restore', () => {
    bridge.close();
    const r = startServer();
    expect(r.status).toBe(1);
    expect(r.err).toContain(
      `The wiki's database is missing: bridge.db records that this installation has the wiki arkona, primary since 2026-12-17, but ${wikiPath} does not exist.`,
    );
    expect(r.err).toContain('nothing was created or changed');
    expect(r.err).toContain('"Backups and restore"');
    expect(r.err).toContain('"Disaster recovery from Google Drive"');
    // The command for an empty wiki on purpose comes last.
    expect(r.err.trim().split('\n').pop()).toContain(START_EMPTY_COMMAND);
    expect(existsSync(wikiPath)).toBe(false);
    expect(existsSync(`${wikiPath}-wal`)).toBe(false);
  });

  it('an empty file, or one holding no wiki, stops the start too, and is left as it was', () => {
    writeFileSync(wikiPath, '');
    expect(missingWikiRefusal(readWikiRecord(bridge), wikiPath)).toMatch(
      /^The wiki's database is empty: .* is an empty file\./,
    );
    expect(statSync(wikiPath).size).toBe(0);
    rmSync(wikiPath);
    // What the old start made of a missing file: the wiki's tables, and no wiki in them.
    WikiService.open(wikiPath).close();
    const size = statSync(wikiPath).size;
    expect(wikiFileProblem(wikiPath)).toEqual({ kind: 'empty', detail: 'holds no wiki' });
    expect(missingWikiRefusal(readWikiRecord(bridge), wikiPath)).toMatch(/holds no wiki\./);
    expect(statSync(wikiPath).size).toBe(size);
    // Another database under the wiki's name.
    const other = openDatabase(join(dir, 'other.db'));
    other.close();
    expect(wikiFileProblem(join(dir, 'other.db'))).toEqual({
      kind: 'empty',
      detail: 'is not the wiki’s database',
    });
  });

  it('a wiki that is there starts; with no record a missing wiki starts as before', () => {
    makeWiki().close();
    expect(missingWikiRefusal(readWikiRecord(bridge), wikiPath)).toBeNull();
    rmSync(wikiPath);
    expect(missingWikiRefusal(null, wikiPath)).toBeNull();
    expect(existsSync(wikiPath)).toBe(false);
  });

  it('after wiki:start-empty (the bridge stopped) it starts, and the command says what it did', () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      out: (s: string) => out.push(s),
      err: (s: string) => err.push(s),
      now: () => DEC_17 + 5_000,
    };
    // A running bridge (a fresh heartbeat) is refused, and nothing changes.
    bridge
      .prepare(
        "INSERT INTO bridge_instance (slot, instance_id, pid, hostname, started_at, heartbeat_at) VALUES (1, 'i', 4242, 'srv', ?, ?)",
      )
      .run(DEC_17, DEC_17);
    expect(main(['--db', bridgePath], io)).toBe(1);
    expect(err.join('\n')).toMatch(/^REFUSED: the bridge is running \(pid 4242 on srv\)/);
    expect(readWikiRecord(bridge)).not.toBeNull();
    // Stopped (its heartbeat long gone): the record is cleared, and it says so.
    expect(main(['--db', bridgePath], { ...io, now: () => DEC_17 + 3_600_000 })).toBe(0);
    expect(out.join('\n')).toContain('Cleared the record of the wiki arkona (recorded since 2026-12-17)');
    expect(out.join('\n')).toContain('creates an empty wiki.db');
    expect(readWikiRecord(bridge)).toBeNull();
    expect(missingWikiRefusal(readWikiRecord(bridge), wikiPath)).toBeNull();
    // Again: nothing to clear.
    expect(main(['--db', bridgePath], { ...io, now: () => DEC_17 + 3_600_000 })).toBe(0);
    expect(out.pop()).toMatch(/records no wiki: nothing to clear/);
  });
});
