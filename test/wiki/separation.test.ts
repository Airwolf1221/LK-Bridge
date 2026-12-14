/**
 * W1 (ADR 0104 decision 2): the wiki keeps its own database. It never opens the bridge's, the bridge never opens the
 * wiki's, and the wiki is off unless WIKI_ENABLED is set (start-up is then exactly as before).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, wikiDbPath } from '../../src/config/index.js';
import { registryEntry } from '../../src/config/registry.js';
import { defaultMigrationsDir, runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { openWikiDatabase, WIKI_APPLICATION_ID, WikiDatabaseError } from '../../src/wiki/db.js';

const base = {
  BRIDGE_PUBLIC_URL: 'https://lk.example.test',
  LK_API_KEY: 'test-key-not-real',
  LK_PROJECT_ID: 'proj_test',
  SESSION_SECRET: 'x'.repeat(32),
  JWT_SIGNING_KEY: 'y'.repeat(32),
};

let dir = '';
const tmp = () => (dir = mkdtempSync(join(tmpdir(), 'wiki-sep-')));
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('the wiki’s own database', () => {
  it('is stamped as the wiki’s and holds only the wiki’s tables', () => {
    const path = join(tmp(), 'wiki.db');
    const { db } = openWikiDatabase(path);
    expect(db.pragma('application_id', { simple: true })).toBe(WIKI_APPLICATION_ID);
    const tables = db
      .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all();
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining(['wikis', 'entities', 'facts', 'blocks']),
    );
    expect(tables.map((t) => t.name)).not.toContain('snapshots');
    db.close();
    // Reopening is idempotent.
    openWikiDatabase(path).db.close();
  });

  it('refuses the bridge’s database, by path or by contents', () => {
    const d = tmp();
    const bridgePath = join(d, 'bridge.db');
    const bridge = openDatabase(bridgePath);
    runMigrations(bridge, defaultMigrationsDir());
    bridge.close();
    expect(() => openWikiDatabase(bridgePath, { bridgeDbPath: bridgePath })).toThrow(/same file/);
    expect(() => openWikiDatabase(join(d, '.', 'bridge.db'), { bridgeDbPath: bridgePath })).toThrow(
      WikiDatabaseError,
    );
    // Even when told nothing about the bridge, a database with other tables is not the wiki's.
    expect(() => openWikiDatabase(bridgePath)).toThrow(/not the wiki's/);
  });

  it('is refused by the bridge', () => {
    const path = join(tmp(), 'wiki.db');
    openWikiDatabase(path).db.close();
    expect(() => openDatabase(path)).toThrow(/wiki's database/);
  });
});

describe('settings', () => {
  it('leaves the wiki off by default, with its database beside the bridge’s', () => {
    const c = loadConfig({ ...base, DB_PATH: '/var/lib/lk-bridge/bridge.db' });
    expect(c.wiki).toEqual({
      enabled: false,
      dbPath: '/var/lib/lk-bridge/wiki.db',
      // W3a: the trial wiki beside the wiki by default.
      trialDbPath: '/var/lib/lk-bridge/wiki-trial.db',
      mode: 'shadow',
      shadowSync: false,
      imageDir: '/var/lib/lk-bridge/wiki-images',
      imageServing: 'bridge',
    });
    expect(wikiDbPath(':memory:', undefined)).toBe(':memory:');
  });

  it('refuses WIKI_DB_PATH equal to DB_PATH when the wiki is on', () => {
    expect(() =>
      loadConfig({
        ...base,
        DB_PATH: '/srv/bridge.db',
        WIKI_ENABLED: 'true',
        WIKI_DB_PATH: '/srv/bridge.db',
      }),
    ).toThrow(ConfigError);
    expect(
      loadConfig({ ...base, DB_PATH: '/srv/bridge.db', WIKI_ENABLED: 'true', WIKI_DB_PATH: '/srv/w.db' })
        .wiki,
    ).toEqual({
      enabled: true,
      dbPath: '/srv/w.db',
      trialDbPath: '/srv/wiki-trial.db',
      mode: 'shadow',
      shadowSync: false,
      // W2b: the image directory beside the bridge's database by default, served by the bridge.
      imageDir: '/srv/wiki-images',
      imageServing: 'bridge',
    });
  });

  it('refuses WIKI_TRIAL_DB_PATH equal to the wiki’s or the bridge’s file', () => {
    for (const trial of ['/srv/w.db', '/srv/bridge.db'])
      expect(() =>
        loadConfig({
          ...base,
          DB_PATH: '/srv/bridge.db',
          WIKI_ENABLED: 'true',
          WIKI_DB_PATH: '/srv/w.db',
          WIKI_TRIAL_DB_PATH: trial,
        }),
      ).toThrow(ConfigError);
  });

  it('registers the settings as bootstrap (they take effect at start-up)', () => {
    for (const key of ['WIKI_ENABLED', 'WIKI_DB_PATH', 'WIKI_TRIAL_DB_PATH', 'WIKI_SHADOW_SYNC']) {
      const s = registryEntry(key);
      expect(s, key).toMatchObject({ applies: 'bootstrap', editedOn: 'server' });
      expect(s && 'secret' in s ? s.secret : false, key).toBeFalsy();
    }
  });
});
