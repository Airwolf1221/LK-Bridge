/**
 * W2b (ADR 0108): after a restore, whether every image the wiki refers to is on disk and whole. "Referenced" is every
 * file the wiki records (image_files) and every file an image block names; each must exist at its fingerprint path and
 * hash to its name. Used by the off-site restore (src/offsite/runner.ts) and `deploy/restore.sh --wiki` (through the
 * import CLI's `images-check`). Reads only.
 *
 * FB-140 (ADR 0162): an image deleted for good on purpose is listed in `deleted-images.json` in the image directory; a
 * restore of a database older than the deletion still records it. A listed image that is missing is passed over (and
 * counted), never a reason to stop; a missing image that is not listed still stops the restore, as before.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../../db/open.js';
import { relativePathOf } from './store.js';
import { readDeletedList } from './bin.js';

export interface ImageDirCheck {
  readonly referenced: number;
  readonly missing: readonly string[];
  readonly corrupt: readonly string[];
  /** Images missing because they were deleted for good on purpose (listed in deleted-images.json): passed over. */
  readonly passedOver: number;
}

export function referencedImages(db: Db): string[] {
  const shas = new Set<string>();
  for (const r of db.prepare('SELECT sha256 FROM image_files').all() as { sha256: string }[])
    shas.add(r.sha256);
  for (const r of db
    .prepare(
      "SELECT DISTINCT json_extract(content, '$.file') AS file FROM blocks WHERE deleted = 0 AND json_extract(content, '$.type') = 'image' AND json_extract(content, '$.state') = 'local'",
    )
    .all() as { file: string | null }[])
    if (r.file) shas.add(r.file);
  return [...shas].sort();
}

/**
 * BACKUP-1 (issue #321): which referenced images are present (by `has`), which are missing, and how many missing ones
 * were deleted for good on purpose (listed: passed over). Shared by the restore's check of a pulled directory and the
 * monthly verify's check of the listing on Drive.
 */
export function classifyImages(
  refs: readonly string[],
  has: (sha: string) => boolean,
  deleted: ReadonlyMap<string, unknown>,
): { present: string[]; missing: string[]; passedOver: number } {
  const present: string[] = [];
  const missing: string[] = [];
  let passedOver = 0;
  for (const sha of refs) {
    if (has(sha)) present.push(sha);
    else if (deleted.has(sha)) passedOver++;
    else missing.push(sha);
  }
  return { present, missing, passedOver };
}

export function checkImageDir(db: Db, dir: string): ImageDirCheck {
  const refs = referencedImages(db);
  const isFile = (sha: string) => {
    try {
      return statSync(join(dir, relativePathOf(sha))).isFile();
    } catch {
      return false;
    }
  };
  const c = classifyImages(refs, isFile, readDeletedList(dir));
  const corrupt: string[] = [];
  for (const sha of c.present) {
    const path = join(dir, relativePathOf(sha));
    if (createHash('sha256').update(readFileSync(path)).digest('hex') !== sha)
      corrupt.push(relativePathOf(sha));
  }
  return {
    referenced: refs.length,
    missing: c.missing.map(relativePathOf),
    corrupt,
    passedOver: c.passedOver,
  };
}
