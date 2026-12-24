/**
 * L-1 (issue #347): a server without the old snapshot store (a new installation: nothing has made one since W7a) still
 * makes its off-site copy, leaving out only the store's steps, and its verify does not look for a store that never was.
 * A store that was copied before and is gone, empty or incomplete locally still refuses, so an empty folder is never
 * mirrored over Drive's copy. "There was one" is decided by Drive (`store/STORE.json`) for the copy, and by the local
 * store or this runner's records of a copy that sent the store for the verify. With the fake rclone: nothing reaches
 * Google.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { relativePathOf } from '../../src/wiki/images/store.js';
import { makeWorld, sha256, type World } from './world.js';

let w: World;
let imageDir: string;
let imageSha: string;

beforeEach(async () => {
  w = await makeWorld();
  imageDir = join(w.dir, 'data', 'wiki-images');
  imageSha = sha256('an image');
  const p = join(imageDir, relativePathOf(imageSha));
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, 'an image', { mode: 0o600 });
});
afterEach(async () => {
  await w.close();
});

/** The snapshot folder as a new installation has it: nothing at all. */
const noLocalStore = () => rmSync(w.snapshotDir, { recursive: true, force: true });
const dataSteps = () =>
  w
    .calls()
    .filter((c) => ['copy', 'sync', 'copyto'].includes(c.cmd))
    .map((c) => `${c.cmd} ${c.argv[2]}`);

describe('L-1: off-site copies without the snapshot store', () => {
  it('L-1 a new installation copies without a snapshot store', async () => {
    noLocalStore();
    const id = await w.runner({ wikiImageDir: imageDir }).copy('request');
    const run = w.store.run(id)!;
    expect(run.state).toBe('succeeded');
    expect(run.message).toMatch(/^Copied .* There is no snapshot store to copy \(none was ever made here\)/);
    expect(run.message!.match(/no snapshot store/g)).toHaveLength(1);
    // The store's steps are left out; everything else goes.
    const steps = dataSteps();
    expect(steps.some((s) => s.includes('lkcrypt:store'))).toBe(false);
    expect(steps).toEqual(expect.arrayContaining(['sync lkcrypt:database', 'copy lkcrypt:wiki-images']));
    expect(existsSync(join(w.remote, 'store'))).toBe(false);
    expect(readdirSync(join(w.remote, 'database')).sort()).toEqual([
      'nightly-20261112T041500Z.db.gz',
      'nightly-20261113T041500Z.db.gz',
    ]);
    expect(existsSync(join(w.remote, 'wiki-images', relativePathOf(imageSha)))).toBe(true);
    expect(w.store.folder(1)!.lastGoodCopyAt).not.toBeNull();
    // A second run is the same (there is still no store on Drive to protect).
    const id2 = await w.runner({ wikiImageDir: imageDir }).copy('request');
    expect(w.store.run(id2)!.state).toBe('succeeded');
  });

  it('L-1 a store that existed and is now missing still refuses', async () => {
    // A copy with the store sends store/STORE.json to Drive; then the local store goes.
    expect(w.store.run(await w.runner().copy('request'))!.state).toBe('succeeded');
    expect(existsSync(join(w.remote, 'store/STORE.json'))).toBe(true);
    const manifestsBefore = readdirSync(join(w.remote, 'store/manifests/proj_test'));
    noLocalStore();
    w.clearCalls();
    const id = await w.runner({ wikiImageDir: imageDir }).copy('request');
    const run = w.store.run(id)!;
    expect(run.state).toBe('refused');
    expect(run.message).toMatch(/the Drive folder holds one \(store\/STORE\.json\)/);
    expect(run.message).toMatch(/runbook, "Disaster recovery from Google Drive"/);
    expect(run.message).not.toMatch(/Snapshots page/);
    // Nothing was mirrored over the store on Drive.
    expect(dataSteps()).toEqual([]);
    expect(readdirSync(join(w.remote, 'store/manifests/proj_test'))).toEqual(manifestsBefore);
  });

  it('L-1 a store left empty or incomplete still refuses, without naming the Snapshots page', async () => {
    rmSync(join(w.snapshotDir, 'manifests'), { recursive: true, force: true });
    const empty = w.store.run(await w.runner().copy('request'))!;
    expect(empty.state).toBe('refused');
    expect(empty.message).toMatch(/holds no manifests.*restore the store from Drive first/);
    expect(empty.message).not.toMatch(/Snapshots page/);
    // Objects without STORE.json: an incomplete store, not a missing one.
    rmSync(join(w.snapshotDir, 'STORE.json'));
    const incomplete = w.store.run(await w.runner().copy('request'))!;
    expect(incomplete.state).toBe('refused');
    expect(incomplete.message).toMatch(/no STORE\.json beside its contents/);
    expect(incomplete.message).not.toMatch(/Snapshots page/);
    expect(dataSteps()).toEqual([]);
  });

  it('L-1 verify without a store finds nothing missing about it', async () => {
    noLocalStore();
    // No wiki images sent: an installation with images but no wiki copy has a wiki finding of its own (BACKUP-1).
    await w.runner().copy('request');
    const id = await w.runner().verify('request');
    expect(w.store.findings(id)).toEqual([]);
    expect(w.store.run(id)!.state).toBe('succeeded');
    expect(w.store.run(id)!.detail).toMatchObject({
      storeOnDrive: 'none made',
      database: 'nightly-20261113T041500Z.db.gz: ok',
    });
    expect(w.store.run(id)!.message).toMatch(
      /^All good: no snapshot store \(none was ever made\); database /,
    );
  });

  it('L-1 verify still reports a store missing from Drive when a copy sent one here before', async () => {
    await w.runner().copy('request');
    noLocalStore();
    rmSync(join(w.remote, 'store'), { recursive: true, force: true });
    const id = await w.runner().verify('request');
    expect(w.store.findings(id).map((x) => x.kind)).toEqual(['store_missing']);
    expect(w.store.run(id)!.detail).toMatchObject({ storeOnDrive: 'no' });
  });
});
