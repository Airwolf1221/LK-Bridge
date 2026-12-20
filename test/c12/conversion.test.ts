/**
 * C1.2 (ADR 0100): the start's conversion of stored plain lists (once, audited, idempotent), and the scalar
 * settings' record of the default they were set against (no notice invented for a value stored before C1.2).
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
} from '../../src/config/canon-defaults.js';
import { baselineScalarDefaults, scalarDefaultChange } from '../../src/config/default-notices.js';
import { envWithOverrides, readConfigOverrides } from '../../src/config/live.js';
import { loadToolsConfig } from '../../src/config/tools.js';
import {
  META_PREFIX,
  convertStoredListSettings,
  effectiveList,
  readMeta,
} from '../../src/config/layered-lists.js';
import { registryEntry } from '../../src/config/registry.js';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';

const SYSTEM_A = String.raw`\bSystem (?:mechanics|ledger|records?)\b`;
const SYSTEM_B = String.raw`\bprogression ledger\b`;

function freshDb(): Db {
  const db = openDatabase(':memory:');
  runMigrations(db);
  return db;
}
const store = (db: Db, key: string, value: unknown) =>
  db
    .prepare('INSERT INTO runtime_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)')
    .run(`dash.cfg.${key}`, JSON.stringify(value), 1, 'owner');
const stored = (db: Db, key: string): unknown =>
  JSON.parse(
    (
      db.prepare('SELECT value FROM runtime_settings WHERE key = ?').get(`dash.cfg.${key}`) as {
        value: string;
      }
    ).value,
  ) as unknown;
const auditRows = (db: Db) =>
  db
    .prepare(
      "SELECT actor, action, target, before, after FROM audit_log WHERE action = 'settings.list_converted'",
    )
    .all() as {
    actor: string;
    action: string;
    target: string;
    before: string;
    after: string;
  }[];

describe('the start converts stored plain lists, once', () => {
  it('the owner’s CLEANUP_PHRASE_PATTERNS: exactly the two System additions, nothing removed, audited', () => {
    const db = freshDb();
    store(
      db,
      'CLEANUP_PHRASE_PATTERNS',
      JSON.stringify([...DEFAULT_CLEANUP_PHRASE_PATTERNS, SYSTEM_A, SYSTEM_B]),
    );
    const done = convertStoredListSettings(db, 1_000);
    expect(done).toEqual([
      {
        key: 'CLEANUP_PHRASE_PATTERNS',
        generation: 'R3.1 (20 December 2026)',
        added: [SYSTEM_A, SYSTEM_B],
        removed: [],
        retired: [],
      },
    ]);
    const text = stored(db, 'CLEANUP_PHRASE_PATTERNS') as string;
    expect(JSON.parse(text)).toEqual({ add: [{ value: SYSTEM_A }, { value: SYSTEM_B }], remove: [] });
    const rows = auditRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: 'system', target: 'CLEANUP_PHRASE_PATTERNS' });
    expect(JSON.parse(rows[0]!.after)).toMatchObject({ added: [SYSTEM_A, SYSTEM_B], removed: [] });
    // The configuration loads it, and the bridge reads the same list as before, through the helper.
    const tools = loadToolsConfig(envWithOverrides({}, readConfigOverrides(db).values));
    expect(effectiveList('CLEANUP_PHRASE_PATTERNS', tools.cleanupPhrasePatterns)).toEqual([
      ...DEFAULT_CLEANUP_PHRASE_PATTERNS,
      SYSTEM_A,
      SYSTEM_B,
    ]);
  });

  it('is idempotent: a second start changes nothing and audits nothing', () => {
    const db = freshDb();
    store(db, 'CLEANUP_PHRASE_PATTERNS', JSON.stringify([...DEFAULT_CLEANUP_PHRASE_PATTERNS, SYSTEM_A]));
    store(db, 'CLEANUP_HEADING_PATTERNS', JSON.stringify([...DEFAULT_CLEANUP_HEADING_PATTERNS, 'sword']));
    expect(convertStoredListSettings(db, 1_000)).toHaveLength(2);
    const after = {
      phrases: stored(db, 'CLEANUP_PHRASE_PATTERNS'),
      headings: stored(db, 'CLEANUP_HEADING_PATTERNS'),
      meta: readMeta(db, 'CLEANUP_PHRASE_PATTERNS'),
    };
    expect(convertStoredListSettings(db, 2_000)).toEqual([]);
    expect(convertStoredListSettings(db, 3_000)).toEqual([]);
    expect({
      phrases: stored(db, 'CLEANUP_PHRASE_PATTERNS'),
      headings: stored(db, 'CLEANUP_HEADING_PATTERNS'),
      meta: readMeta(db, 'CLEANUP_PHRASE_PATTERNS'),
    }).toEqual(after);
    expect(auditRows(db)).toHaveLength(2);
    expect(JSON.parse(stored(db, 'CLEANUP_HEADING_PATTERNS') as string)).toEqual({
      add: [{ value: 'sword' }],
      remove: [],
    });
  });

  it('W7a.4: leaves a retired list’s saved value as it was (no data dropped)', () => {
    const db = freshDb();
    const line = 'the, and, sword';
    store(db, 'RETIRED_TERM_STOPLIST', line);
    expect(convertStoredListSettings(db, 1_000)).toEqual([]);
    expect(stored(db, 'RETIRED_TERM_STOPLIST')).toBe(line);
    expect(readMeta(db, 'RETIRED_TERM_STOPLIST')).toBeNull();
  });

  it('records what the owner has seen for every list, stored or not; a fresh bridge has nothing new', () => {
    const db = freshDb();
    convertStoredListSettings(db, 1_000);
    for (const key of ['CLEANUP_PHRASE_PATTERNS', 'CLEANUP_HEADING_PATTERNS'])
      expect(readMeta(db, key)?.seen?.length).toBeGreaterThan(0);
    expect(auditRows(db)).toEqual([]);
  });
});

describe('scalar settings remember the default they were set against', () => {
  it('a value stored before C1.2 gets this version’s default: no notice is invented', () => {
    const db = freshDb();
    store(db, 'IMAGE_MAX_FRAMES', 150);
    expect(baselineScalarDefaults(db, 1_000)).toBe(1);
    expect(baselineScalarDefaults(db, 2_000)).toBe(0);
    const e = registryEntry('IMAGE_MAX_FRAMES')!;
    expect(readMeta(db, 'IMAGE_MAX_FRAMES')).toEqual({ defaultAtSet: e.default });
    expect(scalarDefaultChange(e, readMeta(db, 'IMAGE_MAX_FRAMES'), true)).toBeNull();
  });

  it('a default changed since the owner set the value is a notice until acknowledged', () => {
    const e = registryEntry('IMAGE_MAX_FRAMES')!;
    expect(scalarDefaultChange(e, { defaultAtSet: 250 }, true)).toEqual({ from: 250, to: e.default });
    expect(scalarDefaultChange(e, { defaultAtSet: 250, acknowledged: e.default }, true)).toBeNull();
    // Not overridden: the default applies, nothing to say.
    expect(scalarDefaultChange(e, { defaultAtSet: 250 }, false)).toBeNull();
    expect(META_PREFIX).toBe('dash.settingmeta.');
  });
});
