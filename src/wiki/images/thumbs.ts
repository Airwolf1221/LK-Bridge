/**
 * W5a.2 (ADR 0134): thumbnails, derived WebP copies of the wiki's images at fixed sizes, for the gallery. The stored
 * image is never altered: a thumbnail is a separate file made from it, once, at an art import or on the first request,
 * and kept beside the images under `thumbs/`:
 *
 *     <WIKI_IMAGE_DIR>/thumbs/<size>/<aa>/<bb>/<sha256>.webp   served at /wiki-images/thumbs/<size>/<aa>/<bb>/<sha256>.webp
 *
 * named by the fingerprint of the image it was made from (not its own bytes), so its address is known before it is
 * made. A thumbnail fits inside a square of its size (the longest edge is the size), is never enlarged, and is the
 * first frame of an animated image. Thumbnails are derived: the off-site sync leaves `thumbs/` out (any one can be made
 * again from its image), and deleting them all loses nothing.
 *
 * sharp works on libuv's thread pool, never the event loop; at most `WIKI_IMAGE_CONCURRENCY` thumbnails are made at
 * once (the setting the import's conversions keep to), the rest waiting their turn, and the same thumbnail asked for
 * twice at once is made once.
 */
import { chmodSync, existsSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { ensureDir, FILE_SHA, relativePathOf } from './store.js';

/** The sizes made: the gallery's grid, and the lightbox and image page on a screen smaller than the image. */
export const THUMB_SIZES = [320, 1280] as const;
export type ThumbSize = (typeof THUMB_SIZES)[number];
export const isThumbSize = (n: number): n is ThumbSize => (THUMB_SIZES as readonly number[]).includes(n);

/** A thumbnail's quality: lower than a stored image's 90, as it is a view of it, never the image itself. */
export const THUMB_QUALITY = 82;

/** The path below the image directory (and below `/wiki-images/`) of a thumbnail. */
export function thumbPathOf(sha: string, size: ThumbSize): string {
  return `thumbs/${size}/${relativePathOf(sha)}`;
}

/** The address a signed-in reader's browser asks for. */
export const thumbUrlOf = (sha: string, size: ThumbSize): string => `/wiki-images/${thumbPathOf(sha, size)}`;

export class ThumbnailBusyError extends Error {
  constructor(waiting: number) {
    super(`${waiting} thumbnails are waiting to be made; try again in a moment.`);
    this.name = 'ThumbnailBusyError';
  }
}

export interface ThumbnailOptions {
  readonly dir: string;
  /** Thumbnails made at once (WIKI_IMAGE_CONCURRENCY), read each time one starts. */
  readonly concurrency: () => number;
  /** The most waiting before a request is refused (503) rather than held. */
  readonly maxWaiting?: number;
}

export class Thumbnails {
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly making = new Map<string, Promise<boolean>>();

  constructor(private readonly o: ThumbnailOptions) {}

  pathOf(sha: string, size: ThumbSize): string {
    return join(this.o.dir, thumbPathOf(sha, size));
  }

  /** How many are being made and wait now. */
  get load(): { readonly running: number; readonly waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  /**
   * Makes the thumbnail if it is not on disk yet. True when it is there afterwards; false when the image is not on
   * disk. Throws {@link ThumbnailBusyError} when too many wait, and sharp's error for an image it cannot read.
   */
  async ensure(sha: string, size: ThumbSize): Promise<boolean> {
    if (!FILE_SHA.test(sha)) return false;
    const out = this.pathOf(sha, size);
    if (existsSync(out)) return true;
    const src = join(this.o.dir, relativePathOf(sha));
    if (!existsSync(src)) return false;
    const key = `${size}/${sha}`;
    const already = this.making.get(key);
    if (already) return already;
    const p = this.run(() => this.make(src, out, size)).finally(() => this.making.delete(key));
    this.making.set(key, p);
    return p;
  }

  private async make(src: string, out: string, size: ThumbSize): Promise<boolean> {
    if (existsSync(out)) return true;
    const data = await sharp(src, { animated: false, sequentialRead: true, failOn: 'error' })
      .resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: THUMB_QUALITY, effort: 4 })
      .toBuffer();
    const d = dirname(out);
    ensureDir(d);
    const tmp = `${out}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    writeFileSync(tmp, data, { mode: 0o640 });
    chmodSync(tmp, 0o640);
    renameSync(tmp, out);
    return true;
  }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    const limit = Math.max(1, Math.min(4, Math.floor(this.o.concurrency()) || 1));
    if (this.running >= limit) {
      if (this.waiting.length >= (this.o.maxWaiting ?? 1000))
        throw new ThumbnailBusyError(this.waiting.length);
      // The slot is handed over by the one finishing (running stays counted), so none starts out of turn.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else this.running++;
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
