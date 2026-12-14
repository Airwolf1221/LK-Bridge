/**
 * W2a (ADR 0105): the owner's commands end to end, on the production path: the bridge's database as a file and the
 * snapshot store's files on disk (`storeSource`), exactly as `npm run wiki:import` and `npm run wiki:shadow` read them
 * on the server. The bridge's database file is unchanged, byte for byte, afterwards.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { SnapshotStore } from '../../../src/snapshots/store.js';
import { main } from '../../../src/wiki/import/cli.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, PROJECT, type Built } from './fixture.js';
import { buildRealShaped } from './realshape.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const hashOf = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** The fixture's snapshots into an on-disk store beside its database file, indexed as the bridge indexes them. */
async function toDisk(f: Built, at: string): Promise<void> {
  const store = new SnapshotStore(join(at, 'snapshots'));
  await store.ensure();
  for (const piece of f.world.pieces.values())
    await store.putBytes(Buffer.from(JSON.stringify(piece)), { compress: 'text' });
  const manifest = (await f.world.manifest(f.full))!;
  const rel = await store.writeManifest(manifest);
  f.db
    .prepare(
      "INSERT INTO snapshots (id, project_id, kind, state, taken_at, started_at, pages, pieces, path) VALUES (?, ?, 'full', 'complete', ?, ?, ?, 0, ?)",
    )
    .run(
      f.full,
      PROJECT,
      Date.parse(manifest.takenAt),
      Date.parse(manifest.takenAt),
      manifest.pages.length,
      rel,
    );
  f.db.pragma('wal_checkpoint(TRUNCATE)');
  f.db.close();
}

it('imports from a bridge database file and an on-disk snapshot store, then compares, writing only the wiki', async () => {
  const bridgePath = join(dir, 'bridge.db');
  const f = buildFixture({ path: bridgePath });
  await toDisk(f, dir);
  const before = hashOf(bridgePath);

  vi.stubEnv('DB_PATH', bridgePath);
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    const wiki = join(dir, 'wiki.db');
    expect(await main('import', ['--wiki', wiki, '--json', '--report', join(dir, 'report.json')])).toBe(0);
    const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as {
      failures: unknown[];
      pages: { total: number };
    };
    expect(report.failures).toEqual([]);
    expect(report.pages.total).toBe(f.specs.size);
    expect(await main('import', ['--wiki', wiki, '--json'])).toBe(0);
    expect(await main('shadow', ['--wiki', wiki, '--json'])).toBe(0);
    const shadow = JSON.parse(String(out.mock.calls.at(-1)![0])) as {
      pages: { differing: number; compared: number };
    };
    expect(shadow.pages.differing).toBe(0);
    expect(shadow.pages.compared).toBeGreaterThan(5);
    const svc = WikiService.open(wiki);
    expect(svc.entity('arkona', 'Mehrana al-Khalid').type).toBe('character');
    // W3b (ADR 0114): once primary, the import refuses; --rebuild needs the owner to name the wiki.
    svc.db.prepare('UPDATE wikis SET primary_since = ?').run(Date.UTC(2026, 11, 14));
    svc.close();
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(await main('import', ['--wiki', wiki, '--json'])).toBe(2);
      expect(String(err.mock.calls.at(-1)![0])).toContain('has been primary since');
      expect(await main('import', ['--wiki', wiki, '--json', '--rebuild'])).toBe(2);
      expect(String(err.mock.calls.at(-1)![0])).toContain('--confirm-rebuild arkona');
      expect(
        await main('import', ['--wiki', wiki, '--json', '--rebuild', '--confirm-rebuild', 'other']),
      ).toBe(2);
      expect(await main('import', ['--wiki', wiki, '--json', '--check'])).toBe(0);
      expect(
        await main('import', ['--wiki', wiki, '--json', '--rebuild', '--confirm-rebuild', 'arkona']),
      ).toBe(0);
    } finally {
      err.mockRestore();
    }
  } finally {
    out.mockRestore();
    vi.unstubAllEnvs();
  }
  expect(hashOf(bridgePath)).toBe(before);
});

it('refuses to run without a wiki file named', async () => {
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  expect(await main('import', [])).toBe(2);
  err.mockRestore();
});

it('--plan classifies and writes nothing; a real import of an implausible plan refuses with exit 3, leaving no file', async () => {
  const at = mkdtempSync(join(dir, 'real-'));
  const bridgePath = join(at, 'bridge.db');
  await toDisk(buildRealShaped({ path: bridgePath, styleNotes: 30 }), at);
  const before = hashOf(bridgePath);
  vi.stubEnv('DB_PATH', bridgePath);
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    expect(await main('import', ['--plan'])).toBe(0);
    const plan = String(out.mock.calls.at(-1)![0]);
    expect(plan).toMatch(/^Plan: 145 pages\. Nothing has been written\./);
    expect(plan).toMatch(/\n {2}governance: 35 \(e\.g\. /);
    expect(plan).toContain('Style Note 1: inherited from the listed Style Notes (style)');
    expect(plan).toContain(
      'AI REPOSITORY: listed itself; only its listed tabs bfrv43jr, l41y28c8, p5rcvxze, xd9gzkel',
    );
    expect(plan).toMatch(
      /IMPLAUSIBLE: a real import would refuse to write:\n {2}- governance would claim 35 of 145/,
    );
    expect(readdirNames(at)).toEqual(['bridge.db', 'snapshots']);

    const wiki = join(at, 'wiki.db');
    expect(await main('import', ['--wiki', wiki])).toBe(3);
    expect(String(out.mock.calls.at(-1)![0])).toMatch(/^REFUSED: the import of arkona/);
    expect(existsSync(wiki)).toBe(false);

    // The threshold is a setting: raised, the same import goes ahead.
    vi.stubEnv('WIKI_IMPORT_MAX_GOVERNANCE_SHARE', '0.5');
    expect(await main('import', ['--wiki', wiki, '--json'])).toBe(0);
    const svc = WikiService.open(wiki);
    expect(svc.entity('arkona', 'Character 01').type).toBe('character');
    svc.close();
  } finally {
    out.mockRestore();
    err.mockRestore();
    vi.unstubAllEnvs();
  }
  expect(hashOf(bridgePath)).toBe(before);
});

function readdirNames(at: string): string[] {
  return readdirSync(at)
    .filter((n) => !n.startsWith('bridge.db-'))
    .sort();
}
