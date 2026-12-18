/**
 * The bridge's binary uploads (v2 D3, ADR 0041; FB-072, ADR 0149): `wiki_image` `prepare` reserves an upload slot and
 * hands the agent a capability and a script; the file arrives at `POST /uploads/:id` (src/images/http.ts), is checked
 * against the prepared hash, size and type, and waits in the slot's temporary file until `wiki_image` `import` takes
 * it into the wiki's own image store.
 *
 * W7a.5 (ADR 0145): this was the LegendKeeper image pipeline as well: conversion and upload to LegendKeeper, server
 * staging and placement, image archives and the bytes kept before an asset delete. That went with the job engine; what
 * stays is the slots, the rate limits and the settings the endpoint and `wiki_image` read.
 */
import { loggedTask } from '../maintenance/task-log.js';
import { dirname, join, resolve } from 'node:path';
import type { ImageSettings, ToolsSettings } from '../config/tools.js';
import type { Db } from '../db/open.js';
import type { ProjectSettings } from '../projects/settings.js';
import { SlidingWindowLimiter } from '../auth/rate-limit.js';
import { UploadSlots } from './slots.js';
import { ImageStore } from './store.js';

const SWEEP_MS = 60_000;

export interface ImageServiceOptions {
  readonly db: Db;
  readonly projectSettings: (projectId: string) => ProjectSettings;
  readonly upload: ToolsSettings['upload'];
  readonly images: ImageSettings;
  /**
   * The database file the runtime was given (`databaseFile`; `:memory:` for an in-memory one), for the default image
   * directory (`images/` next to it). Never the config's DB_PATH: that is relative to the working directory.
   */
  readonly dbPath: string;
  readonly now: () => number;
  readonly log?: {
    warn(obj: Record<string, unknown>, msg: string): void;
    info?(obj: Record<string, unknown>, msg: string): void;
  };
  /** Start the timer (default true; tests drive `sweep` themselves). */
  readonly timers?: boolean;
}

/**
 * The directory the bridge keeps upload files in (IMAGE_DATA_DIR, or `images/` next to the database it was given). Only
 * a name: nothing is created until the first binary upload (ADR 0041, the image directory).
 */
export function imageDataDir(images: ImageSettings, dbPath: string): string {
  if (images.dataDir) return resolve(images.dataDir);
  if (dbPath === ':memory:' || dbPath === '') {
    return join(process.env.TMPDIR ?? '/tmp', `lk-bridge-images-${process.pid}`);
  }
  return join(dirname(resolve(dbPath)), 'images');
}

export class ImageService {
  readonly store: ImageStore;
  readonly slots: UploadSlots;
  readonly dir: string;
  /**
   * In memory: `prepare` calls per principal per hour, accepted binary uploads per principal per hour, and requests to
   * the binary endpoint per client address per hour (refused ones included).
   */
  readonly rate: {
    readonly prepare: SlidingWindowLimiter;
    readonly upload: SlidingWindowLimiter;
    readonly ip: SlidingWindowLimiter;
  };
  private timer: NodeJS.Timeout | null = null;
  /** R4 A5-04: the sweeps the timer started, still running (`stop()` waits for them). */
  private readonly sweeping = new Set<Promise<unknown>>();

  constructor(private readonly o: ImageServiceOptions) {
    this.store = new ImageStore(o.db, o.now);
    this.dir = imageDataDir(o.images, o.dbPath);
    this.slots = new UploadSlots(this.store, join(this.dir, 'upload-tmp'));
    const hour = 3_600_000;
    this.rate = {
      prepare: new SlidingWindowLimiter(o.images.ratePerPrincipalPerHour, hour, o.now),
      upload: new SlidingWindowLimiter(o.images.ratePerPrincipalPerHour, hour, o.now),
      ip: new SlidingWindowLimiter(o.images.ratePerIpPerHour, hour, o.now),
    };
  }

  get settings(): { readonly upload: ToolsSettings['upload']; readonly images: ImageSettings } {
    return { upload: this.o.upload, images: this.o.images };
  }

  /** Cleans the temporary directory and starts the sweep. */
  start(): void {
    const removed = this.slots.cleanAtStart();
    if (removed > 0)
      this.o.log?.info?.({ removed }, 'image upload temporary files left from an earlier run were removed');
    if (this.o.timers === false) return;
    const log = this.o.log;
    const taskLog = log?.info
      ? { info: (obj: Record<string, unknown>, msg: string) => log.info!(obj, msg) }
      : undefined;
    this.timer = setInterval(() => {
      const p = loggedTask(taskLog, 'image sweep', {}, () => this.sweep(), { quiet: true }).catch(
        (err: unknown) => this.o.log?.warn({ err }, 'image sweep failed'),
      );
      this.sweeping.add(p);
      void p.finally(() => this.sweeping.delete(p));
    }, SWEEP_MS);
    this.timer.unref();
  }

  /** Stops the timer and waits for a sweep under way, so it never writes after the database closes. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled([...this.sweeping]);
  }

  /** Expired binary uploads lose their files (every minute). */
  sweep(): Promise<number> {
    return this.slots.sweep();
  }

  /**
   * ADR 0057 decision 7: whether ChatGPT's file source (`file.download_url`) is fetched for this project (the project's
   * `fileSourceEnabled`, on by default; separate from UPLOAD_ALLOW_URL_SOURCE, which covers `url` only).
   */
  fileSourceEnabled(projectId: string): boolean {
    return (this.o.projectSettings(projectId) as { fileSourceEnabled?: unknown }).fileSourceEnabled !== false;
  }
}

export function createImages(o: ImageServiceOptions): ImageService {
  return new ImageService(o);
}
