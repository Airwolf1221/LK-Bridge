/**
 * BACKUP-1 (issue #321): the monthly verify looks at the wiki. Its newest database copy on Drive is downloaded, unpacked
 * and checked as the restore checks it; it must be as fresh as the bridge's; every image it refers to must be on Drive
 * (apart from those deleted for good on purpose); and a sample of them is downloaded and re-hashed. The wiki is checked
 * even when the snapshot store is missing; an installation without a wiki has no wiki findings. With the fake rclone and
 * a local "Drive": nothing reaches Google.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { relativePathOf, WikiImageFiles } from '../../src/wiki/images/store.js';
import { WikiService } from '../../src/wiki/service.js';
import { ARKONA_CALENDAR } from '../wiki/helpers.js';
import { makeWorld, type World } from './world.js';

let w: World;
let imageDir: string;
let shas: string[];

const png = (r: number) =>
  sharp({ create: { width: 6, height: 4, channels: 3, background: { r, g: 40, b: 90 } } })
    .png()
    .toBuffer();

/** A wiki holding `n` images, and its database copy as backup.sh names it (the bridge's newest is 20261113T041500Z). */
async function wikiWith(n: number, at = '20261113T041600Z'): Promise<void> {
  const path = join(w.dir, 'data', 'wiki.db');
  rmSync(path, { force: true });
  const svc = WikiService.open(path);
  svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
  const files = new WikiImageFiles(svc.db, imageDir);
  shas = [];
  for (let i = 0; i < n; i++) shas.push((await files.put(await png(10 + i * 20))).sha256);
  svc.close();
  writeFileSync(join(w.backupDir, `wiki-nightly-${at}.db.gz`), gzipSync(readFileSync(path)), { mode: 0o600 });
}

const recordWiki = () =>
  w.db
    .prepare('INSERT INTO wiki_installation (id, slug, primary_since, recorded_at) VALUES (1, ?, ?, ?)')
    .run('arkona', Date.UTC(2026, 11, 17), Date.UTC(2026, 11, 17));

const onDrive = (sha: string) => join(w.remote, 'wiki-images', relativePathOf(sha));

beforeEach(async () => {
  w = await makeWorld();
  imageDir = join(w.dir, 'data', 'wiki-images');
  // Every image and object sampled, so a single bad one is always found.
  w.store.saveSettingsJson(JSON.stringify({ verifySampleMin: 1000 }));
});
afterEach(async () => {
  await w.close();
});

