/**
 * BACKUP-1 (issue #321), part 3: the Overview says when the disk is filling up, before it is full.
 *
 * A full disk is handled safely (writes are refused, nothing is damaged), but only once it is full, and other programs
 * share the server's disk, so it can fill without the bridge being the cause. This reads the free space where the
 * databases live (`statfs`, remembered for a minute) and gives the Overview a line of the same shape as the off-site
 * copy's health (`state`, `messages`):
 *
 * - **amber** (`warning`) below DISK_WARN_GB (default 10 GB);
 * - **red** (`bad`) below the larger of 2 GB and twice the size of the two databases together, roughly what one night's
 *   backup needs while it runs;
 * - nothing (`ok`, no messages) while there is room.
 *
 * The bridge also logs a warning or worse, at most once a day.
 */
import { statfsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const GB = 1_000_000_000;
const MINUTE = 60_000;
const DAY = 86_400_000;
/** Red never below this, whatever the databases' size. */
export const DISK_RED_FLOOR_BYTES = 2 * GB;

export type DiskState = 'ok' | 'warning' | 'bad';

export interface DiskHealth {
  readonly state: DiskState;
  readonly messages: string[];
  /** Free bytes where the databases live, or null when it could not be read. */
  readonly freeBytes: number | null;
}

export interface DiskSpaceOptions {
  /** The bridge's database, and the wiki's when there is one: free space is read where the first lives. */
  readonly paths: readonly string[];
  /** DISK_WARN_GB, read on each check. */
  readonly warnGb: () => number;
  readonly now?: () => number;
  /** Free bytes for a directory (tests inject it). */
  readonly freeBytes?: (dir: string) => number;
  /** A file's size, 0 when it is not there (tests inject it). */
  readonly sizeOf?: (path: string) => number;
  readonly log?: { warn: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void };
}

function defaultFreeBytes(dir: string): number {
  const s = statfsSync(dir);
  return s.bavail * s.bsize;
}

function defaultSizeOf(path: string): number {
  let n = 0;
  for (const p of [path, `${path}-wal`]) {
    try {
      n += statSync(p).size;
    } catch {
      // not there
    }
  }
  return n;
}

/** Bytes in plain units (12.3 GB, 850 MB). */
export function fmtBytes(n: number): string {
  if (n >= GB) return `${(n / GB).toFixed(1)} GB`;
  return `${Math.round(n / 1_000_000)} MB`;
}

export class DiskSpace {
  private cached: { at: number; health: DiskHealth } | null = null;
  private loggedAt: number | null = null;
  private readonly now: () => number;

  constructor(private readonly o: DiskSpaceOptions) {
    this.now = o.now ?? Date.now;
  }

  /** The disk's line for the Overview (read at most once a minute). */
  health(): DiskHealth {
    const t = this.now();
    if (this.cached && t - this.cached.at < MINUTE) return this.cached.health;
    const health = this.read();
    this.cached = { at: t, health };
    if (health.state !== 'ok' && (this.loggedAt === null || t - this.loggedAt >= DAY)) {
      this.loggedAt = t;
      const entry = { freeBytes: health.freeBytes, state: health.state };
      if (health.state === 'bad') this.o.log?.error(entry, health.messages[0]!);
      else this.o.log?.warn(entry, health.messages[0]!);
    }
    return health;
  }

  private read(): DiskHealth {
    const paths = this.o.paths.filter((p) => p && p !== ':memory:');
    if (paths.length === 0) return { state: 'ok', messages: [], freeBytes: null };
    const dir = dirname(paths[0]!);
    let free: number;
    try {
      free = (this.o.freeBytes ?? defaultFreeBytes)(dir);
    } catch {
      return { state: 'ok', messages: [], freeBytes: null };
    }
    const databases = paths.reduce((n, p) => n + (this.o.sizeOf ?? defaultSizeOf)(p), 0);
    const red = Math.max(DISK_RED_FLOOR_BYTES, 2 * databases);
    const amber = Math.max(0, this.o.warnGb()) * GB;
    const why = `The bridge needs room there for its databases to grow, and about ${fmtBytes(red)} while each night’s backup runs (twice the databases’ ${fmtBytes(databases)}). Other programs share this disk, so it can fill without the bridge being the cause.`;
    if (free < red)
      return {
        state: 'bad',
        freeBytes: free,
        messages: [
          `The disk is nearly full: ${fmtBytes(free)} free where the databases live (${dir}), less than the ${fmtBytes(red)} a night’s backup needs. When it is full, writes are refused (nothing is damaged). Free some space now.`,
          why,
        ],
      };
    if (free < amber)
      return {
        state: 'warning',
        freeBytes: free,
        messages: [
          `The disk is filling up: ${fmtBytes(free)} free where the databases live (${dir}), below the ${fmtBytes(amber)} of the disk warning setting.`,
          why,
        ],
      };
    return { state: 'ok', messages: [], freeBytes: free };
  }
}
