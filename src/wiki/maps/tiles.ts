/**
 * W5c.1 (ADR 0142): a map's base image cut into tiles once (design topic 7: "base images are tiled once, at upload,
 * into WebP tiles at several zoom levels and served straight from disk"), by the image file's fingerprint:
 *
 *     <WIKI_IMAGE_DIR>/tiles/<aa>/<bb>/<sha256>/<z>/<y>/<x>.webp   served at /wiki-images/tiles/<aa>/<bb>/<sha256>/<z>/<y>/<x>.webp
 *
 * Tiles are 256 pixels square, WebP; zoom `max` is the image at its own size (`max = ceil(log2(longest edge / 256))`),
 * each lower zoom half the one above, down to 0, where the whole image fits one tile (sharp's "google" layout, the image
 * at the top-left, only the tiles that cover it). They are derived: the off-site sync leaves `tiles/` out, and any can
 * be cut again from its image.
 *
 * - The cutting is sharp's (libvips), on libuv's thread pool, never the event loop, one image at a time (a large image
 *   holds its decoding buffers while it is cut; the requests go on being answered meanwhile). Each image's progress and
 *   result is kept in `map_tiles` (waiting, running, done, failed; how many tiles, how many bytes and how long).
 * - A map made or given a new image has its tiles queued; an image no live map uses any more has its tiles taken away
 *   (`collect`). A revert that brings an old image back queues it again.
 * - The tiles are written to a directory beside the final one, then renamed into place: a reader never sees half.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import type { Db } from '../../db/open.js';
import { FILE_SHA, relativePathOf } from '../images/store.js';

export const TILE_SIZE = 256;
export const TILE_QUALITY = 82;

/** The zoom at which the image is at its own size. */
export const maxZoomOf = (width: number, height: number): number =>
  Math.max(0, Math.ceil(Math.log2(Math.max(width, height) / TILE_SIZE)));

/** The directory below the image directory (and below `/wiki-images/`) of an image's tiles. */
export const tileDirOf = (sha: string): string => `tiles/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`;

/** The address template a reader asks for (`{z}`, `{y}`, `{x}`). */
export const tileUrlOf = (sha: string): string => `/wiki-images/${tileDirOf(sha)}/{z}/{y}/{x}.webp`;

export type TileState = 'none' | 'waiting' | 'running' | 'done' | 'failed';

export interface TileInfo {
  readonly state: TileState;
  readonly tileSize: number;
  readonly maxZoom: number;
  readonly url: string;
  readonly tiles?: number;
  readonly ms?: number;
  readonly error?: string;
}

interface TileRow {
  sha256: string;
  state: Exclude<TileState, 'none'>;
  width: number;
  height: number;
  tile_size: number;
  max_zoom: number;
  tiles: number;
  bytes: number;
  ms: number | null;
  error: string | null;
  queued_at: number;
  started_at: number | null;
  finished_at: number | null;
}

/** What the reader needs to draw an image's tiles. */
export function tileInfo(db: Db, sha: string, width: number, height: number): TileInfo {
  const r = db.prepare<[string], TileRow>('SELECT * FROM map_tiles WHERE sha256 = ?').get(sha);
  return {
    state: r?.state ?? 'none',
    tileSize: TILE_SIZE,
    maxZoom: r?.max_zoom ?? maxZoomOf(width, height),
    url: tileUrlOf(sha),
    ...(r?.state === 'done' ? { tiles: r.tiles, ms: r.ms ?? 0 } : {}),
    ...(r?.state === 'failed' && r.error ? { error: r.error } : {}),
  };
}

/** Every image a live map uses (its base image and painted political images), with its size. */
export function imagesInUse(db: Db): { sha: string; width: number; height: number }[] {
  return db
    .prepare<[], { sha: string; width: number; height: number }>(
      `SELECT DISTINCT f.sha256 AS sha, f.width, f.height FROM maps m
         JOIN images i ON i.entity_id = m.image_id JOIN image_files f ON f.sha256 = i.file_sha256
        WHERE m.deleted = 0
       UNION
       SELECT DISTINCT f.sha256, f.width, f.height FROM maps m, json_each(m.state, '$.painted') p
         JOIN entities e ON e.uid = json_extract(p.value, '$.image')
         JOIN images i ON i.entity_id = e.id JOIN image_files f ON f.sha256 = i.file_sha256
        WHERE m.deleted = 0`,
    )
    .all();
}

