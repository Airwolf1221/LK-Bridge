/**
 * OPS1 (ADR 0111): "Catch up now" reports what it is doing: the shadow sync records the run going on (pages and images
 * done, of the total) and how the owner's last catch-up ended; W4f (ADR 0135) removed the Wiki page that showed them. Fixtures
 * only: no snapshot service, governor or LegendKeeper.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runImport, type ImportProgress } from '../../../src/wiki/import/importer.js';
import { ShadowSync, type SyncRunning } from '../../../src/wiki/import/sync.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, PROJECT, type Built } from './fixture.js';

const WIKI = 'arkona';
let g: Built;
let wiki: WikiService;
let dir: string;

beforeEach(() => {
  g = buildFixture();
  wiki = WikiService.open(':memory:');
  dir = mkdtempSync(join(tmpdir(), 'lkb-wiki-catchup-'));
});
afterEach(() => {
  wiki.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The fixture's snapshots, each read yielding to the event loop as the real store's reads do. */
const yielding = (): typeof g.world => {
  const w = g.world;
  return Object.assign(Object.create(Object.getPrototypeOf(w) as object) as typeof w, w, {
    piece: async (sha: string) => {
      await new Promise((r) => setImmediate(r));
      return w.piece(sha);
    },
  });
};

const syncOf = () =>
  new ShadowSync({
    wiki: () => wiki,
    bridge: () => new BridgeReader(g.db),
    source: yielding,
    slugOf: () => WIKI,
    images: () => ({ imageDir: dir }),
  });

describe('the importer reports its progress', () => {
  it('goes through its phases, with pages and images done of the total, ending at the total', async () => {
    const seen: ImportProgress[] = [];
    await runImport(wiki, new BridgeReader(g.db), g.world, {
      wiki: WIKI,
      imageDir: dir,
      onProgress: (p) => seen.push(p),
    });
    const phases = [...new Set(seen.map((p) => p.phase))];
    expect(phases).toEqual(['reading', 'planning', 'entities', 'images', 'pages', 'finishing']);
    const last = seen.at(-1)!;
    expect(last.pages.total).toBeGreaterThan(0);
    expect(last.pages.done).toBe(last.pages.total);
    expect(last.images.done).toBe(last.images.total);
    // Never more done than the total, and never going backwards.
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!.pages.done).toBeLessThanOrEqual(Math.max(seen[i]!.pages.total, 0));
      if (seen[i]!.pages.total === seen[i - 1]!.pages.total)
        expect(seen[i]!.pages.done).toBeGreaterThanOrEqual(seen[i - 1]!.pages.done);
    }
  });
});

describe('Catch up now', () => {
  it('shows its progress while it runs and its result once done', async () => {
    await runImport(wiki, new BridgeReader(g.db), g.world, { wiki: WIKI, imageDir: dir });
    const sync = syncOf();
    expect(sync.catchUp(PROJECT)).toBe('queued');
    // Asked twice: not queued again.
    expect(sync.catchUp(PROJECT)).toBe('already');
    expect(sync.catchUpPending(PROJECT)).not.toBeNull();
    const during: SyncRunning[] = [];
    let done = false;
    void sync.idle().then(() => (done = true));
    while (!done) {
      const r = sync.running();
      if (r) during.push(r);
      await new Promise((res) => setImmediate(res));
    }
    await sync.idle();
    expect(during.length).toBeGreaterThan(0);
    expect(during.every((r) => r.kind === 'catch-up' && r.projectId === PROJECT)).toBe(true);
    expect(during.some((r) => r.progress.phase === 'pages' || r.progress.phase === 'images')).toBe(true);
    expect(sync.running()).toBeNull();
    expect(sync.catchUpPending(PROJECT)).toBeNull();
    const last = sync.lastCatchUp(PROJECT)!;
    expect(last.ok).toBe(true);
    // Nothing had changed since the import: every page was skipped by its fingerprint; the image no snapshot holds is
    // still missing (no governed fetch in this test).
    expect(last.summary).toMatch(
      /^Every page was already up to date; 0 images fetched; \d+ images? (is|are) still missing\.$/,
    );
    expect(last.stillMissing).toBeGreaterThan(0);
    expect(last.finishedAt).toBeGreaterThanOrEqual(last.startedAt!);
    // And a new request is taken again.
    expect(sync.catchUp(PROJECT)).toBe('queued');
    await sync.idle();
  });

  it('records a failure in words', async () => {
    await runImport(wiki, new BridgeReader(g.db), g.world, { wiki: WIKI, imageDir: dir });
    const sync = new ShadowSync({
      wiki: () => wiki,
      bridge: () => {
        throw new Error('the bridge database cannot be read');
      },
      source: () => g.world,
      slugOf: () => WIKI,
      images: () => ({ imageDir: dir }),
    });
    expect(sync.catchUp(PROJECT)).toBe('queued');
    await sync.idle();
    expect(sync.lastCatchUp(PROJECT)).toMatchObject({
      ok: false,
      summary: 'The catch-up failed: the bridge database cannot be read',
    });
  });

  it('is refused before the first import (the old route’s 409), and fetchMissingImages still answers', () => {
    const sync = syncOf();
    expect(sync.catchUp(PROJECT)).toBe('not_imported');
    expect(sync.fetchMissingImages(PROJECT)).toBe(false);
  });
});
