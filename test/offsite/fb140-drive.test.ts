/**
 * FB-140 part 2 (ADR 0162 amendment 1): an image deleted for good goes from the off-site copy on Drive too. With the fake
 * rclone (nothing reaches Google or Drive): the bridge leaves a `delete_images` request of fingerprints; the runner
 * checks each again, deletes that one file from the current folder (`rclone deletefile`, past Drive's bin), counts one
 * already gone as done, tries a failure again at the next run, never sends a deleted image again, and sends the list of
 * deleted images with every copy so a restore knows what went on purpose. Fixtures only: nothing live is touched.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OffsiteService } from '../../src/offsite/service.js';
import { pendingRequests, writeDeleteImages } from '../../src/offsite/requests.js';
import {
  binImages,
  DELETED_LIST,
  dueNow,
  ImageBin,
  listDeleted,
  readDeletedList,
} from '../../src/wiki/images/bin.js';
import { relativePathOf, WikiImageFiles } from '../../src/wiki/images/store.js';
import { WikiService } from '../../src/wiki/service.js';
import { ARKONA_CALENDAR } from '../wiki/helpers.js';
import { IMAGE_BEFORE_W5A } from '../wiki/w5a-world.js';
import { CLIENT_SECRET } from './mock-google.js';
import { makeWorld, PASSWORD, PUBLIC_URL, SALT, type World } from './world.js';

let w: World;
let imageDir: string;
let wikiPath: string;
let shas: string[];
let lines: string[];

const png = (r: number) =>
  sharp({ create: { width: 6, height: 4, channels: 3, background: { r, g: 40, b: 90 } } })
    .png()
    .toBuffer();

/** A wiki holding `n` images, and its database copy as backup.sh names it (taken now: it refers to every image). */
async function wikiWith(n: number): Promise<void> {
  rmSync(wikiPath, { force: true });
  const svc = WikiService.open(wikiPath);
  svc.createWiki('arkona', 'Arkona', ARKONA_CALENDAR);
  const files = new WikiImageFiles(svc.db, imageDir);
  shas = [];
  for (let i = 0; i < n; i++) shas.push((await files.put(await png(10 + i * 20))).sha256);
  svc.close();
  writeFileSync(join(w.backupDir, 'wiki-nightly-20261113T041600Z.db.gz'), gzipSync(readFileSync(wikiPath)), {
    mode: 0o600,
  });
}

/** What the bin's job does to a file it deletes for good: the file goes, and its fingerprint is listed. */
function deleteForGood(sha: string, name = 'An image'): void {
  rmSync(join(imageDir, relativePathOf(sha)));
  listDeleted(imageDir, [{ sha256: sha, name, deletedAt: new Date().toISOString() }]);
}

const onDrive = (sha: string) => join(w.remote, 'wiki-images', relativePathOf(sha));
const runner = (o: Record<string, unknown> = {}) =>
  w.runner({ wikiImageDir: imageDir, log: (l: string) => lines.push(l), ...o });
const deletes = () => w.calls().filter((c) => c.cmd === 'deletefile');

beforeEach(async () => {
  w = await makeWorld();
  imageDir = join(w.dir, 'data', 'wiki-images');
  wikiPath = join(w.dir, 'data', 'wiki.db');
  lines = [];
});
afterEach(async () => {
  delete w.env.FAKE_RCLONE_FAIL_ON;
  await w.close();
});

