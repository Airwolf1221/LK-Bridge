/**
 * FB-140 part 2 (ADR 0162 amendment 1): an image deleted for good goes from the off-site copy on Drive too.
 *
 * The wiki deletes an image's file when its wait in the bin is over (src/wiki/images/bin.ts), lists its fingerprint in
 * `deleted-images.json` in the image directory, and leaves the runner a `delete_images` request (src/offsite/requests.ts)
 * naming the fingerprints. The runner (src/offsite/runner.ts):
 *
 * - records each as `waiting` here (migration 5900), and also every fingerprint on the list it has no record of, so an
 *   image deleted before this change, or a request that was never written, is not missed;
 * - checks each again before anything is deleted ({@link deletable}): exactly 64 hex characters, on the list, and gone
 *   from the image directory (a file still there is never deleted from Drive: it would be sent again);
 * - builds the one path itself ({@link drivePathOf}) and deletes that file with `rclone deletefile` (one file, never a
 *   pattern, folder or prefix), in the current folder only, past Drive's bin;
 * - counts a file that is not there as done, and leaves a failure for the next run (every copy run also tries what is
 *   outstanding);
 * - leaves every listed fingerprint out of each copy, and sends the list itself with every copy.
 *
 * Only fingerprints are stored here, never an image's name, and nothing secret.
 */
import type { Db } from '../db/open.js';

/** What the runner last did with one fingerprint. */
export type DriveDeletionState = 'waiting' | 'removed' | 'failed';

export interface DriveDeletionRow {
  readonly sha256: string;
  readonly state: DriveDeletionState;
  readonly requestedAt: number;
  readonly attempts: number;
  readonly triedAt: number | null;
  readonly removedAt: number | null;
  readonly error: string | null;
}

/** An image's file fingerprint: 64 lowercase hex characters. */
export const IMAGE_SHA = /^[0-9a-f]{64}$/;

/** The most fingerprints one pass deletes from Drive (the rest wait for the next run). */
export const DRIVE_DELETIONS_PER_PASS = 500;

/** The one file on the crypt remote that holds an image (`wiki-images/<aa>/<bb>/<sha>.webp`), from a checked fingerprint. */
export function drivePathOf(sha: string): string {
  if (!IMAGE_SHA.test(sha)) throw new Error('Not an image fingerprint.');
  return `wiki-images/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.webp`;
}

/** The anchored rclone filter rule that leaves one image out of a copy of the image directory. */
export function leaveOutRule(sha: string): string {
  if (!IMAGE_SHA.test(sha)) throw new Error('Not an image fingerprint.');
  return `- /${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.webp`;
}

/**
 * Whether a fingerprint may be deleted from Drive now: a fingerprint, on the list of images deleted for good, and its
 * file gone from the image directory. Returns why not, in plain words, or null.
 */
export function deletable(
  sha: string,
  listed: ReadonlySet<string> | ReadonlyMap<string, unknown>,
  presentLocally: (sha: string) => boolean,
): 'not_a_fingerprint' | 'not_listed' | 'still_here' | null {
  if (!IMAGE_SHA.test(sha)) return 'not_a_fingerprint';
  if (!listed.has(sha)) return 'not_listed';
  if (presentLocally(sha)) return 'still_here';
  return null;
}

const toRow = (r: Record<string, unknown>): DriveDeletionRow => ({
  sha256: r.sha256 as string,
  state: r.state as DriveDeletionState,
  requestedAt: r.requested_at as number,
  attempts: r.attempts as number,
  triedAt: (r.tried_at as number | null) ?? null,
  removedAt: (r.removed_at as number | null) ?? null,
  error: (r.error as string | null) ?? null,
});

/** The rows of migration 5900. The runner writes them; the bridge reads them for the Gallery's Bin. */
export class DriveDeletionsDb {
  constructor(
    readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Fingerprints to delete from Drive: each new one is recorded `waiting`; one removed before is `waiting` again only
   * when it was deleted for good again since (`since`, the list's date for it), as after the same picture was imported
   * again and deleted once more. Returns how many became waiting.
   */
  want(items: readonly { sha256: string; since?: number | null }[]): number {
    const at = this.now();
    const get = this.db.prepare('SELECT state, removed_at FROM offsite_image_deletions WHERE sha256 = ?');
    const insert = this.db.prepare(
      "INSERT INTO offsite_image_deletions (sha256, state, requested_at) VALUES (?, 'waiting', ?)",
    );
    const again = this.db.prepare(
      "UPDATE offsite_image_deletions SET state = 'waiting', requested_at = ?, removed_at = NULL, error = NULL WHERE sha256 = ?",
    );
    return this.db.transaction(() => {
      let n = 0;
      for (const { sha256, since } of items) {
        if (!IMAGE_SHA.test(sha256)) continue;
        const r = get.get(sha256) as { state: DriveDeletionState; removed_at: number | null } | undefined;
        if (!r) {
          insert.run(sha256, at);
          n++;
        } else if (
          r.state === 'removed' &&
          since !== undefined &&
          since !== null &&
          r.removed_at !== null &&
          since > r.removed_at
        ) {
          again.run(at, sha256);
          n++;
        }
      }
      return n;
    })();
  }

  /** What is still to delete (waiting, or failed last time), oldest first. */
  outstanding(limit = DRIVE_DELETIONS_PER_PASS): DriveDeletionRow[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM offsite_image_deletions WHERE state IN ('waiting', 'failed') ORDER BY requested_at, sha256 LIMIT ?",
        )
        .all(limit) as Record<string, unknown>[]
    ).map(toRow);
  }

  outstandingCount(): number {
    return (
      this.db
        .prepare("SELECT COUNT(*) AS n FROM offsite_image_deletions WHERE state IN ('waiting', 'failed')")
        .get() as { n: number }
    ).n;
  }

  removed(sha: string): void {
    const at = this.now();
    this.db
      .prepare(
        "UPDATE offsite_image_deletions SET state = 'removed', attempts = attempts + 1, tried_at = ?, removed_at = ?, error = NULL WHERE sha256 = ?",
      )
      .run(at, at, sha);
  }

  failed(sha: string, error: string): void {
    this.db
      .prepare(
        "UPDATE offsite_image_deletions SET state = 'failed', attempts = attempts + 1, tried_at = ?, error = ? WHERE sha256 = ?",
      )
      .run(this.now(), error.slice(0, 500), sha);
  }

  /** No longer to delete (taken off the list: the same picture is in the wiki again). */
  forget(sha: string): void {
    this.db.prepare('DELETE FROM offsite_image_deletions WHERE sha256 = ?').run(sha);
  }

  get(sha: string): DriveDeletionRow | undefined {
    const r = this.db.prepare('SELECT * FROM offsite_image_deletions WHERE sha256 = ?').get(sha) as
      Record<string, unknown> | undefined;
    return r ? toRow(r) : undefined;
  }

  /** The rows of these fingerprints (for the Gallery's Bin). */
  of(shas: readonly string[]): Map<string, DriveDeletionRow> {
    const out = new Map<string, DriveDeletionRow>();
    const get = this.db.prepare('SELECT * FROM offsite_image_deletions WHERE sha256 = ?');
    for (const s of shas) {
      const r = get.get(s) as Record<string, unknown> | undefined;
      if (r) out.set(s, toRow(r));
    }
    return out;
  }
}
