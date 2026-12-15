/**
 * W2b (ADR 0108): the wiki's image files. Each image is held once, on the server, as WebP at quality 90 (anything
 * already WebP exactly as received, byte for byte), in `WIKI_IMAGE_DIR`, named by the SHA-256 of the stored bytes and
 * fanned out by its first two pairs of hex digits:
 *
 *     <WIKI_IMAGE_DIR>/<aa>/<bb>/<sha256>.webp       served at /wiki-images/<aa>/<bb>/<sha256>.webp
 *
 * The fingerprint of the bytes each file was made from is recorded too (`image_sources`), so the same source is never
 * downloaded or converted twice, and an image the wiki holds is never compressed again.
 *
 * Files are written to a temporary name and renamed into place, so a file under its fingerprint is always whole.
 * Files are 0640 and directories 0750, so the service's group can read them (for Caddy serving, ADR 0108), and nobody
 * else can.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Db } from '../../db/open.js';
import { convertImage, ImageError, sha256Hex, type ConvertLimits } from '../../images/convert.js';

/** The fingerprint of a stored file: 64 lower-case hex digits. */
export const FILE_SHA = /^[0-9a-f]{64}$/;

/** The path below the image directory (and below `/wiki-images/`) of a stored file. */
export function relativePathOf(sha: string): string {
  if (!FILE_SHA.test(sha)) throw new Error(`Not an image fingerprint: ${sha}`);
  return `${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.webp`;
}

/** The address a signed-in reader's browser asks for. */
export const imageUrlOf = (sha: string): string => `/wiki-images/${relativePathOf(sha)}`;

export interface StoredImage {
  readonly sha256: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly frames: number;
  readonly mode: 'converted' | 'webp_passthrough';
  /**
   * `source`: these source bytes were stored before (nothing converted); `file`: other source bytes already made
   * this file (converted, not written again); null: a new file was written.
   */
  readonly reused: 'source' | 'file' | null;
  /** Time spent converting, in milliseconds (0 when reused). */
  readonly ms: number;
}

/** The limits of an import's conversion: the bytes came from LegendKeeper's own library, so no byte limit. */
export const importLimits = (base: {
  maxPixels: number;
  maxFrames: number;
  timeoutMs: number;
}): ConvertLimits => ({
  maxBytes: Number.MAX_SAFE_INTEGER,
  maxPixels: base.maxPixels,
  maxFrames: base.maxFrames,
  timeoutMs: base.timeoutMs,
});

export const DEFAULT_IMPORT_LIMITS: ConvertLimits = importLimits({
  maxPixels: 100_000_000,
  maxFrames: 300,
  timeoutMs: 60_000,
});

interface FileRow {
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  frames: number;
  mode: 'converted' | 'webp_passthrough';
}

export class WikiImageFiles {
  constructor(
    readonly db: Db,
    readonly dir: string,
    private readonly limits: ConvertLimits = DEFAULT_IMPORT_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  pathOf(sha: string): string {
    return join(this.dir, relativePathOf(sha));
  }

  /** Whether the file is on disk (not whether its bytes are right: see {@link verify}). */
  present(sha: string): boolean {
    return existsSync(this.pathOf(sha));
  }

  /** Whether the file is on disk and its bytes hash to its name. */
  verify(sha: string): 'ok' | 'missing' | 'corrupt' {
    const p = this.pathOf(sha);
    if (!existsSync(p)) return 'missing';
    return sha256Hex(readFileSync(p)) === sha ? 'ok' : 'corrupt';
  }

  file(sha: string): FileRow | undefined {
    return this.db
      .prepare<[string], FileRow>(
        'SELECT sha256, bytes, width, height, frames, mode FROM image_files WHERE sha256 = ?',
      )
      .get(sha);
  }

  /** The file made from these source bytes, if they were stored before. */
  fromSource(sourceSha: string): FileRow | undefined {
    return this.db
      .prepare<[string], FileRow>(
        `SELECT f.sha256, f.bytes, f.width, f.height, f.frames, f.mode FROM image_sources s
           JOIN image_files f ON f.sha256 = s.file_sha256 WHERE s.source_sha256 = ?`,
      )
      .get(sourceSha);
  }

  /**
   * Stores one image: converts it once (or takes a WebP as it is), writes the file under its fingerprint, and records
   * the file and its source. Source bytes already stored are not converted again; a file already on disk is not
   * written again. Throws {@link ImageError} for bytes that are not an image the wiki takes.
   */
  async put(source: Uint8Array): Promise<StoredImage> {
    const sourceSha = sha256Hex(source);
    const known = this.fromSource(sourceSha);
    if (known && this.present(known.sha256)) return { ...known, reused: 'source', ms: 0 };
    const c = await convertImage(source, this.limits);
    const out = c.output;
    const existing = this.file(out.sha256);
    const onDisk = this.present(out.sha256);
    if (!onDisk) this.write(out.sha256, out.data);
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO image_files (sha256, bytes, width, height, frames, mode, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (sha256) DO NOTHING`,
      )
      .run(out.sha256, out.bytes, out.width, out.height, out.frames, c.mode, now);
    this.db
      .prepare(
        `INSERT INTO image_sources (source_sha256, file_sha256, source_format, source_bytes, created_at)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT (source_sha256) DO UPDATE SET file_sha256 = excluded.file_sha256`,
      )
      .run(sourceSha, out.sha256, c.source.format, c.source.bytes, now);
    return {
      sha256: out.sha256,
      bytes: out.bytes,
      width: out.width,
      height: out.height,
      frames: out.frames,
      mode: c.mode,
      reused: existing && onDisk ? 'file' : null,
      ms: c.ms,
    };
  }

  private write(sha: string, data: Uint8Array): void {
    const p = this.pathOf(sha);
    const d = dirname(p);
    ensureDir(this.dir);
    ensureDir(dirname(d));
    ensureDir(d);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, data, { mode: 0o640 });
    chmodSync(tmp, 0o640);
    renameSync(tmp, p);
  }
}

export function ensureDir(d: string): void {
  if (existsSync(d)) {
    if (!statSync(d).isDirectory()) throw new Error(`${d} is not a directory.`);
    return;
  }
  // Each level made here gets 0750 (the service's umask, 0077, would leave a recursively made parent at 0700, which a
  // web server in the bridge's group could not traverse: WIKI_IMAGE_SERVING=caddy).
  const parent = dirname(d);
  if (parent !== d) ensureDir(parent);
  mkdirSync(d, { mode: 0o750 });
  chmodSync(d, 0o750);
}

export { ImageError };

/** Runs `fn` over `items` with at most `limit` at once, in order of the items. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (t: T, i: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}