describe('FB-140 images deleted for good, off the Drive copy', () => {
  it('FB-140 the runner deletes only the named images from its own folder', async () => {
    await wikiWith(3);
    await runner().copy('request');
    for (const sha of shas) expect(existsSync(onDrive(sha))).toBe(true);
    deleteForGood(shas[0]!);
    w.clearCalls();
    // One deleted for good; one named but still in the wiki (not on the list); one not a fingerprint at all.
    await writeDeleteImages(w.requestDir, [shas[0]!, shas[1]!, '../../etc/passwd', 'A'.repeat(64)]);
    const r = await runner().tick();
    // A pass of its own (no copy was due; the monthly verify may be).
    expect(r.did).toContain('delete_images');
    expect(r.did).not.toContain('copy');
    // Exactly one file deleted: its path built by the runner, past Drive's bin, no pattern, folder or filter.
    expect(deletes().map((c) => c.argv.slice(0, 3))).toEqual([
      ['deletefile', `lkcrypt:wiki-images/${relativePathOf(shas[0]!)}`, '--drive-use-trash=false'],
    ]);
    const argv = deletes()[0]!.argv;
    for (const f of ['--filter', '--include', '--exclude', '--files-from']) expect(argv).not.toContain(f);
    expect(w.calls().some((c) => c.cmd === 'delete' || c.cmd === 'purge' || c.cmd === 'sync')).toBe(false);
    expect(existsSync(onDrive(shas[0]!))).toBe(false);
    expect(existsSync(onDrive(shas[1]!))).toBe(true);
    expect(existsSync(onDrive(shas[2]!))).toBe(true);
    // The list went first, so a restore made in between knows the image went on purpose.
    expect(readFileSync(join(w.remote, 'wiki-images', DELETED_LIST), 'utf8')).toBe(
      readFileSync(join(imageDir, DELETED_LIST), 'utf8'),
    );
    expect(lines.join('\n')).toMatch(/refused 2 entries that are not an image fingerprint/);
    const runnerNow = runner();
    expect(runnerNow.driveDeletions.get(shas[0]!)).toMatchObject({ state: 'removed', error: null });
    // Named but not deleted for good: forgotten, never deleted.
    expect(runnerNow.driveDeletions.get(shas[1]!)).toBeUndefined();
  });

  it('FB-140 a folder this database never copied into is refused', async () => {
    await wikiWith(2);
    // Another database's copy is in the folder (after a recovery from a fresh database, say).
    for (const sha of shas) {
      mkdirSync(dirname(onDrive(sha)), { recursive: true });
      writeFileSync(onDrive(sha), readFileSync(join(imageDir, relativePathOf(sha))));
    }
    deleteForGood(shas[0]!);
    await writeDeleteImages(w.requestDir, [shas[0]!]);
    // The timer's start: the daily copy is due, and refused for the folder before anything is copied or deleted.
    await runner().tick();
    expect(lines.join('\n')).toMatch(/Off-site copy 1 refused: The Drive folder .* already holds a copy/);
    // A pass of its own is refused the same way.
    expect(await runner().deleteImagesFromDrive()).toBeNull();
    expect(lines.join('\n')).toMatch(
      /nothing was removed from Drive: The Drive folder .* already holds a copy/,
    );
    expect(deletes()).toEqual([]);
    expect(existsSync(onDrive(shas[0]!))).toBe(true);
    // Still waiting, for the owner's decision on the folder.
    expect(runner().driveDeletions.get(shas[0]!)?.state).toBe('waiting');
  });

  it('FB-140 a deletion that fails is tried again, and one already gone counts as done', async () => {
    await wikiWith(3);
    await runner().copy('request');
    deleteForGood(shas[0]!);
    deleteForGood(shas[1]!);
    rmSync(onDrive(shas[1]!)); // already gone from Drive
    w.env.FAKE_RCLONE_FAIL_ON = relativePathOf(shas[0]!);
    await writeDeleteImages(w.requestDir, [shas[0]!, shas[1]!]);
    await runner().tick();
    const d = runner().driveDeletions;
    expect(d.get(shas[1]!)).toMatchObject({ state: 'removed' });
    expect(d.get(shas[0]!)).toMatchObject({ state: 'failed', attempts: 1 });
    expect(d.get(shas[0]!)!.error).toMatch(/^Drive did not delete it \(rclone exit 1\)/);
    expect(existsSync(onDrive(shas[0]!))).toBe(true);
    // Shown as an error in plain words on the Bin.
    const svc = new OffsiteService({
      db: w.db,
      secrets: w.secrets,
      publicUrl: PUBLIC_URL,
      requestDir: w.requestDir,
    });
    expect(svc.imagesOnDrive([shas[0]!]).images.get(shas[0]!)).toMatchObject({ state: 'failed' });

    // The next ordinary copy tries again, with no request.
    delete w.env.FAKE_RCLONE_FAIL_ON;
    w.clearCalls();
    const id = await runner().copy('request');
    expect(w.store.run(id)!.state).toBe('succeeded');
    expect(deletes().map((c) => c.argv[1])).toEqual([`lkcrypt:wiki-images/${relativePathOf(shas[0]!)}`]);
    expect(existsSync(onDrive(shas[0]!))).toBe(false);
    expect(runner().driveDeletions.get(shas[0]!)).toMatchObject({
      state: 'removed',
      attempts: 2,
      error: null,
    });
    expect(w.store.run(id)!.message).toMatch(/Removed 1 image\(s\) deleted for good from Drive\./);
    // Repeating changes nothing: nothing is outstanding.
    w.clearCalls();
    await runner().copy('request');
    expect(deletes()).toEqual([]);
  });

  it('FB-140 a deleted image is never copied to Drive again', async () => {
    await wikiWith(2);
    await runner().copy('request');
    deleteForGood(shas[0]!);
    await runner().copy('request');
    expect(existsSync(onDrive(shas[0]!))).toBe(false);
    // Its file is back (a restored older database's images, before the next start deletes it again): still listed, so
    // never sent, and not deleted from Drive while it is here.
    writeFileSync(join(imageDir, relativePathOf(shas[0]!)), await png(10));
    w.clearCalls();
    await runner().copy('request');
    expect(existsSync(onDrive(shas[0]!))).toBe(false);
    const step = w.calls().find((c) => c.cmd === 'copy' && c.argv[2] === 'lkcrypt:wiki-images')!;
    const rules = step.argv.flatMap((a, i) => (a === '--filter' ? [step.argv[i + 1]] : []));
    const p = relativePathOf(shas[0]!);
    expect(rules).toEqual([`- /${p}`, '- thumbs/**', '- tiles/**', '+ *.webp', '- **']);
    expect(deletes()).toEqual([]);
    // Another image is still sent as before.
    expect(existsSync(onDrive(shas[1]!))).toBe(true);
  });

  it('FB-140 the list of deleted images goes to Drive and is used by a restore', async () => {
    await wikiWith(3); // the wiki's database copy on Drive is older than the deletion: it still refers to all three
    await runner().copy('request');
    expect(existsSync(join(w.remote, 'wiki-images', DELETED_LIST))).toBe(false);
    deleteForGood(shas[0]!, 'Mehrana in green');
    await runner().copy('request');
    const listOnDrive = join(w.remote, 'wiki-images', DELETED_LIST);
    expect(readFileSync(listOnDrive, 'utf8')).toBe(readFileSync(join(imageDir, DELETED_LIST), 'utf8'));
    // Replaced when it changes.
    deleteForGood(shas[1]!, 'Tarek at the gate');
    await runner().copy('request');
    expect([...readDeletedList(join(w.remote, 'wiki-images')).keys()].sort()).toEqual(
      [shas[0]!, shas[1]!].sort(),
    );
    expect(existsSync(onDrive(shas[0]!))).toBe(false);
    expect(existsSync(onDrive(shas[1]!))).toBe(false);

    const dest = join(w.dir, 'restored');
    const r = await w.runner({ log: (l: string) => lines.push(l) }).restore({ dest, wikiOnly: true });
    const text = r.report.join('\n');
    expect(r.ok).toBe(true);
    expect(text).toContain('the list of images deleted for good came with them: 2');
    expect(text).toMatch(
      /3 referenced images: 0 missing, 0 corrupt; 2 deleted for good on purpose passed over/,
    );
    expect(existsSync(join(dest, 'wiki-images', DELETED_LIST))).toBe(true);
    // Without the list, the same restore stops for the two missing images (a real loss is still a loss).
    rmSync(listOnDrive);
    const again = await w.runner().restore({ dest: join(w.dir, 'restored-2'), wikiOnly: true });
    expect(again.ok).toBe(false);
    expect(again.report.join('\n')).toContain(`missing: wiki-images/${relativePathOf(shas[0]!)}`);
  });

  it('FB-140 an image in the bin stays on Drive', async () => {
    await wikiWith(0);
    const svc = WikiService.open(wikiPath);
    svc.store.defineType(svc.wiki('arkona').id, 'image', IMAGE_BEFORE_W5A, true);
    const sha = (await new WikiImageFiles(svc.db, imageDir).put(await png(200))).sha256;
    const made = svc.edit('arkona', { author: 'owner' }, [
      { op: 'create_entity', ref: '$i', type: 'image', name: 'Mehrana in green', distinct: true },
    ]);
    const uid = made.refs.$i!;
    svc.db
      .prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)')
      .run(svc.store.entity(uid).id, svc.wiki('arkona').id, sha);
    await runner().copy('request');
    expect(existsSync(onDrive(sha))).toBe(true);

    // The bridge's side: the bin's job tells the off-site copy what it deleted, as the runtime wires it.
    const offsite = new OffsiteService({
      db: w.db,
      secrets: w.secrets,
      publicUrl: PUBLIC_URL,
      requestDir: w.requestDir,
    });
    const job = new ImageBin({
      dir: imageDir,
      wiki: () => svc,
      onDeleted: (s) => offsite.requestImageDeletions(s),
    });
    const binned = binImages(svc, 'arkona', [uid], { author: 'owner', agent: false });
    await job.run();
    // While it waits in the bin: no request, and every copy leaves it on Drive.
    expect(await pendingRequests(w.requestDir)).toEqual([]);
    await runner().tick();
    await runner().copy('request');
    expect(existsSync(onDrive(sha))).toBe(true);
    expect(deletes()).toEqual([]);
    expect(offsite.imagesOnDrive([sha]).images.get(sha)).toEqual({ state: 'waiting', at: null, error: null });

    // Due: deleted for good, then from Drive at the runner's next start.
    dueNow(svc, 'arkona', [binned.images[0]!.bin]);
    expect((await job.run()).deleted).toBe(1);
    const reqs = await pendingRequests(w.requestDir);
    expect(reqs).toMatchObject([{ kind: 'delete_images', images: [sha] }]);
    // Waiting until the runner has been.
    expect(offsite.imagesOnDrive([sha]).images.get(sha)?.state).toBe('waiting');
    const reqFiles = readdirSync(w.requestDir).map((n) => readFileSync(join(w.requestDir, n), 'utf8'));
    const did = await runner().tick();
    expect(did.did).toContain('delete_images');
    expect(existsSync(onDrive(sha))).toBe(false);
    const status = offsite.imagesOnDrive([sha]).images.get(sha)!;
    expect(status.state).toBe('removed');
    expect(status.at).toEqual(expect.any(Number));
    // The verify does not report it as missing.
    const v = await runner().verify('request');
    expect(w.store.run(v)!.state).toBe('succeeded');
    expect(w.store.findings(v)).toEqual([]);
    svc.close();

    // No request file, log line, run record or row holds a secret or the image's name.
    const records = [
      ...reqFiles,
      ...lines,
      JSON.stringify(w.store.runs({ limit: 50 })),
      JSON.stringify(w.db.prepare('SELECT * FROM offsite_image_deletions').all()),
    ].join('\n');
    expect(reqFiles.join('')).toContain(sha);
    const refresh = w.secrets.read('offsite', 'drive_refresh_token');
    for (const secret of [
      'Mehrana in green',
      PASSWORD,
      SALT,
      CLIENT_SECRET,
      refresh.ok ? refresh.value : 'unreadable refresh token',
    ])
      expect(records).not.toContain(secret);
  });

  it('FB-140 the Bin shows waiting while off-site copies are not set up, and names an older folder kept', async () => {
    const svc = new OffsiteService({
      db: w.db,
      secrets: w.secrets,
      publicUrl: PUBLIC_URL,
      requestDir: w.requestDir,
    });
    const sha = 'ab'.repeat(32);
    await runner().copy('request');
    expect(svc.imagesOnDrive([sha])).toMatchObject({ setUp: true, olderFolders: [] });
    // The owner's keys changed after a copy: a new folder, the old one kept.
    w.store.newGenerationIfCopied('LK-Bridge backups/lk.example.test', 'the keys changed');
    expect(svc.imagesOnDrive([sha]).olderFolders).toEqual(['LK-Bridge backups/lk.example.test/copy-1']);
    // A failure recorded, then the copy switched off (its keys removed): shown as waiting.
    runner().driveDeletions.want([{ sha256: sha }]);
    runner().driveDeletions.failed(sha, 'Drive did not delete it (rclone exit 1).');
    expect(svc.imagesOnDrive([sha]).images.get(sha)?.state).toBe('failed');
    w.secrets.remove('offsite', 'drive_crypt_password');
    expect(svc.imagesOnDrive([sha])).toMatchObject({ setUp: false });
    expect(svc.imagesOnDrive([sha]).images.get(sha)).toEqual({ state: 'waiting', at: null, error: null });
  });
});
