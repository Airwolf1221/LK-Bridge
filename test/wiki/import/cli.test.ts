/**
 * W2a (ADR 0105): the owner's commands end to end, on the production path: the bridge's database as a file and the
 * snapshot store's files on disk (`storeSource`), exactly as `npm run wiki:import` and `npm run wiki:shadow` read them
 * on the server. The bridge's database file is unchanged, byte for byte, afterwards.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { SnapshotStore } from '../../../src/snapshots/store.js';
import { main } from '../../../src/wiki/import/cli.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, PROJECT } from './fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const hashOf = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

it('imports from a bridge database file and an on-disk snapshot store, then compares, writing only the wiki', async () => {
  const bridgePath = join(dir, 'bridge.db');
  const f = buildFixture({ path: bridgePath });
  const store = new SnapshotStore(join(dir, 'snapshots'));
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
    svc.close();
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
