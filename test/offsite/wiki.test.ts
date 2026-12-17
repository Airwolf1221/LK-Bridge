/**
 * W2b (ADR 0108): the wiki in the off-site copy, with the fake rclone (nothing reaches Google or Drive). Its database
 * copies go with the bridge's; each image goes once (`--ignore-existing`: a file already on Drive is never sent again,
 * whatever its time); a restore pulls both and checks that every image the wiki refers to is there and whole.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { relativePathOf, WikiImageFiles } from '../../src/wiki/images/store.js';
import { thumbPathOf } from '../../src/wiki/images/thumbs.js';
import { tileDirOf } from '../../src/wiki/maps/tiles.js';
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

/** A wiki holding images, and its database copy as backup.sh names it. */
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

beforeEach(async () => {
  w = await makeWorld();
  imageDir = join(w.dir, 'data', 'wiki-images');
});
afterEach(async () => {
  await w.close();
});

describe('the off-site copy of the wiki', () => {
  it('copies its database copies and sends each image once, never again', async () => {
    await wikiWith(2);
    // W5a.2 (ADR 0134): a thumbnail (derived, made again on request) and a file still being written sit beside them.
    const thumb = join(imageDir, thumbPathOf(shas[0]!, 320));
    mkdirSync(dirname(thumb), { recursive: true });
    writeFileSync(thumb, 'thumbnail');
    // W5c.1 (ADR 0142): a map's tiles are derived too, and never sent.
    const tile = join(imageDir, tileDirOf(shas[0]!), '0', '0', '0.webp');
    mkdirSync(dirname(tile), { recursive: true });
    writeFileSync(tile, 'tile');
    writeFileSync(join(imageDir, 'upload.part'), 'half written');
    const id = await w.runner({ wikiImageDir: imageDir }).copy('request');
    expect(w.store.run(id)!.state).toBe('succeeded');
    expect(readdirSync(join(w.remote, 'database'))).toContain('wiki-nightly-20261113T041600Z.db.gz');
    const onDrive = (sha: string) => join(w.remote, 'wiki-images', relativePathOf(sha));
    for (const sha of shas)
      expect(readFileSync(onDrive(sha))).toEqual(readFileSync(join(imageDir, relativePathOf(sha))));
    const step = w.calls().find((c) => c.cmd === 'copy' && c.argv[2] === 'lkcrypt:wiki-images')!;
    expect(step.argv).toContain('--ignore-existing');
    // W5a.2 (ADR 0134): ordered --filter rules (the first that matches decides), never --include or --exclude beside
    // them: rclone takes every --include before any --exclude, whatever their order, so *.webp would take thumbs/ too.
    const rules = step.argv.flatMap((a, i) => (a === '--filter' ? [step.argv[i + 1]] : []));
    expect(rules).toEqual(['- thumbs/**', '- tiles/**', '+ *.webp', '- **']);
    expect(step.argv).not.toContain('--include');
    expect(step.argv).not.toContain('--exclude');
    // What reached Drive: the images, never the thumbnail nor the unfinished file.
    expect(readdirSync(join(w.remote, 'wiki-images'), { recursive: true }).map(String).sort()).toEqual(
      expect.not.arrayContaining([expect.stringMatching(/thumbs|tiles|upload\.part/)]),
    );
    expect(existsSync(join(w.remote, 'wiki-images', thumbPathOf(shas[0]!, 320)))).toBe(false);

    // The local file's time changes (as after a restore): it is not sent again. A new image is.
    const sentAt = statSync(onDrive(shas[0]!)).mtimeMs;
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(imageDir, relativePathOf(shas[0]!)), later, later);
    const wiki = WikiService.open(join(w.dir, 'data', 'wiki.db'));
    const added = (await new WikiImageFiles(wiki.db, imageDir).put(await png(250))).sha256;
    wiki.close();
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    expect(statSync(onDrive(shas[0]!)).mtimeMs).toBe(sentAt);
    expect(statSync(onDrive(added)).isFile()).toBe(true);
  });

  it('adds no step when there is no image directory', async () => {
    await w.runner({ wikiImageDir: join(w.dir, 'nowhere') }).copy('request');
    expect(w.calls().some((c) => c.argv.includes('lkcrypt:wiki-images'))).toBe(false);
  });
});

describe('restoring the wiki from the off-site copy', () => {
  it('pulls its images and newest database copy, and checks every referenced image', async () => {
    await wikiWith(3);
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    const dest = join(w.dir, 'restored');
    const r = await w.runner().restore({ dest });
    expect(r.report.join('\n')).toMatch(
      /wiki database copy wiki-nightly-20261113T041600Z\.db\.gz: integrity_check ok, unpacked to wiki\.db; 3 referenced images: 0 missing, 0 corrupt/,
    );
    expect(r.ok).toBe(true);
    for (const sha of shas)
      expect(statSync(join(dest, 'wiki-images', relativePathOf(sha))).isFile()).toBe(true);
    // The bridge's own newest copy is still the one restored as bridge.db (a wiki copy is never taken for it).
    expect(r.report.join('\n')).toMatch(/database copy nightly-20261113T041500Z\.db\.gz: integrity_check ok/);
  });

  it('fails when an image the wiki refers to is missing or damaged on Drive', async () => {
    await wikiWith(2);
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    rmSync(join(w.remote, 'wiki-images', relativePathOf(shas[0]!)));
    writeFileSync(join(w.remote, 'wiki-images', relativePathOf(shas[1]!)), 'damaged');
    const r = await w.runner().restore({ dest: join(w.dir, 'restored') });
    expect(r.ok).toBe(false);
    const text = r.report.join('\n');
    expect(text).toContain(`missing: wiki-images/${relativePathOf(shas[0]!)}`);
    expect(text).toContain(`corrupt: wiki-images/${relativePathOf(shas[1]!)}`);
  });

  it('refuses a "wiki" copy that is not the wiki’s database', async () => {
    await wikiWith(1);
    // The bridge's own copy under a wiki name.
    writeFileSync(
      join(w.backupDir, 'wiki-nightly-20261114T041600Z.db.gz'),
      readFileSync(join(w.backupDir, 'nightly-20261113T041500Z.db.gz')),
    );
    await w.runner({ wikiImageDir: imageDir }).copy('request');
    const r = await w.runner().restore({ dest: join(w.dir, 'restored') });
    expect(r.ok).toBe(false);
    expect(r.report.join('\n')).toMatch(
      /wiki-nightly-20261114T041600Z\.db\.gz: FAILED its check \(not the wiki’s database\)/,
    );
  });
});
