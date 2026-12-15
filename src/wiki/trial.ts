/**
 * W3a (ADR 0113): the trial wiki. A copy of the live wiki in a file of its own (WIKI_TRIAL_DB_PATH), where agents may
 * try edits, rehomes, merges and reverts while the live wiki is still a shadow of LegendKeeper. It has the live wiki's
 * uids (so Markdown read from one applies to the other) and shares its images by fingerprint (the same image
 * directory: the copy holds the same `image_files` rows and nothing is duplicated). The shadow sync never touches it.
 * It can be thrown away and cloned again at any time.
 *
 * Why a second file rather than a second wiki in the same database: every uid is unique across its table, not within a
 * wiki, so a clone in the same file would need a new uid for every record, and the trial would no longer be the live
 * wiki's double. A file copy (SQLite's online backup) is also the fastest clone and leaves the live file untouched.
 *
 * The clone is written to a temporary file beside the trial's and renamed over it, so a running bridge never sees a
 * half-made trial; the bridge notices the new file (its inode changes) and reopens it on the next call.
 */
import { startupPasses } from './startup.js';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Db } from '../db/open.js';
import { WikiService } from './service.js';
import { WikiError } from './store.js';

export interface CloneResult {
  readonly from: string;
  readonly to: string;
  readonly path: string;
  readonly entities: number;
  readonly documents: number;
  readonly blocks: number;
  readonly ms: number;
}

/** The trial wiki's slug for a live wiki's. */
export const trialSlug = (slug: string): string => `${slug}-trial`;

const removeFile = (path: string) => {
  for (const p of [path, `${path}-wal`, `${path}-shm`]) rmSync(p, { force: true });
};

/**
 * Copies the live wiki database (open as `live`) to `trialPath`, renaming the wiki `from` to `to` (and any other wiki
 * in the file to its own trial slug, so no slug of the copy is a live one). Replaces any trial already there.
 */
export async function cloneWiki(
  live: Db,
  trialPath: string,
  from: string,
  to = trialSlug(from),
): Promise<CloneResult> {
  const t0 = performance.now();
  if (trialPath === ':memory:')
    throw new WikiError('INVALID', 'The trial wiki needs a file (WIKI_TRIAL_DB_PATH).');
  if (to === from)
    throw new WikiError('INVALID', 'The trial wiki needs a slug of its own (for example arkona-trial).');
  if (!live.prepare('SELECT 1 FROM wikis WHERE slug = ?').get(from))
    throw new WikiError('NOT_FOUND', `There is no wiki “${from}” to clone.`);
  const tmp = `${trialPath}.cloning`;
  mkdirSync(dirname(trialPath), { recursive: true });
  removeFile(tmp);
  await live.backup(tmp);
  const db = new Database(tmp);
  let counts: { entities: number; documents: number; blocks: number };
  try {
    db.transaction(() => {
      const others = db.prepare<[], { id: number; slug: string }>('SELECT id, slug FROM wikis').all();
      // Two steps, so a renamed slug never meets one not renamed yet.
      for (const w of others) db.prepare('UPDATE wikis SET slug = ? WHERE id = ?').run(`~${w.id}`, w.id);
      for (const w of others)
        db.prepare("UPDATE wikis SET slug = ?, name = name || ' (trial)' WHERE id = ?").run(
          w.slug === from ? to : trialSlug(w.slug),
          w.id,
        );
      // W4d.4 (ADR 0131): the feedback log is the live wiki's; the trial's starts empty (never a copy to triage twice).
      db.exec('DELETE FROM feedback_notes; DELETE FROM feedback_items; DELETE FROM feedback;');
    })();
    const one = (sql: string) => db.prepare<[string], { n: number }>(sql).get(to)!.n;
    counts = {
      entities: one(
        'SELECT COUNT(*) AS n FROM entities e JOIN wikis w ON w.id = e.wiki_id WHERE w.slug = ? AND e.deleted = 0',
      ),
      documents: one(
        'SELECT COUNT(*) AS n FROM documents d JOIN wikis w ON w.id = d.wiki_id WHERE w.slug = ? AND d.deleted = 0',
      ),
      blocks: one(
        'SELECT COUNT(*) AS n FROM blocks b JOIN documents d ON d.id = b.document_id JOIN wikis w ON w.id = d.wiki_id WHERE w.slug = ? AND b.deleted = 0',
      ),
    };
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
  removeFile(trialPath);
  renameSync(tmp, trialPath);
  removeFile(tmp);
  return { from, to, path: trialPath, ...counts, ms: Math.round(performance.now() - t0) };
}

/** The trial wiki as the running bridge holds it: opened on first use, reopened when a new clone replaces its file. */
export class TrialWiki {
  private svc: WikiService | null = null;
  private ino: number | null = null;

  constructor(
    readonly path: string,
    private readonly options: { bridgeDbPath?: string } = {},
  ) {}

  exists(): boolean {
    return this.path !== ':memory:' && existsSync(this.path);
  }

  /** The open trial wiki, or null when none has been cloned. */
  wiki(): WikiService | null {
    if (!this.exists()) {
      this.close();
      return null;
    }
    const ino = statSync(this.path).ino;
    if (this.svc && this.ino !== ino) this.close();
    if (!this.svc) {
      this.svc = WikiService.open(
        this.path,
        this.options.bridgeDbPath ? { bridgeDbPath: this.options.bridgeDbPath } : {},
      );
      this.ino = ino;
      // A trial cloned before an upgrade or a changed rule has them now (W4d.1, ADR 0128); a part that fails leaves
      // things as they were.
      startupPasses(this.svc);
    }
    return this.svc;
  }

  /** Clones the live wiki over the trial (any trial there is thrown away). */
  async clone(live: WikiService, from: string): Promise<CloneResult> {
    this.close();
    return cloneWiki(live.db, this.path, from);
  }

  /** Throws the trial away. */
  discard(): boolean {
    const had = this.exists();
    this.close();
    if (this.path !== ':memory:') removeFile(this.path);
    return had;
  }

  close(): void {
    this.svc?.close();
    this.svc = null;
    this.ino = null;
  }
}