describe('BACKUP-1: the verify checks the wiki', () => {
  it("BACKUP-1 the verify checks the wiki's newest copy and a sample of its images, and says so in its result", async () => {
    await wikiWith(3);
    recordWiki();
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    const id = await w.runner().verify('request');
    const run = w.store.run(id)!;
    expect(w.store.findings(id)).toEqual([]);
    expect(run.state).toBe('succeeded');
    expect(run.detail).toMatchObject({
      wiki: 'checked',
      wikiDatabase: 'wiki-nightly-20261113T041600Z.db.gz: ok',
      wikiCopyAt: '2026-11-13T04:16:00.000Z',
      wikiImagesOnDrive: 3,
      wikiImagesReferenced: 3,
      wikiImagesSampled: 3,
      wikiImagesChecked: 3,
      // The store and the bridge's database are still checked, after the wiki.
      objectsOnDrive: 3,
      database: 'nightly-20261113T041500Z.db.gz: ok',
    });
    // The result line: the wiki first, its copy and date, its images on Drive and the sample.
    expect(run.message).toMatch(
      /^All good: wiki: database wiki-nightly-20261113T041600Z\.db\.gz: ok \(taken 13 November 2026, 04:16 UTC\), 3 images on Drive \(3 referenced\), 3 of 3 sampled re-hashed; 3 objects/,
    );
  });

  it('samples the images by the same percentage and minimum as the store, counted on their own', async () => {
    await wikiWith(4);
    w.store.saveSettingsJson(JSON.stringify({ verifySampleMin: 2, verifySamplePercent: 1 }));
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    const id = await w.runner().verify('request');
    expect(w.store.run(id)!.detail).toMatchObject({
      wikiImagesOnDrive: 4,
      wikiImagesSampled: 2,
      wikiImagesChecked: 2,
      sampled: 2,
    });
  });

  it('a recorded wiki with no copy of its database on Drive is a finding', async () => {
    recordWiki();
    await w.runner().copy('request');
    const id = await w.runner().verify('request');
    expect(w.store.run(id)!.state).toBe('failed');
    expect(w.store.findings(id)).toEqual([
      expect.objectContaining({
        kind: 'database_missing',
        path: 'database/wiki-*',
        detail: 'no copy of the wiki’s database on Drive',
      }),
    ]);
  });

  it('images on Drive without a copy of the wiki’s database are a finding, even with no record', async () => {
    await wikiWith(1);
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    rmSync(join(w.remote, 'database', 'wiki-nightly-20261113T041600Z.db.gz'));
    const id = await w.runner().verify('request');
    expect(w.store.findings(id).map((f) => [f.kind, f.path])).toEqual([
      ['database_missing', 'database/wiki-*'],
    ]);
  });

  it('a damaged copy of the wiki’s database is a finding', async () => {
    await wikiWith(1);
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    writeFileSync(
      join(w.remote, 'database', 'wiki-nightly-20261113T041600Z.db.gz'),
      gzipSync('this is not a SQLite database'),
    );
    const id = await w.runner().verify('request');
    expect(w.store.findings(id)).toEqual([
      expect.objectContaining({ kind: 'database_bad', path: 'database/wiki-nightly-20261113T041600Z.db.gz' }),
    ]);
    // The bridge's own copy under a wiki name is not the wiki's either.
    writeFileSync(
      join(w.remote, 'database', 'wiki-nightly-20261113T041600Z.db.gz'),
      readFileSync(join(w.backupDir, 'nightly-20261113T041500Z.db.gz')),
    );
    const id2 = await w.runner().verify('request');
    expect(w.store.findings(id2)).toEqual([
      expect.objectContaining({ kind: 'database_bad', detail: 'not the wiki’s database' }),
    ]);
  });

  it('a wiki copy more than a day older than the bridge’s is a finding, saying both dates', async () => {
    await wikiWith(1, '20261111T041600Z');
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    const id = await w.runner().verify('request');
    const f = w.store.findings(id);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      kind: 'database_missing',
      path: 'database/wiki-nightly-20261111T041600Z.db.gz',
    });
    expect(f[0]!.detail).toContain('11 November 2026, 04:16 UTC');
    expect(f[0]!.detail).toContain('nightly-20261113T041500Z.db.gz, from 13 November 2026, 04:15 UTC');
  });

  it('an image missing from Drive, and a damaged one in the sample, are findings', async () => {
    await wikiWith(3);
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    rmSync(onDrive(shas[0]!));
    writeFileSync(onDrive(shas[1]!), 'damaged');
    const id = await w.runner().verify('request');
    expect(w.store.run(id)!.state).toBe('failed');
    const f = w.store.findings(id).map((x) => [x.kind, x.path]);
    expect(f).toEqual(
      expect.arrayContaining([
        ['missing', `wiki-images/${relativePathOf(shas[0]!)}`],
        ['corrupt', `wiki-images/${relativePathOf(shas[1]!)}`],
      ]),
    );
    expect(f).toHaveLength(2);
  });

  it('an image deleted for good on purpose (listed on Drive) is not a finding', async () => {
    await wikiWith(2);
    // Deleted for good: its file gone from the image directory, its fingerprint on the list that goes with every copy.
    rmSync(join(imageDir, relativePathOf(shas[0]!)));
    writeFileSync(
      join(imageDir, 'deleted-images.json'),
      JSON.stringify({ images: [{ sha256: shas[0], name: 'Old map', deletedAt: '2026-11-12T10:00:00Z' }] }),
    );
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    const id = await w.runner().verify('request');
    expect(w.store.findings(id)).toEqual([]);
    expect(w.store.run(id)!.detail).toMatchObject({
      wikiImagesReferenced: 2,
      wikiImagesPassedOver: 1,
      wikiImagesSampled: 1,
    });
  });

  it('the wiki is still checked with no snapshot store on Drive', async () => {
    await wikiWith(2);
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    rmSync(join(w.remote, 'store'), { recursive: true, force: true });
    rmSync(onDrive(shas[1]!));
    const id = await w.runner().verify('request');
    expect(
      w.store
        .findings(id)
        .map((x) => x.kind)
        .sort(),
    ).toEqual(['missing', 'store_missing']);
    expect(w.store.run(id)!.detail).toMatchObject({
      wikiDatabase: 'wiki-nightly-20261113T041600Z.db.gz: ok',
      storeOnDrive: 'no',
      database: 'nightly-20261113T041500Z.db.gz: ok',
    });
    expect(w.store.run(id)!.message).toMatch(
      /wiki: database .*; no snapshot store on Drive; database nightly/,
    );
  });

  it('an installation without a wiki has no wiki findings', async () => {
    await w.runner().copy('request');
    const id = await w.runner().verify('request');
    expect(w.store.findings(id)).toEqual([]);
    expect(w.store.run(id)!.detail).toMatchObject({ wiki: null });
    expect(w.store.run(id)!.message).not.toMatch(/wiki/);
  });
});
