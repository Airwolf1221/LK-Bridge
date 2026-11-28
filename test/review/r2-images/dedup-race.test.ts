/**
 * CR2 images, attack E5 (duplicates under concurrency): "The same original sent again returns the existing asset: never
 * upload a copy" (upload_image's description; `findDuplicate`, src/images/service.ts). The duplicate check reads the
 * records, and the new record is only inserted after awaited I/O (`stageOnServer`: the disk check and the file write;
 * `startUpload`: the snapshot store's copy of the bytes, then `engine.submit`). Two calls with the same image at once
 * (an assistant's parallel tool calls, or a retry while the first is still running) both find nothing.
 *
 * Safe: one asset (or one staged image) for one original; the second call answers `deduplicated: true`.
 *
 * R4 B18: the two cases above depend on how the calls interleave, and the gate's full run (the machine loaded) saw two
 * assets once. The duplicate check and the original's claim are now one step (`ImageService.claimOriginal`): the cases
 * below hold the first call between its check and its record, so the second call meets that window every time.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { PROJECT } from '../../tools/helpers.js';
import { fixture, imagesWorld, type ImagesWorld } from '../../images/world.js';

/** Waits until `check` holds (polling), or throws. */
async function until(check: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
}

let w: ImagesWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const createdAssets = (world: ImagesWorld) =>
  world.lkUploads.filter((u) => (u as { op: string }).op === 'createImageAsset').length;

describe('E5: the same original, twice at once', () => {
  it('direct upload with a destination: ONE asset', async () => {
    w = await imagesWorld();
    const [c1, c2] = await Promise.all([w.stack.connect(), w.stack.connect()]);
    const args = {
      project: 'test',
      data_base64: fixture('orientation-6.jpg').toString('base64'),
      name: 'Twice at once',
      destination: { folder: 'Characters / Humans' },
    };
    const [a, b] = await Promise.all([
      w.stack.call(c1, 'upload_image', args),
      w.stack.call(c2, 'upload_image', args),
    ]);
    for (const r of [a, b])
      if (typeof r.body.jobId === 'string') await w.stack.runtime.engine.wait(PROJECT, r.body.jobId, 20_000);
    const detail = JSON.stringify({
      a: String(a.body.deduplicated ?? a.body.status),
      b: String(b.body.deduplicated ?? b.body.status),
      assets: createdAssets(w),
    });
    expect(createdAssets(w), detail).toBe(1);
  });

  it('staging: ONE staged image', async () => {
    w = await imagesWorld();
    const [c1, c2] = await Promise.all([w.stack.connect(), w.stack.connect()]);
    const args = {
      project: 'test',
      data_base64: fixture('animated.gif').toString('base64'),
      name: 'Staged twice at once',
      stage: true,
    };
    const [a, b] = await Promise.all([
      w.stack.call(c1, 'upload_image', args),
      w.stack.call(c2, 'upload_image', args),
    ]);
    const ids = new Set([a.body.staged_id, b.body.staged_id]);
    const rows = w.stack.runtime.images.listStaged(PROJECT).filter((r) => r.name === 'Staged twice at once');
    expect({ ids: ids.size, rows: rows.length }, `${a.text}\n${b.text}`).toEqual({ ids: 1, rows: 1 });
  });
});

describe('R4 B18: the first call held between its duplicate check and its record', () => {
  it('direct upload: the second call waits, then answers with the first upload (ONE asset)', async () => {
    w = await imagesWorld();
    const images = w.stack.runtime.images;
    const svc = images as unknown as { o: { uploadedBytes?: (b: Buffer) => Promise<unknown> } };
    const real = svc.o.uploadedBytes;
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let held = 0;
    // The first upload's copy of its bytes (after its duplicate check, before its record) waits for the gate.
    svc.o.uploadedBytes = async (b) => {
      if (held++ === 0) await gate;
      return real?.(b);
    };
    // Each duplicate check made, so the test knows when the second call has made its own.
    const check = images.findDuplicate.bind(images);
    let checks = 0;
    images.findDuplicate = (p, sha) => (checks++, check(p, sha));
    const [c1, c2] = await Promise.all([w.stack.connect(), w.stack.connect()]);
    const args = {
      project: 'test',
      data_base64: fixture('orientation-6.jpg').toString('base64'),
      name: 'Held between check and record',
      destination: { folder: 'Characters / Humans' },
    };
    const first = w.stack.call(c1, 'upload_image', args);
    await until(() => held === 1);
    const second = w.stack.call(c2, 'upload_image', args);
    // The second call is converted and checked while the first is held: it waits for the first. Before R4 B18 its check
    // found nothing (the first had no record yet) and it went on to upload a second asset, at once.
    await until(() => checks >= 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(held, 'the second call went on to upload').toBe(1);
    open();
    const [a, b] = await Promise.all([first, second]);
    for (const r of [a, b])
      if (typeof r.body.jobId === 'string') await w.stack.runtime.engine.wait(PROJECT, r.body.jobId, 20_000);
    expect(createdAssets(w), `${a.text}\n${b.text}`).toBe(1);
    expect(b.body.deduplicated, b.text).toBe(true);
  });

  it('the claim: one call takes the original in at a time; the next finds its record, or claims it when there is none', async () => {
    w = await imagesWorld();
    const svc = w.stack.runtime.images;
    const sha = 'f'.repeat(64);
    const first = await svc.claimOriginal(PROJECT, sha);
    expect('release' in first).toBe(true);
    let settled = false;
    const second = svc.claimOriginal(PROJECT, sha).then((c) => ((settled = true), c));
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toBe(false); // waits for the first
    if ('release' in first) first.release();
    const got = await second;
    // No record was written: the second claims it in turn.
    expect('release' in got).toBe(true);
    if ('release' in got) {
      got.release();
      got.release(); // idempotent
    }
    // A claim for another original, or another project, is not held up.
    const other = await svc.claimOriginal(PROJECT, 'e'.repeat(64));
    expect('release' in other).toBe(true);
    if ('release' in other) other.release();
  });
});
