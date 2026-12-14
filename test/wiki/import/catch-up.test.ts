/**
 * OPS1 (ADR 0111): "Catch up now" reports what it is doing: the shadow sync records the run going on (pages and images
 * done, of the total) and how the owner's last catch-up ended; the Wiki page's status says the sync's state in plain
 * words, and when the wiki or the sync is off, or the wiki has not been imported, says so and what to do. Fixtures
 * only: no snapshot service, governor or LegendKeeper.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runImport, type ImportProgress } from '../../../src/wiki/import/importer.js';
import { wikiStatus, type WikiStatusInput } from '../../../src/wiki/import/status.js';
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

const input = (over: Partial<WikiStatusInput> = {}): WikiStatusInput => ({
  project: { id: PROJECT, name: WIKI },
  wiki,
  wikiEnabled: true,
  sync: null,
  imageDir: dir,
  snapshot: (id) => g.world.snapshots.find((s) => s.id === id) ?? null,
  changesAfter: () => [],
  ...over,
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

describe('the Wiki page’s status in plain words', () => {
  it('says the wiki is off, and what to do', () => {
    const s = wikiStatus(input({ wiki: null, wikiEnabled: false }));
    expect(s.blocked).toMatchObject({ code: 'WIKI_OFF' });
    expect(s.summary).toBe('The wiki is switched off in this bridge (WIKI_ENABLED).');
    expect(s.blocked!.todo).toMatch(/Turn on WIKI_ENABLED/);
    expect(s.syncEnabled).toBe(false);
  });

  it('says the shadow sync is off, and what to do, still showing the last run', async () => {
    await runImport(wiki, new BridgeReader(g.db), g.world, { wiki: WIKI, imageDir: dir });
    const s = wikiStatus(input());
    expect(s.blocked).toMatchObject({ code: 'WIKI_SYNC_OFF' });
    expect(s.blocked!.todo).toMatch(/Turn on WIKI_SHADOW_SYNC/);
    expect(s.lastRun).toMatchObject({ kind: 'full', ok: true });
  });

  it('says the wiki has not been imported into the bridge’s own file, and what to do', () => {
    const s = wikiStatus(input({ sync: syncOf() }));
    expect(s.blocked).toMatchObject({ code: 'WIKI_NOT_IMPORTED' });
    expect(s.blocked!.todo).toMatch(/npm run wiki:import/);
    expect(s.imported).toBe(false);
  });

  it('gives the last run and its snapshot, what is waiting, and the quick image summary', async () => {
    await runImport(wiki, new BridgeReader(g.db), g.world, { wiki: WIKI, imageDir: dir });
    const { completenessReport } = await import('../../../src/wiki/images/completeness.js');
    const newest = g.world.snapshots.at(-1)!;
    let asked: number | null = null;
    const s = wikiStatus(
      input({
        sync: syncOf(),
        changesAfter: (after) => {
          asked = after;
          return [
            { id: 'c1', takenAt: after + 1, pages: 3 },
            { id: 'c2', takenAt: after + 2, pages: 1 },
          ];
        },
        completeness: () =>
          completenessReport(wiki.db, WIKI, dir, { hosts: ['assets.example'], verifyBytes: false }),
      }),
    );
    expect(s.blocked).toBeNull();
    expect(s.lastRun).toMatchObject({
      kind: 'full',
      label: 'an import (the first import, or a catch-up)',
      snapshot: newest.id,
      snapshotTakenAt: newest.takenAt,
      ok: true,
    });
    expect(asked).toBe(newest.takenAt);
    expect(s.waiting).toMatchObject({ changeSnapshots: 2, pages: 4 });
    expect(s.waiting.missingImages).toBeGreaterThan(0);
    expect(s.images!.clean).toBe(false);
    expect(s.summary).toMatch(
      /^The shadow sync is on; waiting: 4 pages from 2 change snapshots not yet caught up and \d+ missing images?\.$/,
    );
    expect(s.fullReport).toBe('/api/admin/wiki/images?project=arkona');
  });

  it('says plainly when nothing is waiting', async () => {
    await runImport(wiki, new BridgeReader(g.db), g.world, { wiki: WIKI, imageDir: dir });
    const s = wikiStatus(input({ sync: syncOf() }));
    expect(s.summary).toBe('The shadow sync is on and the wiki is caught up: nothing is waiting.');
  });
});
