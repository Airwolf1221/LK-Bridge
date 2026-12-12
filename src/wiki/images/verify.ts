/**
 * W2b (ADR 0108): after a restore, whether every image the wiki refers to is on disk and whole. "Referenced" is every
 * file the wiki records (image_files) and every file an image block names; each must exist at its fingerprint path and
 * hash to its name. Used by the off-site restore (src/offsite/runner.ts) and `deploy/restore.sh --wiki` (through the
 * import CLI's `images-check`). Reads only.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../../db/open.js';
import { relativePathOf } from './store.js';

export interface ImageDirCheck {
  readonly referenced: number;
  readonly missing: readonly string[];
  readonly corrupt: readonly string[];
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

export function checkImageDir(db: Db, dir: string): ImageDirCheck {
  const missing: string[] = [];
  const corrupt: string[] = [];
  const refs = referencedImages(db);
  for (const sha of refs) {
    const path = join(dir, relativePathOf(sha));
    try {
      if (!statSync(path).isFile()) throw new Error('not a file');
    } catch {
      missing.push(relativePathOf(sha));
      continue;
    }
    if (createHash('sha256').update(readFileSync(path)).digest('hex') !== sha)
      corrupt.push(relativePathOf(sha));
  }
  return { referenced: refs.length, missing, corrupt };
}