export interface TilerOptions {
  /** The image directory (WIKI_IMAGE_DIR). */
  readonly dir: string;
  /** The wiki's database, or null while no wiki is open. */
  readonly db: () => Db | null;
  readonly now?: () => number;
  readonly log?: { info(o: object, m: string): void; warn(o: object, m: string): void };
}

export interface TilingProgress {
  readonly waiting: number;
  readonly running: number;
  readonly done: number;
  readonly failed: number;
  readonly tiles: number;
  readonly ms: number;
}

/** The background job that cuts tiles: see the module comment. */
export class MapTiler {
  private busy: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly o: TilerOptions) {}

  private get now(): number {
    return (this.o.now ?? Date.now)();
  }

  /** The directory of an image's tiles. */
  dirOf(sha: string): string {
    return join(this.o.dir, tileDirOf(sha));
  }

  /**
   * Queues every image a live map uses that has no tiles on disk (or none recorded), and takes away the tiles of images
   * no live map uses; starts the cutting in the background. Returns what it queued and took away.
   */
  sync(): { queued: number; collected: number } {
    const db = this.o.db();
    if (!db || this.stopped) return { queued: 0, collected: 0 };
    const used = imagesInUse(db);
    let queued = 0;
    const row = db.prepare<[string], TileRow>('SELECT * FROM map_tiles WHERE sha256 = ?');
    for (const im of used) {
      if (!FILE_SHA.test(im.sha)) continue;
      const r = row.get(im.sha);
      if (r && (r.state === 'waiting' || r.state === 'running' || r.state === 'failed')) continue;
      if (r?.state === 'done' && existsSync(this.dirOf(im.sha))) continue;
      db.prepare(
        `INSERT INTO map_tiles (sha256, state, width, height, tile_size, max_zoom, tiles, bytes, ms, error, queued_at,
           started_at, finished_at) VALUES (?, 'waiting', ?, ?, ?, ?, 0, 0, NULL, NULL, ?, NULL, NULL)
         ON CONFLICT (sha256) DO UPDATE SET state = 'waiting', error = NULL, queued_at = excluded.queued_at`,
      ).run(im.sha, im.width, im.height, TILE_SIZE, maxZoomOf(im.width, im.height), this.now);
      queued++;
    }
    const collected = this.collect(db, new Set(used.map((u) => u.sha)));
    this.kick();
    return { queued, collected };
  }

  /** Takes away the tiles (and their record) of every image not in `used`. */
  private collect(db: Db, used: ReadonlySet<string>): number {
    let n = 0;
    for (const r of db
      .prepare<[], { sha256: string; state: string }>('SELECT sha256, state FROM map_tiles')
      .all()) {
      if (used.has(r.sha256) || r.state === 'running') continue;
      rmSync(this.dirOf(r.sha256), { recursive: true, force: true });
      db.prepare('DELETE FROM map_tiles WHERE sha256 = ?').run(r.sha256);
      n++;
    }
    return n;
  }

  /** Where the cutting stands. */
  progress(): TilingProgress {
    const db = this.o.db();
    if (!db) return { waiting: 0, running: 0, done: 0, failed: 0, tiles: 0, ms: 0 };
    const rows = db
      .prepare<[], { state: string; n: number; tiles: number; ms: number }>(
        'SELECT state, COUNT(*) AS n, SUM(tiles) AS tiles, SUM(COALESCE(ms, 0)) AS ms FROM map_tiles GROUP BY state',
      )
      .all();
    const of = (s: string) => rows.find((r) => r.state === s);
    return {
      waiting: of('waiting')?.n ?? 0,
      running: of('running')?.n ?? 0,
      done: of('done')?.n ?? 0,
      failed: of('failed')?.n ?? 0,
      tiles: of('done')?.tiles ?? 0,
      ms: of('done')?.ms ?? 0,
    };
  }

  /** Resolves once nothing is waiting or being cut. */
  async idle(): Promise<void> {
    while (this.busy) await this.busy;
  }

  stop(): void {
    this.stopped = true;
  }

  private kick(): void {
    if (this.busy || this.stopped) return;
    this.busy = this.drain().finally(() => {
      this.busy = null;
    });
  }

  private async drain(): Promise<void> {
    for (;;) {
      if (this.stopped) return;
      const db = this.o.db();
      if (!db) return;
      // A row left running by a process that stopped is taken up again.
      const next = db
        .prepare<[], TileRow>(
          "SELECT * FROM map_tiles WHERE state IN ('waiting', 'running') ORDER BY state = 'running' DESC, queued_at, sha256 LIMIT 1",
        )
        .get();
      if (!next) return;
      await this.cut(db, next);
    }
  }

  private async cut(db: Db, r: TileRow): Promise<void> {
    const started = this.now;
    db.prepare("UPDATE map_tiles SET state = 'running', started_at = ? WHERE sha256 = ?").run(
      started,
      r.sha256,
    );
    const src = join(this.o.dir, relativePathOf(r.sha256));
    const final = this.dirOf(r.sha256);
    const tmp = `${final}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    const t0 = performance.now();
    try {
      if (!existsSync(src)) throw new Error('the image file is not on disk');
      mkdirSync(dirname(final), { recursive: true });
      await sharp(src, { animated: false, sequentialRead: true, limitInputPixels: false, failOn: 'error' })
        .webp({ quality: TILE_QUALITY, effort: 3 })
        .tile({ size: TILE_SIZE, layout: 'google', skipBlanks: -1 })
        .toFile(tmp);
      rmSync(join(tmp, 'blank.png'), { force: true });
      let tiles = 0;
      let bytes = 0;
      const walk = (d: string) => {
        for (const f of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, f.name);
          if (f.isDirectory()) walk(p);
          else if (f.name.endsWith('.webp')) {
            tiles++;
            bytes += statSync(p).size;
          }
        }
      };
      walk(tmp);
      rmSync(final, { recursive: true, force: true });
      renameSync(tmp, final);
      const ms = Math.round(performance.now() - t0);
      // The image may have stopped being used while it was cut: kept anyway; the next sync takes it away.
      db.prepare(
        "UPDATE map_tiles SET state = 'done', tiles = ?, bytes = ?, ms = ?, error = NULL, finished_at = ? WHERE sha256 = ?",
      ).run(tiles, bytes, ms, this.now, r.sha256);
      this.o.log?.info(
        { sha256: r.sha256, width: r.width, height: r.height, tiles, bytes, ms },
        'wiki maps: a base image was cut into tiles',
      );
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      const error = e instanceof Error ? e.message : String(e);
      db.prepare("UPDATE map_tiles SET state = 'failed', error = ?, finished_at = ? WHERE sha256 = ?").run(
        error.slice(0, 500),
        this.now,
        r.sha256,
      );
      this.o.log?.warn(
        { sha256: r.sha256, err: error },
        'wiki maps: a base image could not be cut into tiles',
      );
    }
  }
}

/** A tile's path below the image directory, when the request names one exactly: `<aa>/<bb>/<sha>/<z>/<y>/<x>.webp`. */
export function tilePath(a: string, b: string, sha: string, z: string, y: string, x: string): string | null {
  if (!FILE_SHA.test(sha) || a !== sha.slice(0, 2) || b !== sha.slice(2, 4)) return null;
  if (!/^\d{1,2}$/.test(z) || !/^\d{1,6}$/.test(y) || !/^\d{1,6}\.webp$/.test(x)) return null;
  return `${tileDirOf(sha)}/${Number(z)}/${Number(y)}/${Number(x.slice(0, -5))}.webp`;
}
