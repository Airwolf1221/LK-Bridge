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
import { imagesWorld, type ImagesWorld } from '../../images/world.js';

let w: ImagesWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

// W7a.2 (ADR 0145): E5's two races, and B18's through upload_image, went with that tool (withdrawn); the claim stays.

describe('R4 B18: the first call held between its duplicate check and its record', () => {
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
