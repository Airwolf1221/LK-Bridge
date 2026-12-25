/**
 * The off-site runner (v2 E1b, ADR 0043): `lk-bridge-offsite.service`, a separate process from the bridge, started by
 * its timer (every quarter hour; the schedule itself is in the database) and by its path unit (a request file from the
 * dashboard or after a nightly full snapshot). It:
 *
 * 1. reads the Drive client, the refresh token and the crypt keys from the encrypted secret store (SECRETS_MASTER_KEY
 *    from the env file, as the bridge reads it);
 * 2. gets a fresh access token (a refusal turns the dashboard's card red: "Reconnect");
 * 3. writes a temporary rclone config (0600, in a 0700 directory under the unit's PrivateTmp; removed on exit, also after
 *    a failure or a stop);
 * 4. copies, in this order: `objects/` (new pieces only), then `manifests/` (sync, only manifests older than the run, so
 *    every manifest on Drive has its objects there first), then `objects/` again as a sync (the pieces E1a's clean-up
 *    removed, now that no manifest on Drive names them), then `STORE.json`, then the nightly database copies. Every sync
 *    moves what it replaces or removes into `deleted/<date>/`, kept for `deletedRetentionDays` (30), then purged;
 * 5. records the run for the dashboard (start, end, bytes, files, errors, rclone's exit code), and saves a refresh token
 *    rclone renewed during the run back into the store.
 *
 * It also verifies the copy (monthly and on request) and pulls it back for a disaster recovery (`restore`).
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, rmSync, type Dirent } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createGunzip, gunzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import type { Db } from '../db/open.js';
import { OFFSITE_SCOPE, type SecretStore } from '../secrets/store.js';
import { manifestPieces, type Manifest } from '../snapshots/manifest.js';
import { OffsiteDb, type FindingKind, type FolderRow, type RunTrigger } from './db.js';
import {
  GoogleError,
  GoogleOAuth,
  reconnectReason,
  redactSecrets,
  type GoogleOAuthOptions,
} from './google.js';
import {
  checkRclone,
  configText,
  CRYPT_REMOTE,
  DRIVE_REMOTE,
  obscure,
  rcloneRun,
  tokenFromConfig,
  type RcloneCallOptions,
  type RcloneProgress,
  type RcloneResult,
  type RcloneRunner,
} from './rclone.js';
import { takeRequests, type OffsiteRequest } from './requests.js';
import {
  deletable,
  drivePathOf,
  DriveDeletionsDb,
  IMAGE_SHA,
  leaveOutRule,
  type DriveDeletionRow,
} from './image-deletions.js';
import { DELETED_LIST, readDeletedList, type DeletedEntry } from '../wiki/images/bin.js';
import {
  FEEDBACK_EXPORT_FILE,
  FeedbackExportDb,
  feedbackExportPath,
  feedbackExportSettings,
  feedbackFolderProblem,
  fileFingerprint,
  driveLink,
  type FeedbackExportSettings,
} from './feedback-export.js';
import { isDue, latestDailySlot, latestMonthlySlot } from './schedule.js';
import { serverNameOf, type OffsiteSettings } from './settings.js';
import { hostname } from 'node:os';
import { checkImageDir, classifyImages, referencedImages } from '../wiki/images/verify.js';
import { relativePathOf } from '../wiki/images/store.js';
import { readWikiRecord } from '../wiki/installation.js';
import { describeProcess, inspectProcess, isPresent } from '../observability/liveness.js';

export interface RunnerOptions {
  readonly db: Db;
  readonly secrets: SecretStore;
  readonly dbPath: string;
  readonly snapshotDir: string;
  readonly backupDir: string;
  /**
   * R1 (ADR 0098): the archives directory next to the database (the System archive). Copied, never synced, when it
   * exists, so a file once on Drive stays there.
   */
  readonly archiveDir?: string;
  readonly requestDir: string;
  /** BRIDGE_PUBLIC_URL (names the default folder). */
  readonly publicUrl?: string;
  readonly rcloneBin: string;
  /** Extra environment for rclone (tests: the fake rclone's settings). */
  readonly rcloneEnv?: Readonly<Record<string, string>>;
  readonly google?: GoogleOAuthOptions;
  readonly now?: () => number;
  /** Where the private temporary directory goes (default: the system's, which is the unit's PrivateTmp). */
  readonly tmpRoot?: string;
  readonly log?: (line: string) => void;
  /** Test seam: called with the temporary config's path once it is written. */
  readonly onConfig?: (path: string) => void | Promise<void>;
  /**
   * v2 E4 (backlog 3, the owner's restore drill of 13 November 2026): takes a fresh database copy (`deploy/backup.sh
   * offsite`) at the start of each copy run, so the copy on Drive carries a database as new as the store it goes with.
   * The default runs the script; tests pass their own. Resolves with what to log; rejects when no copy was made.
   */
  readonly takeDatabaseCopy?: () => Promise<string>;
  /** W2b (ADR 0108): the wiki's database (WIKI_DB_PATH), copied by backup.sh beside the bridge's. */
  readonly wikiDbPath?: string;
  /**
   * W2b (ADR 0108): the wiki's images (WIKI_IMAGE_DIR). Each file is named by its fingerprint and never changes, so it is
   * copied with `--ignore-existing`: sent once, never again. FB-140 part 2 (ADR 0162 amendment 1): an image deleted for
   * good (listed in its `deleted-images.json`) is left out of every copy and deleted from Drive, one file at a time.
   */
  readonly wikiImageDir?: string;
  /**
   * OPS5 (ADR 0148): the env file's values (the CLI's), for the feedback export's settings with the Settings page's
   * values on top; and test seams for the export's file and settings.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly feedbackExportPath?: string;
  readonly feedbackSettings?: () => FeedbackExportSettings;
}

/** FB-140 part 2 (ADR 0162 amendment 1): what one pass of deleting images from Drive did (counts only, never a name). */
export interface DriveDeletionPass {
  /** Deleted from Drive now. */
  readonly removed: number;
  /** Not on Drive to delete (counted as done). */
  readonly gone: number;
  /** Tried and failed (each tried again at the next run). */
  readonly failed: number;
  /** Their file is still in the image directory: not deleted (they wait). */
  readonly kept: number;
  /** No longer on the list (the same picture is in the wiki again): forgotten, not deleted. */
  readonly unlisted: number;
  /** Still waiting for a later pass (more than one pass takes). */
  readonly left: number;
  /** Why nothing was tried, when nothing could be. */
  readonly problem: string | null;
}

/** OPS5 (ADR 0148): what one feedback upload did. */
export type FeedbackUploadOutcome = 'uploaded' | 'unchanged' | 'off' | 'missing' | 'failed';

/**
 * OPS1 (ADR 0111): the fresh database copy's time limit, from the size of the files it copies (the bridge's database and
 * the wiki's, each with its WAL). Calibrated on the journal of 1 to 13 December 2026: under lk-bridge-offsite.service's
 * low priority (Nice 15, CPUWeight 20, idle I/O, MemoryHigh 640M), the successful copies took 3½ to 7½ minutes for a
 * compressed bridge copy of 293 to 397 MB, and every failure ended exactly at the old fixed 10 minutes (a time-out kill)
 * while the database grew by 35% in twelve days. The databases on disk are a few times their compressed copies (1.2 to
 * 1.6 GB on 13 Dec), so the slowest success ran at about 6 minutes a GiB. The limit is 30 minutes for each GiB on disk
 * (about five times that pace, for the post-snapshot run that shares the machine with the shadow sync), never under 30
 * minutes and never over 8 hours (the unit's own TimeoutStartSec is 12 hours).
 */
export const DB_COPY_MIN_MS = 30 * 60_000;
export const DB_COPY_MS_PER_GIB = 30 * 60_000;
export const DB_COPY_MAX_MS = 8 * 3_600_000;

export function databaseCopyLimitMs(bytes: number): number {
  const scaled = Math.ceil((Math.max(0, bytes) / 2 ** 30) * DB_COPY_MS_PER_GIB);
  return Math.min(DB_COPY_MAX_MS, Math.max(DB_COPY_MIN_MS, scaled));
}

/** The bytes on disk of the databases the copy reads (each file with its -wal), missing files counting nothing. */
export async function databaseBytes(paths: readonly (string | undefined)[]): Promise<number> {
  let n = 0;
  for (const p of paths)
    if (p)
      for (const f of [p, `${p}-wal`]) {
        try {
          n += (await stat(f)).size;
        } catch {
          // absent: nothing to copy
        }
      }
  return n;
}

/** A failed database copy, with its reason in full (never a bare "Command failed"). */
export class DatabaseCopyError extends Error {
  override readonly name = 'DatabaseCopyError';
}

/**
 * v2 E4: the default database copy: `deploy/backup.sh offsite` (sqlite3 .backup, integrity_check, the newest 3 kept).
 * OPS1 (ADR 0111): its time limit scales with the files' sizes (databaseCopyLimitMs), its lines go to the log as they
 * come, and a failure says why in full: "timed out after N minutes while copying wiki.db" (the script names each file as
 * it starts it), or the script's own last stderr line, or how it ended. A time-out stops the script's whole process
 * group (sqlite3 and gzip too), not only bash.
 */
export async function backupScriptCopy(o: {
  dbPath: string;
  backupDir: string;
  wikiDbPath?: string;
  /** Test seams: another script, and a fixed limit. */
  script?: string;
  timeoutMs?: number;
  log?: (line: string) => void;
}): Promise<string> {
  const script = o.script ?? fileURLToPath(new URL('../../deploy/backup.sh', import.meta.url));
  const limit = o.timeoutMs ?? databaseCopyLimitMs(await databaseBytes([o.dbPath, o.wikiDbPath]));
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [script, 'offsite'], {
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        DB_PATH: o.dbPath,
        BACKUP_DIR: o.backupDir,
        ...(o.wikiDbPath ? { WIKI_DB_PATH: o.wikiDbPath } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const outLines: string[] = [];
    const errLines: string[] = [];
    let current: string | null = null;
    const lines = (into: string[], isOut: boolean) => {
      let buf = '';
      return (d: string) => {
        buf += d;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const l = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (l === '') continue;
          into.push(l);
          if (into.length > 50) into.shift();
          if (isOut) {
            const m = /^Copying (\S+)/.exec(l);
            if (m) current = m[1]!.split('/').pop()!;
          }
          o.log?.(`  database-copy: ${l}`);
        }
      };
    };
    child.stdout.setEncoding('utf8').on('data', lines(outLines, true));
    child.stderr.setEncoding('utf8').on('data', lines(errLines, false));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    }, limit);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new DatabaseCopyError(`the backup script could not be started: ${e.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new DatabaseCopyError(
            `timed out after ${fmtMinutes(limit)}${current ? ` while copying ${current}` : ''} (the limit scales with the databases' sizes)`,
          ),
        );
        return;
      }
      if (code === 0) {
        resolve(outLines.find((l) => l.startsWith('Backup written')) ?? outLines[0] ?? 'database copy taken');
        return;
      }
      const last = errLines.at(-1);
      reject(
        new DatabaseCopyError(
          last
            ? `${last.replace(/^ERROR:\s*/, '')}${current ? ` (while copying ${current})` : ''}`
            : `the backup script ${signal ? `was stopped by ${signal}` : `exited with ${code}`}${current ? ` while copying ${current}` : ''}, with no message`,
        ),
      );
    });
  });
}

function fmtMinutes(ms: number): string {
  const m = Math.round(ms / 60_000);
  return m >= 1 ? `${m} minute${m === 1 ? '' : 's'}` : `${Math.round(ms / 1000)} seconds`;
}

export class RunnerRefusal extends Error {
  override readonly name = 'RunnerRefusal';
}

/** Temporary directories in use: removed by the process's exit handler if a run never reached its own clean-up. */
export const liveTmpDirs = new Set<string>();
let exitHookInstalled = false;
function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => {
    for (const d of liveTmpDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // nothing more can be done at exit; PrivateTmp is removed by systemd when the unit stops
      }
    }
  });
}

const OBJECT_PATH = /^objects\/([0-9a-f]{2})\/([0-9a-f]{64})\.gz$/;
const MANIFEST_PATH = /^manifests\/[^/]+\/[^/]+\.json\.gz$/;
// v2 E4: `offsite` copies too (taken at the start of each copy run); the newest copy of any label wins.
const DB_COPY = /^(nightly|pre-deploy|offsite)-(\d{8}T\d{6}Z)\.db\.gz$/;
// W2b (ADR 0108): the wiki's database copies (backup.sh), beside the bridge's and never mistaken for them.
const WIKI_COPY = /^wiki-(nightly|pre-deploy|offsite)-(\d{8}T\d{6}Z)\.db\.gz$/;
const WIKI_APPLICATION_ID = 0x574b4931;
// BACKUP-1 (issue #321): an image on Drive, at its fingerprint's path under wiki-images/ (src/wiki/images/store.ts).
const WIKI_IMAGE_PATH = /^[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{64}\.webp$/;
const DELETED_DIR = /^(\d{4}-\d{2}-\d{2})\/?$/;

interface Session {
  readonly rc: (args: readonly string[], o?: RcloneCallOptions) => Promise<RcloneResult>;
  readonly tmp: string;
  readonly cfg: string;
  readonly version: string;
  readonly folder: string;
  readonly common: string[];
}

interface StepRecord {
  name: string;
  code: number | null;
  bytes: number;
  files: number;
  errors: number;
  ms: number;
}

/**
 * W5a.2 (ADR 0134): what of the wiki's image directory goes off-site, as ordered rclone filter rules (the first that
 * matches decides): never the thumbnails, every finished image, nothing else.
 */
export const WIKI_IMAGE_FILTERS: readonly string[] = ['- thumbs/**', '- tiles/**', '+ *.webp', '- **'];

export class OffsiteRunner {
  readonly store: OffsiteDb;
  /** OPS5 (ADR 0148): the feedback export's row (migration 5890). */
  readonly feedback: FeedbackExportDb;
  /** FB-140 part 2 (ADR 0162 amendment 1): what the runner did with each image deleted for good (migration 5900). */
  readonly driveDeletions: DriveDeletionsDb;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly google: GoogleOAuth;
  readonly serverName: string;

  constructor(readonly o: RunnerOptions) {
    this.now = o.now ?? Date.now;
    this.store = new OffsiteDb(o.db, this.now);
    this.feedback = new FeedbackExportDb(o.db, this.now);
    this.driveDeletions = new DriveDeletionsDb(o.db, this.now);
    this.log = o.log ?? ((l) => process.stdout.write(`${l}\n`));
    this.google = new GoogleOAuth({ ...o.google, now: this.now });
    this.serverName = serverNameOf(o.publicUrl, hostname());
  }

  settings(): OffsiteSettings {
    return this.store.settings(this.serverName).settings;
  }

  private rclone(home: string): RcloneRunner {
    return { bin: this.o.rcloneBin, home, ...(this.o.rcloneEnv ? { env: this.o.rcloneEnv } : {}) };
  }

  configured(): boolean {
    const s = this.o.secrets;
    return (
      s.has(OFFSITE_SCOPE, 'drive_client_id') &&
      s.has(OFFSITE_SCOPE, 'drive_client_secret') &&
      s.has(OFFSITE_SCOPE, 'drive_refresh_token') &&
      s.has(OFFSITE_SCOPE, 'drive_crypt_password') &&
      s.has(OFFSITE_SCOPE, 'drive_crypt_salt')
    );
  }

  // ============================================================================================ the timer and path unit

  /**
   * What `lk-bridge-offsite.service` does at each start: take every request (first, so a request is never seen twice),
   * then do what is requested or due: old folders to delete, a copy, a verify (after the copy).
   */
  async tick(): Promise<{ did: string[] }> {
    await this.startUp();
    const { requests, bad } = await takeRequests(this.o.requestDir);
    if (bad.length) this.log(`Ignored ${bad.length} unreadable request file(s).`);
    const did: string[] = [];
    // FB-140 part 2: images deleted for good, recorded at once (so the Bin shows them waiting until they go).
    const deleteImages = requests.filter((x) => x.kind === 'delete_images');
    if (deleteImages.length) this.takeImageDeletions(deleteImages);
    for (const r of requests.filter((x) => x.kind === 'delete_folder')) {
      if (r.generation !== undefined) {
        await this.deleteFolder(r.generation);
        did.push(`delete_folder ${r.generation}`);
      }
    }
    if (!this.configured()) {
      if (requests.some((r) => r.kind !== 'delete_folder'))
        this.log(
          'The off-site copy is not set up (Google client, connection or keys missing); nothing to do.',
        );
      return { did };
    }
    const settings = this.settings();
    const now = this.now();
    const copyReq = requests.find((r) => r.kind === 'copy');
    const lastCopy = this.store.lastRun('copy');
    const copyDue = isDue(latestDailySlot(now, settings.copyTime), lastCopy?.startedAt);
    if (copyReq || copyDue) {
      // The copy also deletes from Drive what is outstanding (FB-140 part 2).
      await this.copy(copyReq ? triggerOf(copyReq) : 'schedule');
      did.push('copy');
    } else if (deleteImages.length) {
      await this.deleteImagesFromDrive();
      did.push('delete_images');
    }
    const verifyReq = requests.find((r) => r.kind === 'verify');
    const lastVerify = this.store.lastRun('verify');
    const anyCopy = this.store.lastRun('copy', { states: ['succeeded'] }) !== undefined;
    const verifyDue =
      settings.verifyEnabled &&
      anyCopy &&
      isDue(latestMonthlySlot(now, settings.verifyDay, settings.verifyTime), lastVerify?.startedAt);
    if (verifyReq || verifyDue) {
      await this.verify(verifyReq ? 'request' : 'schedule');
      did.push('verify');
    }
    // OPS5 (ADR 0148): the feedback log's export, after the backup's own work, so it never delays or fails it.
    const fb = await this.uploadFeedback({ force: requests.some((r) => r.kind === 'feedback_upload') });
    if (fb === 'uploaded' || fb === 'failed') did.push(`feedback_upload ${fb}`);
    return { did };
  }

  // ============================================================================================ the feedback export

  /**
   * OPS5 (ADR 0148): uploads the feedback log's export (written by the bridge beside the database) when its fingerprint
   * differs from the last one uploaded, or at once on request: `rclone copyto` through the plain drive remote to
   * `<FEEDBACK_DRIVE_FOLDER>/LK-Bridge feedback log.md`, a top-level folder of its own. It is the only unencrypted file
   * the bridge puts on Drive; the crypt remote and the copy's folder are never named. rclone updates a Drive file that
   * is already there in place (its drive backend's Update is Drive's `files.update` on the same id), so the link never
   * changes; the runner reads the id back each time (`lsjson`), records it and its link, and says so if it ever changed.
   * Never throws: a failure is recorded in `feedback_export` (and the log) and touches no run of the backup.
   */
  async uploadFeedback(o: { force?: boolean } = {}): Promise<FeedbackUploadOutcome> {
    try {
      const fs = (this.o.feedbackSettings ?? (() => feedbackExportSettings(this.o.env ?? {}, this.o.db)))();
      if (!fs.enabled) return 'off';
      const path = this.o.feedbackExportPath ?? feedbackExportPath(this.o.dbPath);
      const fingerprint = await fileFingerprint(path);
      if (!fingerprint) {
        if (o.force)
          this.log('Feedback log: no export to upload yet (the bridge writes it when the wiki is open).');
        return 'missing';
      }
      const before = this.feedback.state();
      if (
        !o.force &&
        before.uploadedFingerprint === fingerprint &&
        before.driveFolder === fs.folder &&
        before.driveFileId
      )
        return 'unchanged';
      if (!this.configured()) {
        this.feedback.failed(
          'Google Drive is not connected: set up the off-site copy first (Off-site copy page).',
        );
        return 'failed';
      }
      const settings = this.settings();
      const problem = feedbackFolderProblem(fs.folder, settings.folder);
      if (problem) throw new RunnerRefusal(problem);
      const target = `${DRIVE_REMOTE}:${fs.folder}`;
      const fileId = await this.session(this.store.currentFolder(settings.folder).path, async (s) => {
        const r = await s.rc(['copyto', path, `${target}/${FEEDBACK_EXPORT_FILE}`, ...s.common]);
        if (r.code !== 0)
          throw new Error(
            `rclone could not upload it (exit ${r.code ?? r.signal ?? '?'})${r.logTail.length ? `: ${r.logTail.slice(-2).join(' / ')}` : ''}`,
          );
        const l = await s.rc(['lsjson', '--files-only', target, ...s.common]);
        if (l.code !== 0) return null;
        let list: { Name?: unknown; ID?: unknown }[] = [];
        try {
          list = JSON.parse(l.stdout) as typeof list;
        } catch {
          return null;
        }
        const ids = list
          .filter((x) => x.Name === FEEDBACK_EXPORT_FILE && typeof x.ID === 'string' && x.ID !== '')
          .map((x) => x.ID as string);
        if (ids.length > 1)
          this.log(
            `Feedback log: ${ids.length} files named "${FEEDBACK_EXPORT_FILE}" in "${fs.folder}" on Drive; keeping the one already recorded.`,
          );
        return before.driveFileId && ids.includes(before.driveFileId) ? before.driveFileId : (ids[0] ?? null);
      });
      if (before.driveFileId && before.driveFolder === fs.folder && fileId && fileId !== before.driveFileId)
        this.log(
          `Feedback log: its Drive file changed (was ${before.driveFileId}); the link is now ${driveLink(fileId)}.`,
        );
      this.feedback.uploaded({ fingerprint, folder: fs.folder, fileId });
      this.log(
        `Feedback log: uploaded to Drive "${fs.folder}/${FEEDBACK_EXPORT_FILE}"${fileId ? `, ${driveLink(fileId)}` : ' (its id could not be read back)'}${before.uploadedAt === null ? ' (first upload)' : ''}.`,
      );
      return 'uploaded';
    } catch (e) {
      const message = redactSecrets(e instanceof Error ? e.message : String(e));
      try {
        this.feedback.failed(message);
      } catch {
        // the row cannot be written: the log line below still says it
      }
      this.log(`Feedback log: the upload failed: ${message}`);
      return 'failed';
    }
  }

  // ============================================================================================ images deleted for good

  /**
   * FB-140 part 2 (ADR 0162 amendment 1): the fingerprints of `delete_images` requests, each checked to be a fingerprint
   * (a bad one is refused on its own, and said), recorded as waiting. Nothing is deleted here.
   */
  private takeImageDeletions(requests: readonly OffsiteRequest[]): void {
    let refused = 0;
    const items: { sha256: string; since: number }[] = [];
    for (const r of requests)
      for (const sha of r.images ?? []) {
        if (IMAGE_SHA.test(sha)) items.push({ sha256: sha, since: r.at });
        else refused++;
      }
    const n = this.driveDeletions.want(items);
    this.log(
      `Images deleted for good: ${n} to remove from Drive${refused ? `; refused ${refused} entr${refused === 1 ? 'y' : 'ies'} that ${refused === 1 ? 'is' : 'are'} not an image fingerprint (64 hex characters)` : ''}.`,
    );
  }

  /**
   * FB-140 part 2: a pass of its own, after a `delete_images` request when no copy is due: the folder checked as every
   * step checks it (a folder this database never copied into is refused), then {@link removeDeletedImages}. Never
   * throws: a failure is logged and every fingerprint stays for the next run.
   */
  async deleteImagesFromDrive(): Promise<DriveDeletionPass | null> {
    try {
      const folder = this.store.currentFolder(this.settings().folder);
      return await this.session(folder.path, async (s) => {
        await this.refuseForeign(s, folder);
        return this.removeDeletedImages(s, { listSent: false });
      });
    } catch (e) {
      this.log(
        `Images deleted for good: nothing was removed from Drive: ${redactSecrets(e instanceof Error ? e.message : String(e))}`,
      );
      return null;
    }
  }

  /**
   * FB-140 part 2: removes from the current folder on Drive what is outstanding. Every fingerprint on the image
   * directory's list whose file has gone is outstanding unless already removed (so one deleted before this change, or
   * whose request was never written, is not missed). Each is checked again ({@link deletable}); the list itself is sent
   * first (unless the copy just sent it), so a restore always knows what went on purpose; then each file goes with
   * `rclone deletefile <crypt>:wiki-images/<aa>/<bb>/<sha>.webp --drive-use-trash=false`: one file, its path built here
   * from the checked fingerprint, never a pattern, folder or prefix. A file not there counts as done. Counts only are
   * logged, never a name.
   */
  private async removeDeletedImages(s: Session, o: { listSent: boolean }): Promise<DriveDeletionPass> {
    const none = { removed: 0, gone: 0, failed: 0, kept: 0, unlisted: 0, left: 0 };
    const dir = this.o.wikiImageDir;
    if (!dir || !(await exists(dir)))
      return { ...none, problem: 'there is no image directory to check against' };
    const list = readDeletedList(dir);
    const here = (sha: string) => existsSync(join(dir, drivePathOf(sha).slice('wiki-images/'.length)));
    this.driveDeletions.want(
      [...list.values()]
        .filter((e) => !here(e.sha256))
        .map((e) => ({ sha256: e.sha256, since: listedAt(e) })),
    );
    const todo = this.driveDeletions.outstanding();
    if (!todo.length) return { ...none, problem: null };
    if (!o.listSent) {
      const sent = await this.sendDeletedList(s);
      if (sent !== null) {
        const why = `The list of deleted images could not be sent to Drive first, so nothing was deleted (${sent}); the next run tries again.`;
        for (const r of todo) this.driveDeletions.failed(r.sha256, why);
        this.log(`Images deleted for good: ${why}`);
        return { ...none, failed: todo.length, problem: why };
      }
    }
    const counts = { ...none };
    for (const r of todo) await this.removeOne(s, r, list, here, counts);
    const left = Math.max(0, this.driveDeletions.outstandingCount() - counts.failed - counts.kept);
    const pass = { ...counts, left, problem: null };
    this.log(
      `Images deleted for good: ${pass.removed} removed from Drive, ${pass.gone} already gone, ${pass.failed} failed (tried again at the next run)${pass.kept ? `, ${pass.kept} kept (their file is still here)` : ''}${pass.unlisted ? `, ${pass.unlisted} no longer deleted (in the wiki again)` : ''}${pass.left ? `, ${pass.left} for later runs` : ''}.`,
    );
    return pass;
  }

  private async removeOne(
    s: Session,
    r: DriveDeletionRow,
    list: ReadonlyMap<string, DeletedEntry>,
    here: (sha: string) => boolean,
    counts: { removed: number; gone: number; failed: number; kept: number; unlisted: number },
  ): Promise<void> {
    const why = deletable(r.sha256, list, here);
    if (why === 'not_a_fingerprint' || why === 'not_listed') {
      this.driveDeletions.forget(r.sha256);
      counts.unlisted++;
      return;
    }
    if (why === 'still_here') {
      counts.kept++;
      return;
    }
    const d = await s.rc([
      'deletefile',
      `${CRYPT_REMOTE}:${drivePathOf(r.sha256)}`,
      '--drive-use-trash=false',
      ...s.common,
    ]);
    // rclone's exit codes: 3 a directory not found, 4 a file not found. Either way it is not on Drive: done.
    if (d.code === 0 || d.code === 3 || d.code === 4) {
      this.driveDeletions.removed(r.sha256);
      if (d.code === 0) counts.removed++;
      else counts.gone++;
      return;
    }
    const tail = d.logTail.slice(-1).join(' ').trim();
    this.driveDeletions.failed(
      r.sha256,
      `Drive did not delete it (rclone ${d.code !== null ? `exit ${d.code}` : `stopped by ${d.signal ?? 'a signal'}`})${tail ? `: ${tail}` : ''}.`,
    );
    counts.failed++;
  }

  /** FB-140 part 2: the image directory's list of deleted images, sent to `<crypt>:wiki-images/`. Null when sent. */
  private async sendDeletedList(s: Session): Promise<string | null> {
    const dir = this.o.wikiImageDir;
    if (!dir) return null;
    const file = join(dir, DELETED_LIST);
    if (!(await exists(file))) return null;
    const r = await s.rc(['copyto', file, `${CRYPT_REMOTE}:wiki-images/${DELETED_LIST}`, ...s.common]);
    return r.code === 0 ? null : `rclone exit ${r.code ?? r.signal}`;
  }

  /**
   * OPS1 (ADR 0111): what every start does first, and says: runs marked running whose process has gone are marked
   * interrupted (with the time this was found), and any leftover lkb-offsite-* temporary directory of this user whose
   * process has gone (it held a temporary rclone config, with the Drive credentials) is removed.
   */
  async startUp(): Promise<{ interrupted: number[]; frozen: number[]; removed: string[] }> {
    // OPS3 (ADR 0115): judged by /proc, so a zombie (killed while its parent was frozen) is gone, and a frozen run is
    // named as frozen with the command that ends it, never taken for a running one.
    const checked = this.store.checkRunning();
    for (const { run, info } of checked.interrupted)
      this.log(
        `Marked run ${run.id} interrupted: ${run.pid !== null ? `its process had ${describeProcess(info)}` : 'no process was recorded for it'}.`,
      );
    for (const { run, info } of checked.frozen)
      this.log(`Run ${run.id} (${run.kind}) is ${describeProcess(info)}`);
    const removed = await this.removeLeftovers();
    for (const d of removed)
      this.log(
        `Removed a leftover temporary directory ${d} (its process had gone; it held a temporary rclone config with the Drive credentials).`,
      );
    return {
      interrupted: checked.interrupted.map((x) => x.run.id),
      frozen: checked.frozen.map((x) => x.run.id),
      removed,
    };
  }

  /**
   * Leftover lkb-offsite-* directories in the temporary root: this user's, whose recorded process has gone. One from a
   * release before OPS1 has no pid file; it is removed only when no run of another live process is recorded running.
   */
  private async removeLeftovers(): Promise<string[]> {
    const root = this.o.tmpRoot ?? tmpdir();
    let names: string[];
    try {
      names = (await readdir(root)).filter((n) => n.startsWith('lkb-offsite-'));
    } catch {
      return [];
    }
    const uid = process.getuid?.();
    const othersRunning = () => {
      const r = this.store.running();
      return (
        r !== undefined &&
        r !== null &&
        r.pid !== null &&
        r.pid !== process.pid &&
        isPresent(inspectProcess(r.pid, { startToken: r.pidStart, startedBy: r.startedAt }))
      );
    };
    const removed: string[] = [];
    for (const n of names) {
      const dir = join(root, n);
      if (liveTmpDirs.has(dir)) continue;
      try {
        const st = await stat(dir);
        if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) continue;
        let pid: number | null = null;
        try {
          const v = Number((await readFile(join(dir, 'pid'), 'utf8')).trim());
          pid = Number.isInteger(v) && v > 0 ? v : null;
        } catch {
          pid = null;
        }
        if (pid !== null ? pidAlive(pid) : othersRunning()) continue;
        await rm(dir, { recursive: true, force: true });
        removed.push(dir);
      } catch {
        // not ours to read, or gone meanwhile
      }
    }
    return removed;
  }

  // ============================================================================================ the session

  /**
   * Checks rclone, reads the secrets, refreshes the token, writes the temporary config and runs `fn`; then saves a token
   * rclone renewed and removes the temporary directory, whatever happened.
   */
  private async session<T>(folder: string, fn: (s: Session) => Promise<T>): Promise<T> {
    const tmp = await mkdtemp(join(this.o.tmpRoot ?? tmpdir(), 'lkb-offsite-'));
    liveTmpDirs.add(tmp);
    installExitHook();
    await chmod(tmp, 0o700);
    // OPS1 (ADR 0111): whose directory this is, so a later start can tell a leftover from one in use.
    await writeFile(join(tmp, 'pid'), `${process.pid}\n`, { mode: 0o600 });
    const secrets: string[] = [];
    try {
      const rc = this.rclone(tmp);
      const check = await checkRclone(rc);
      if (!check.ok) throw new RunnerRefusal(check.message);
      const read = (p: Parameters<SecretStore['read']>[1]): string => {
        const r = this.o.secrets.read(OFFSITE_SCOPE, p);
        if (!r.ok) {
          throw new RunnerRefusal(
            r.reason === 'not_stored'
              ? 'The off-site copy is not set up on the dashboard (Google client, connection and keys).'
              : `A stored off-site secret cannot be read: ${r.message}`,
          );
        }
        secrets.push(r.value);
        return r.value;
      };
      const client = { clientId: read('drive_client_id'), clientSecret: read('drive_client_secret') };
      const refreshToken = read('drive_refresh_token');
      const password = read('drive_crypt_password');
      const salt = read('drive_crypt_salt');
      let tokens;
      try {
        tokens = await this.google.refresh(client, refreshToken);
      } catch (e) {
        if (e instanceof GoogleError && e.needsReconnect) {
          this.store.setBroken(reconnectReason(e));
          throw new RunnerRefusal(reconnectReason(e));
        }
        throw new RunnerRefusal(
          e instanceof Error ? redactSecrets(e.message, secrets) : 'the token refresh failed',
        );
      }
      this.store.setTokenOk();
      secrets.push(tokens.accessToken);
      const latestRefresh = tokens.refreshToken ?? refreshToken;
      if (latestRefresh !== refreshToken) {
        this.o.secrets.write(OFFSITE_SCOPE, 'drive_refresh_token', latestRefresh, { source: 'dashboard' });
        secrets.push(latestRefresh);
      }
      const cfg = join(tmp, 'rclone.conf');
      await writeFile(
        cfg,
        configText({
          ...client,
          accessToken: tokens.accessToken,
          refreshToken: latestRefresh,
          expiresAt: tokens.expiresAt,
          folder,
          obscuredPassword: await obscure(rc, password),
          obscuredSalt: await obscure(rc, salt),
        }),
        { mode: 0o600 },
      );
      await chmod(cfg, 0o600);
      await this.o.onConfig?.(cfg);
      const settings = this.settings();
      const common = [
        '--config',
        cfg,
        '--use-json-log',
        '--stats',
        '1m',
        '--stats-log-level',
        'NOTICE',
        '--transfers',
        String(settings.transfers),
        '--checkers',
        '8',
        '--retries',
        '3',
        '--low-level-retries',
        '10',
        '--fast-list',
        '--drive-stop-on-upload-limit',
        ...(settings.bandwidthLimit && settings.bandwidthLimit.toLowerCase() !== 'off'
          ? ['--bwlimit', settings.bandwidthLimit]
          : []),
      ];
      const session: Session = {
        rc: (args, call) => rcloneRun(rc, args, { ...call, secrets }),
        tmp,
        cfg,
        version: check.version,
        folder,
        common,
      };
      try {
        return await fn(session);
      } finally {
        // rclone refreshes the access token itself on a long run and writes it back to the config; if Google issued a
        // new refresh token with it, keep that one (the old one may stop working).
        try {
          const back = tokenFromConfig(await readFile(cfg, 'utf8'));
          if (back.refreshToken && back.refreshToken !== latestRefresh) {
            this.o.secrets.write(OFFSITE_SCOPE, 'drive_refresh_token', back.refreshToken, {
              source: 'dashboard',
            });
            this.log('Saved the refresh token rclone renewed during the run.');
          }
        } catch {
          // the config is gone or unreadable: nothing to save
        }
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
      liveTmpDirs.delete(tmp);
    }
  }

  // ============================================================================================ copy

  async copy(trigger: RunTrigger): Promise<number> {
    const settings = this.settings();
    const folder = this.store.currentFolder(settings.folder);
    const runId = this.store.startRun({
      kind: 'copy',
      trigger,
      generation: folder.generation,
      folder: folder.path,
      pid: process.pid,
    });
    this.log(`Off-site copy ${runId} (${trigger}) into "${folder.path}" ...`);
    const steps: StepRecord[] = [];
    let version: string | null = null;
    let dbCopyNote: string | null = null;
    let dbCopyMissed: string | null = null;
    try {
      // L-1 (issue #347): nothing has made a snapshot store since W7a, so a new installation has none. Without one the
      // store's steps are left out and everything else is copied; a store that should be here and is not still refuses
      // (decided on Drive, in the session below).
      const local = await localStore(this.o.snapshotDir);
      if (local === 'empty') {
        throw new RunnerRefusal(
          `The local snapshot store at ${this.o.snapshotDir} holds no manifests. Refusing to mirror an empty store over the Drive copy: restore the store from Drive first (runbook, "Disaster recovery from Google Drive").`,
        );
      }
      if (local === 'incomplete') {
        throw new RunnerRefusal(
          `The local snapshot store at ${this.o.snapshotDir} has no STORE.json beside its contents. Refusing to copy an incomplete store over the Drive copy: restore the store from Drive first (runbook, "Disaster recovery from Google Drive").`,
        );
      }
      let noStoreNote: string | null = null;
      // v2 E4 (backlog 3): a fresh database copy first, so the store and the database on Drive are of one time. A
      // failure is reported with the run but does not stop the copy of the store (the older database copies still go).
      const dbStarted = this.now();
      try {
        const line = await (
          this.o.takeDatabaseCopy ??
          (() =>
            backupScriptCopy({
              dbPath: this.o.dbPath,
              backupDir: this.o.backupDir,
              ...(this.o.wikiDbPath ? { wikiDbPath: this.o.wikiDbPath } : {}),
              log: this.log,
            }))
        )();
        this.log(`  database-copy: ${line}`);
        steps.push({
          name: 'database-copy',
          code: 0,
          bytes: 0,
          files: 1,
          errors: 0,
          ms: this.now() - dbStarted,
        });
      } catch (e) {
        // OPS1 (ADR 0111): the reason in full, also kept apart in the run's detail for the dashboard's card.
        dbCopyMissed = (e as Error).message;
        dbCopyNote = `the fresh database copy could not be taken (${dbCopyMissed}); the newest earlier copy goes instead`;
        this.log(`  database-copy: FAILED: ${(e as Error).message}`);
        steps.push({
          name: 'database-copy',
          code: 1,
          bytes: 0,
          files: 0,
          errors: 1,
          ms: this.now() - dbStarted,
        });
      }
      const t0 = this.now();
      const result = await this.session(folder.path, async (s) => {
        version = s.version;
        await this.refuseForeign(s, folder);
        // L-1: with no local store, "there was one" is decided by Drive: `store/STORE.json` there means an earlier run
        // copied a store into this folder, and it cannot vanish with the local folder. Then the copy refuses, so an
        // empty folder is never mirrored over it. Otherwise there never was a store, and its steps are left out.
        if (local === 'none') {
          if (await remoteStoreMarker(s)) {
            throw new RunnerRefusal(
              `There is no snapshot store at ${this.o.snapshotDir}, but the Drive folder holds one (store/STORE.json). Refusing to copy without it, so the copy on Drive is kept: restore the store from Drive first (runbook, "Disaster recovery from Google Drive").`,
            );
          }
          noStoreNote =
            'There is no snapshot store to copy (none was ever made here); everything else was copied.';
          this.log(`  store: ${noStoreNote}`);
        }
        const day = new Date(t0).toISOString().slice(0, 10);
        const backup = (sub: string) => ['--backup-dir', `${CRYPT_REMOTE}:deleted/${day}/${sub}`];
        const snap = this.o.snapshotDir;
        const minAge = () => `${Math.max(1, Math.ceil((this.now() - t0) / 1000))}s`;
        const storePlan: { name: string; args: () => string[]; optional?: boolean }[] = [
          { name: 'objects', args: () => ['copy', join(snap, 'objects'), `${CRYPT_REMOTE}:store/objects`] },
          {
            name: 'manifests',
            args: () => [
              'sync',
              join(snap, 'manifests'),
              `${CRYPT_REMOTE}:store/manifests`,
              ...backup('store/manifests'),
              '--min-age',
              minAge(),
            ],
          },
          {
            name: 'objects-removed',
            args: () => [
              'sync',
              join(snap, 'objects'),
              `${CRYPT_REMOTE}:store/objects`,
              ...backup('store/objects'),
            ],
          },
          {
            name: 'store-marker',
            args: () => ['copyto', join(snap, 'STORE.json'), `${CRYPT_REMOTE}:store/STORE.json`],
          },
        ];
        const plan = local === 'present' ? storePlan : [];
        if (await exists(this.o.backupDir)) {
          plan.push({
            name: 'database',
            args: () => [
              'sync',
              this.o.backupDir,
              `${CRYPT_REMOTE}:database`,
              ...backup('database'),
              '--include',
              'nightly-*.db.gz',
              '--include',
              'pre-deploy-*.db.gz',
              '--include',
              'offsite-*.db.gz',
              // W2b (ADR 0108): the wiki's database copies.
              '--include',
              'wiki-nightly-*.db.gz',
              '--include',
              'wiki-pre-deploy-*.db.gz',
              '--include',
              'wiki-offsite-*.db.gz',
            ],
          });
        }
        // OPS4 (ADR 0137): the LegendKeeper-era archive (made once in December 2026), beside the backups but never among the
        // database copies the sync above rotates: sent once to archives/ and kept there (copy, never sync; a file
        // removed here stays on Drive).
        if (await hasLkArchive(this.o.backupDir)) {
          plan.push({
            name: 'lk-archive',
            args: () => [
              'copy',
              this.o.backupDir,
              `${CRYPT_REMOTE}:archives`,
              '--include',
              LK_ARCHIVE_PATTERN,
              '--ignore-existing',
            ],
          });
        }
        // W2b (ADR 0108): the wiki's images, each sent once (a file never changes; its name is its fingerprint). Only
        // finished files (*.webp), never one still being written. W5a.2 (ADR 0134): never the thumbnails (thumbs/),
        // which are derived and made again from the images when wanted. Ordered --filter rules, first match wins, and
        // no --include or --exclude beside them: rclone takes every --include before any --exclude whatever their
        // order on the command line, so `--exclude thumbs/** --include *.webp` would send the thumbnails.
        const images = this.o.wikiImageDir;
        const hasImages = !!images && (await exists(images));
        if (images && hasImages) {
          // FB-140 part 2 (ADR 0162 amendment 1): an image deleted for good is never sent again. Its file has normally
          // gone already; one listed and still here (a restored older database, deleted again at the next start) is
          // left out by an anchored rule of its own, before the rest (the first rule that matches decides).
          const leaveOut = [...readDeletedList(images).keys()]
            .filter((sha) => existsSync(join(images, drivePathOf(sha).slice('wiki-images/'.length))))
            .map(leaveOutRule);
          plan.push({
            name: 'wiki-images',
            args: () => [
              'copy',
              images,
              `${CRYPT_REMOTE}:wiki-images`,
              '--ignore-existing',
              ...[...leaveOut, ...WIKI_IMAGE_FILTERS].flatMap((rule) => ['--filter', rule]),
            ],
          });
          // The list itself goes with every copy (replaced when it changes), so a restore onto a new server knows what
          // was deleted on purpose. WIKI_IMAGE_FILTERS lets only *.webp through, so it is a step of its own.
          if (await exists(join(images, DELETED_LIST)))
            plan.push({
              name: 'deleted-images-list',
              args: () => [
                'copyto',
                join(images, DELETED_LIST),
                `${CRYPT_REMOTE}:wiki-images/${DELETED_LIST}`,
              ],
            });
        }
        const archives = this.o.archiveDir;
        if (archives && (await exists(archives))) {
          plan.push({ name: 'archives', args: () => ['copy', archives, `${CRYPT_REMOTE}:archives`] });
        }
        for (const p of plan) {
          const r = await s.rc([...p.args(), ...s.common]);
          steps.push(stepOf(p.name, r));
          this.log(
            `  ${p.name}: exit ${r.code ?? r.signal}, ${r.stats?.files ?? 0} files, ${r.stats?.bytes ?? 0} bytes`,
          );
          if (r.code !== 0) {
            return {
              ok: false,
              exitCode: r.code ?? 128,
              message: `rclone ${p.name} failed (exit ${r.code ?? r.signal}): ${r.logTail.slice(-3).join(' | ') || 'no message'}`,
            };
          }
        }
        // FB-140 part 2: what is outstanding of the images deleted for good goes from Drive (the list was just sent).
        let removedNote: string | null = null;
        if (hasImages) {
          const started = this.now();
          const pass = await this.removeDeletedImages(s, { listSent: true });
          if (pass.removed + pass.gone + pass.failed > 0) {
            steps.push({
              name: 'wiki-images-deleted',
              code: pass.failed ? 1 : 0,
              bytes: 0,
              files: pass.removed,
              errors: pass.failed,
              ms: this.now() - started,
            });
            removedNote = `Removed ${pass.removed + pass.gone} image(s) deleted for good from Drive${pass.failed ? `; ${pass.failed} could not be (the next run tries again)` : ''}.`;
          }
        }
        const purge = await this.purgeDeleted(s, settings.deletedRetentionDays, t0);
        return {
          ok: true,
          exitCode: 0,
          message: [noStoreNote, removedNote, purge.message].filter(Boolean).join(' ') || null,
          purged: purge.purged,
          purgeErrors: purge.errors,
        };
      });
      const totals = sumSteps(steps);
      this.store.markCopied(folder.generation, result.ok);
      this.store.finishRun(runId, {
        state: result.ok ? 'succeeded' : 'failed',
        bytes: totals.bytes,
        files: totals.files,
        errors: totals.errors + (('purgeErrors' in result ? result.purgeErrors : 0) ?? 0),
        exitCode: result.exitCode,
        rcloneVersion: version,
        message: result.ok
          ? `Copied ${totals.files} files (${totals.bytes} bytes) into "${folder.path}".${result.message ? ` ${result.message}` : ''}${dbCopyNote ? ` Note: ${dbCopyNote}.` : ''}`
          : `${result.message}${dbCopyNote ? ` Note: ${dbCopyNote}.` : ''}`,
        detail: {
          steps,
          ...('purged' in result ? { purged: result.purged } : {}),
          ...(dbCopyMissed ? { databaseCopyMissed: dbCopyMissed } : {}),
        },
      });
      this.log(
        result.ok ? `Off-site copy ${runId} succeeded.` : `Off-site copy ${runId} FAILED: ${result.message}`,
      );
    } catch (e) {
      const refused = e instanceof RunnerRefusal;
      const message = redactSecrets(e instanceof Error ? e.message : String(e));
      const totals = sumSteps(steps);
      this.store.finishRun(runId, {
        state: refused ? 'refused' : 'failed',
        bytes: totals.bytes,
        files: totals.files,
        errors: totals.errors,
        rcloneVersion: version,
        message: `${message}${dbCopyNote ? ` Note: ${dbCopyNote}.` : ''}`,
        detail: { steps, ...(dbCopyMissed ? { databaseCopyMissed: dbCopyMissed } : {}) },
      });
      this.log(`Off-site copy ${runId} ${refused ? 'refused' : 'FAILED'}: ${message}`);
    }
    return runId;
  }

  /** L-1 (issue #347): whether a successful copy into this folder generation sent the store's marker. */
  private sentStore(generation: number): boolean {
    return this.storeSentBy(generation) !== null;
  }

  /** L-2 (issue #381): the id of a successful copy into this folder generation that sent the store's marker, or null. */
  private storeSentBy(generation: number): number | null {
    const run = this.store
      .runs({ kind: 'copy', limit: 500 })
      .find(
        (r) =>
          r.generation === generation &&
          r.state === 'succeeded' &&
          Array.isArray((r.detail as { steps?: unknown } | null)?.steps) &&
          (r.detail as { steps: StepRecord[] }).steps.some(
            (st) => st.name === 'store-marker' && st.code === 0,
          ),
      );
    return run ? run.id : null;
  }

  /** L-2: the same, for the folder at `path` (a restore names its folder by path); null for a folder never copied into. */
  private sentStoreTo(path: string): number | null {
    const f = this.store.folders().find((x) => x.path === path);
    return f ? this.storeSentBy(f.generation) : null;
  }

  /** A folder this database never copied into, that already holds something, is not overwritten unless adopted. */
  private async refuseForeign(s: Session, folder: FolderRow): Promise<void> {
    if (folder.firstCopyAt !== null || folder.adoptedAt !== null) return;
    const r = await s.rc(['lsjson', `${DRIVE_REMOTE}:${folder.path}`, '--max-depth', '1', ...s.common]);
    if (r.code === 3) return; // the folder does not exist yet
    if (r.code !== 0) {
      throw new Error(
        `rclone could not list "${folder.path}" (exit ${r.code ?? r.signal}): ${r.logTail.slice(-2).join(' | ')}`,
      );
    }
    let entries: unknown[];
    try {
      entries = JSON.parse(r.stdout || '[]') as unknown[];
    } catch {
      entries = [{}];
    }
    if (entries.length > 0) {
      throw new RunnerRefusal(
        `The Drive folder "${folder.path}" already holds a copy this database did not make (after a recovery from a fresh database, say). Nothing was copied. Restore from it first (runbook, disaster recovery), or confirm "Use this folder" on the dashboard, or choose another folder.`,
      );
    }
  }

  private async purgeDeleted(
    s: Session,
    days: number,
    now: number,
  ): Promise<{ purged: string[]; errors: number; message: string | null }> {
    const r = await s.rc(['lsf', '--dirs-only', `${CRYPT_REMOTE}:deleted`, ...s.common]);
    if (r.code === 3) return { purged: [], errors: 0, message: null };
    if (r.code !== 0)
      return { purged: [], errors: 1, message: 'The deleted/ area could not be listed for its clean-up.' };
    const cutoff = now - days * 86_400_000;
    const purged: string[] = [];
    let errors = 0;
    for (const line of r.stdout.split('\n')) {
      const m = DELETED_DIR.exec(line.trim());
      if (!m) continue;
      const at = Date.parse(`${m[1]}T00:00:00Z`);
      if (!Number.isFinite(at) || at >= cutoff) continue;
      const p = await s.rc([
        'purge',
        `${CRYPT_REMOTE}:deleted/${m[1]}`,
        '--drive-use-trash=false',
        ...s.common,
      ]);
      if (p.code === 0) purged.push(m[1]!);
      else errors++;
    }
    return {
      purged,
      errors,
      message: purged.length
        ? `Purged ${purged.length} day(s) of removed pieces older than ${days} days.`
        : errors
          ? 'Some old removed pieces could not be purged (next run tries again).'
          : null,
    };
  }

  // ============================================================================================ verify

  async verify(trigger: RunTrigger): Promise<number> {
    const settings = this.settings();
    const folder = this.store.currentFolder(settings.folder);
    const runId = this.store.startRun({
      kind: 'verify',
      trigger,
      generation: folder.generation,
      folder: folder.path,
      pid: process.pid,
    });
    this.log(`Off-site verify ${runId} of "${folder.path}" ...`);
    let version: string | null = null;
    try {
      // L-1 (issue #347): a store missing from Drive is a finding only when there should be one there: a store here
      // to copy, or a copy this runner recorded as having sent one into this folder. Otherwise there never was one.
      const storeExpected =
        (await localStore(this.o.snapshotDir)) !== 'none' || this.sentStore(folder.generation);
      const out = await this.session(folder.path, async (s) => {
        version = s.version;
        return checkRemote(s, {
          storeExpected,
          samplePercent: settings.verifySamplePercent,
          sampleMin: settings.verifySampleMin,
          everyObject: false,
          // BACKUP-1 (issue #321): bridge.db's record that this installation has a wiki.
          wikiRecorded: readWikiRecord(this.o.db) !== null,
        });
      });
      this.store.addFindings(runId, out.findings);
      const ok = out.findings.length === 0;
      this.store.finishRun(runId, {
        state: ok ? 'succeeded' : 'failed',
        bytes: out.bytes,
        files: out.downloaded,
        errors: out.findings.length,
        exitCode: 0,
        rcloneVersion: version,
        message: summarise(out),
        detail: out.counts,
      });
      this.log(`Off-site verify ${runId}: ${summarise(out)}`);
    } catch (e) {
      const refused = e instanceof RunnerRefusal;
      const message = redactSecrets(e instanceof Error ? e.message : String(e));
      this.store.finishRun(runId, { state: refused ? 'refused' : 'failed', rcloneVersion: version, message });
      this.log(`Off-site verify ${runId} ${refused ? 'refused' : 'FAILED'}: ${message}`);
    }
    return runId;
  }

  // ============================================================================================ deleting an old folder

  async deleteFolder(generation: number): Promise<number> {
    const f = this.store.folder(generation);
    const runId = this.store.startRun({
      kind: 'delete_folder',
      trigger: 'request',
      generation,
      folder: f?.path ?? null,
      pid: process.pid,
    });
    try {
      if (!f) throw new RunnerRefusal(`There is no folder generation ${generation}.`);
      if (f.generation === this.store.state().generation)
        throw new RunnerRefusal('The current folder is never deleted.');
      // The crypt remote is not needed: the folder goes as a whole, to Drive's bin (emptied by Google after 30 days).
      const r = await this.session(this.store.currentFolder(this.settings().folder).path, (s) =>
        s.rc(['purge', `${DRIVE_REMOTE}:${f.path}`, ...s.common]),
      );
      if (r.code === 0 || r.code === 3) {
        this.store.markDeleted(generation);
        this.store.finishRun(runId, {
          state: 'succeeded',
          exitCode: r.code,
          message: `Deleted "${f.path}" (moved to Drive’s bin).`,
        });
      } else {
        this.store.finishRun(runId, {
          state: 'failed',
          exitCode: r.code,
          message: `rclone could not delete "${f.path}": ${r.logTail.slice(-2).join(' | ')}`,
        });
      }
    } catch (e) {
      this.store.finishRun(runId, {
        state: e instanceof RunnerRefusal ? 'refused' : 'failed',
        message: redactSecrets(e instanceof Error ? e.message : String(e)),
      });
    }
    return runId;
  }

  // ============================================================================================ restore (disaster recovery)

  /**
   * Pulls the store and the newest database copy from Drive into `dest` and checks them: every object re-hashed against
   * its name, every manifest's pieces present, the database copy through SQLite's integrity_check. Never touches the
   * live data: the report says how to move them into place.
   *
   * OPS1 (ADR 0111): it says what it is doing as it goes (the log): each step as it starts and finishes, rclone's
   * once-a-minute progress during each pull (files and bytes done, of the total where rclone gives it), and the checking
   * phase's progress. `wikiOnly` pulls and checks just the wiki's newest database copy and its images (a rehearsal of
   * the wiki): not the snapshot store, not the bridge's database.
   */
  async restore(o: {
    dest: string;
    folder?: string;
    wikiOnly?: boolean;
  }): Promise<{ ok: boolean; report: string[]; runId: number }> {
    const settings = this.settings();
    const folderPath = o.folder ?? this.store.currentFolder(settings.folder).path;
    const runId = this.store.startRun({
      kind: 'restore',
      trigger: 'cli',
      folder: folderPath,
      pid: process.pid,
    });
    const report: string[] = [];
    const t0 = this.now();
    this.log(
      `Off-site restore ${runId}${o.wikiOnly ? ' (the wiki only)' : ''} from "${folderPath}" into ${o.dest} ...`,
    );
    try {
      if (await exists(o.dest)) {
        if ((await readdir(o.dest)).length > 0)
          throw new RunnerRefusal(`${o.dest} is not empty; choose a new directory.`);
      }
      await mkdir(o.dest, { recursive: true, mode: 0o700 });
      const storeDir = join(o.dest, 'snapshots');
      const backupsDir = join(o.dest, 'backups');
      this.log('Step: connecting to Google Drive (rclone, the token, the temporary config) ...');
      const out = await this.session(folderPath, async (s) => {
        this.log('Step done: connected.');
        const steps: StepRecord[] = [];
        const pull = async (name: string, what: string, args: readonly string[]) => {
          const started = this.now();
          this.log(`Step: pulling ${what} ...`);
          const r = await s.rc([...args, ...s.common], {
            onStats: (p) => this.log(`    ${name}: ${progressText(p, this.now() - started)}`),
          });
          steps.push(stepOf(name, r));
          const line = `pulled ${name}: exit ${r.code ?? r.signal}, ${r.stats?.files ?? 0} files`;
          report.push(line);
          this.log(
            r.code === 0
              ? `Step done: ${what}: ${fmtCount(r.stats?.files ?? 0)} files, ${fmtSize(r.stats?.bytes ?? 0)}, in ${fmtElapsed(r.ms)}.`
              : `Step FAILED: ${what}: rclone exit ${r.code ?? r.signal}.`,
          );
          return r;
        };
        // L-2 (issue #381): a copy made without a store (a server installed after W7a, L-1) has no `store/STORE.json`
        // on Drive. Then a full restore leaves the store's parts out, unless a store was sent there: a store that was
        // sent and is gone still stops the restore. "Sent" is this database's record, or (on a fresh server, as a
        // disaster recovery runs) the record in the bridge database copy pulled from the folder, read once it is
        // unpacked below. Store objects or manifests without the marker (an interrupted copy) also stop it.
        let storeOnDrive = !o.wikiOnly;
        if (!o.wikiOnly) {
          const remote = await remoteStoreState(s);
          if (remote === 'partial')
            throw new Error(
              'The Drive folder holds part of a snapshot store (objects or manifests under store/) but no store/STORE.json, so a copy of the store never finished there. Stopping, so an incomplete store is not passed over: check the folder (--folder, offsite.sh generations) or restore with --wiki-only.',
            );
          if (remote === 'none') {
            const sent = this.sentStoreTo(folderPath);
            if (sent !== null) throw new Error(storeLostMessage(`copy run ${sent}`));
            storeOnDrive = false;
            this.log(
              'Step done: Drive holds no snapshot store (store/STORE.json); the database copy is checked for a record of one before the store is left out.',
            );
          }
        }
        if (storeOnDrive) {
          for (const [name, what, args] of [
            [
              'objects',
              'the snapshot store’s objects (the longest step)',
              ['copy', `${CRYPT_REMOTE}:store/objects`, join(storeDir, 'objects')],
            ],
            [
              'manifests',
              'the snapshot store’s manifests',
              ['copy', `${CRYPT_REMOTE}:store/manifests`, join(storeDir, 'manifests')],
            ],
            [
              'store-marker',
              'the store marker (STORE.json)',
              ['copyto', `${CRYPT_REMOTE}:store/STORE.json`, join(storeDir, 'STORE.json')],
            ],
          ] as const) {
            const r = await pull(name, what, args);
            if (r.code !== 0) throw new Error(`rclone ${name} failed: ${r.logTail.slice(-2).join(' | ')}`);
          }
        }
        let dbFile: string | null = null;
        let db: string | null = null;
        if (!o.wikiOnly) {
          this.log('Step: finding the newest database copy ...');
          db = await newestDatabase(s);
          this.log(`Step done: ${db ? `the newest is ${db}` : 'there is none on Drive'}.`);
          if (db) {
            await mkdir(backupsDir, { recursive: true, mode: 0o700 });
            dbFile = join(backupsDir, db);
            const r = await pull('database', `the database copy ${db}`, [
              'copyto',
              `${CRYPT_REMOTE}:database/${db}`,
              dbFile,
            ]);
            if (r.code !== 0) throw new Error(`rclone could not pull the database copy ${db}.`);
            report.push(`pulled the newest database copy: ${db}`);
          }
        }
        // W2b (ADR 0108): the wiki's images and its newest database copy, when the copy has them.
        let wikiFile: string | null = null;
        let wikiImages = false;
        this.log('Step: looking for the wiki’s images ...');
        const imgs = await s.rc(['lsf', '--max-depth', '1', `${CRYPT_REMOTE}:wiki-images`, ...s.common]);
        const hasImages = imgs.code === 0 && imgs.stdout.trim() !== '';
        this.log(`Step done: ${hasImages ? 'the copy holds wiki images' : 'the copy holds no wiki images'}.`);
        if (hasImages) {
          const r = await pull('wiki-images', 'the wiki’s images', [
            'copy',
            `${CRYPT_REMOTE}:wiki-images`,
            join(o.dest, 'wiki-images'),
          ]);
          if (r.code !== 0) throw new Error(`rclone wiki-images failed: ${r.logTail.slice(-2).join(' | ')}`);
          wikiImages = true;
          // FB-140 part 2 (ADR 0162 amendment 1): the list of images deleted for good comes with them, and the check
          // below passes over a listed image that is missing (it went on purpose).
          const listed = readDeletedList(join(o.dest, 'wiki-images')).size;
          if (listed) {
            report.push(`the list of images deleted for good came with them: ${listed}`);
            this.log(
              `Step done: the list of images deleted for good came with them (${fmtCount(listed)}); the check passes over those.`,
            );
          }
        }
        this.log('Step: finding the wiki’s newest database copy ...');
        const wikiDb = await newestDatabase(s, WIKI_COPY);
        this.log(`Step done: ${wikiDb ? `the newest is ${wikiDb}` : 'there is none on Drive'}.`);
        if (wikiDb) {
          await mkdir(backupsDir, { recursive: true, mode: 0o700 });
          wikiFile = join(backupsDir, wikiDb);
          const r = await pull('wiki-database', `the wiki’s database copy ${wikiDb}`, [
            'copyto',
            `${CRYPT_REMOTE}:database/${wikiDb}`,
            wikiFile,
          ]);
          if (r.code !== 0) throw new Error(`rclone could not pull the wiki's database copy ${wikiDb}.`);
          report.push(`pulled the newest wiki database copy: ${wikiDb}`);
        }
        return { steps, dbFile, dbName: db, wikiFile, wikiName: wikiDb, wikiImages, storeOnDrive };
      });
      const findings: Finding[] = [];
      let check: Awaited<ReturnType<typeof checkLocalStore>> | null = null;
      if (out.storeOnDrive) {
        this.log(
          'Step: checking the snapshot store (every object re-hashed, every manifest’s pieces present) ...',
        );
        const started = this.now();
        check = await checkLocalStore(storeDir, this.checkProgress('checking'));
        findings.push(...check.findings);
        this.log(
          `Step done: checked ${fmtCount(check.objects)} objects and ${fmtCount(check.manifests)} manifests in ${fmtElapsed(this.now() - started)}: ${check.findings.length === 0 ? 'all good' : `${check.findings.length} problem(s)`}.`,
        );
      }
      let dbOk = false;
      if (!o.wikiOnly) {
        if (out.dbFile) {
          this.log(
            `Step: checking the database copy ${out.dbName} (unpacking, SQLite's integrity_check) ...`,
          );
          const d = await checkDatabaseCopy(out.dbFile, join(o.dest, 'bridge.db'));
          if (d.ok) dbOk = true;
          else findings.push({ kind: 'database_bad', path: out.dbName, detail: d.detail });
          this.log(`Step done: ${d.ok ? 'integrity_check ok' : `FAILED: ${d.detail}`}.`);
          // L-2 follow-up: the pulled database's own record of a copy that sent the store into this folder.
          if (dbOk && !out.storeOnDrive) {
            const sent = storeSentIn(join(o.dest, 'bridge.db'), folderPath);
            if (sent !== null)
              throw new Error(
                storeLostMessage(`copy run ${sent} (recorded in the database copy ${out.dbName})`),
              );
          }
        } else
          findings.push({ kind: 'database_missing', path: 'database/', detail: 'no database copy on Drive' });
        if (!out.storeOnDrive) this.log(`Step: ${NO_STORE_RESTORE}`);
      }
      // W2b (ADR 0108): the wiki's database checked, then every image it refers to present and whole.
      let wikiLine: string | null = null;
      if (out.wikiFile) {
        this.log(
          `Step: checking the wiki's database copy ${out.wikiName} and every image it refers to (re-hashed) ...`,
        );
        const w = await checkWikiCopy(out.wikiFile, join(o.dest, 'wiki.db'), join(o.dest, 'wiki-images'));
        findings.push(...w.findings);
        wikiLine = w.line;
        this.log(`Step done: ${w.line}.`);
      } else if (out.wikiImages)
        findings.push({
          kind: 'database_missing',
          path: 'database/wiki-*',
          detail: 'the copy holds wiki images but no copy of the wiki’s database',
        });
      else if (o.wikiOnly)
        findings.push({
          kind: 'database_missing',
          path: 'database/wiki-*',
          detail: 'the copy holds no copy of the wiki’s database',
        });
      await chmodTree(o.dest);
      this.store.addFindings(runId, findings);
      const ok = findings.length === 0;
      if (check)
        report.push(
          `checked ${check.objects} objects against their names, ${check.manifests} manifests (${check.referenced} pieces named): ${findings.length === 0 ? 'all good' : `${findings.length} problem(s)`}`,
        );
      else if (o.wikiOnly)
        report.push(`the wiki only: ${findings.length === 0 ? 'all good' : `${findings.length} problem(s)`}`);
      else
        report.push(
          `no snapshot store in the copy, so none pulled: ${findings.length === 0 ? 'all good' : `${findings.length} problem(s)`}`,
        );
      if (out.dbFile)
        report.push(
          `database copy ${out.dbName}: ${dbOk ? 'integrity_check ok, unpacked to bridge.db' : 'FAILED its check'}`,
        );
      if (wikiLine) report.push(`wiki database copy ${out.wikiName}: ${wikiLine}`);
      for (const f of findings.slice(0, 20))
        report.push(`  ${f.kind}: ${f.path ?? ''} ${f.detail ?? ''}`.trimEnd());
      report.push(`took ${fmtElapsed(this.now() - t0)}`);
      this.store.finishRun(runId, {
        state: ok ? 'succeeded' : 'failed',
        files: (check?.objects ?? 0) + (check?.manifests ?? 0),
        errors: findings.length,
        exitCode: 0,
        message: report.join('\n').slice(0, 2000),
        detail: {
          steps: out.steps,
          ...(o.wikiOnly ? { wikiOnly: true } : {}),
          ...(!o.wikiOnly && !out.storeOnDrive ? { store: 'none on Drive' } : {}),
        },
      });
      return { ok, report, runId };
    } catch (e) {
      const message = redactSecrets(e instanceof Error ? e.message : String(e));
      this.store.finishRun(runId, { state: e instanceof RunnerRefusal ? 'refused' : 'failed', message });
      report.push(`FAILED: ${message}`);
      return { ok: false, report, runId };
    }
  }

  /**
   * OPS1: the checking phase's progress: a line each tenth of the way and at least once a minute, so a long check is
   * never silent.
   */
  private checkProgress(label: string): (what: string, done: number, total: number) => void {
    let lastAt = this.now();
    let lastTenth = -1;
    return (what, done, total) => {
      const tenth = total > 0 ? Math.floor((done * 10) / total) : 10;
      const t = this.now();
      // The start and the end always; between them, each new tenth, or a minute since the last line.
      if (done !== 0 && done !== total && tenth === lastTenth && t - lastAt < 60_000) return;
      lastTenth = tenth;
      lastAt = t;
      this.log(`    ${label} ${what}: ${fmtCount(done)} of ${fmtCount(total)}`);
    };
  }

  /** The Drive folders under the folder setting (for a recovery: which `copy-<n>` exist). */
  async listGenerations(): Promise<string[]> {
    const settings = this.settings();
    return this.session(this.store.currentFolder(settings.folder).path, async (s) => {
      const r = await s.rc(['lsf', '--dirs-only', `${DRIVE_REMOTE}:${settings.folder}`, ...s.common]);
      if (r.code !== 0) return [];
      return r.stdout
        .split('\n')
        .map((l) => l.trim().replace(/\/$/, ''))
        .filter((l) => /^copy-\d+$/.test(l));
    });
  }
}

// ================================================================================================ checks

interface Finding {
  kind: FindingKind;
  path: string | null;
  detail: string | null;
}

interface RemoteCheck {
  findings: Finding[];
  downloaded: number;
  bytes: number;
  counts: Record<string, number | string | null>;
}

async function newestDatabase(s: Session, pattern: RegExp = DB_COPY): Promise<string | null> {
  const r = await s.rc(['lsjson', '--files-only', `${CRYPT_REMOTE}:database`, ...s.common]);
  if (r.code !== 0) return null;
  let list: { Path?: unknown; Name?: unknown }[] = [];
  try {
    list = JSON.parse(r.stdout || '[]') as typeof list;
  } catch {
    return null;
  }
  const names = list
    .map((x) => (typeof x.Path === 'string' ? x.Path : typeof x.Name === 'string' ? x.Name : ''))
    .filter((n) => pattern.test(n));
  // v2 E4: the newest by its time, whatever its label (nightly, pre-deploy or offsite); of one second, nightly first.
  const rank = (n: string) => {
    const label = pattern.exec(n)![1]!;
    return label === 'nightly' ? 0 : label === 'offsite' ? 1 : 2;
  };
  names.sort((a, b) => {
    const ta = pattern.exec(a)![2]!;
    const tb = pattern.exec(b)![2]!;
    return ta === tb ? rank(a) - rank(b) : tb.localeCompare(ta);
  });
  return names[0] ?? null;
}

async function checkRemote(
  s: Session,
  o: {
    samplePercent: number;
    sampleMin: number;
    everyObject: boolean;
    wikiRecorded?: boolean;
    /** L-1 (issue #347): false when there never was a store, so none on Drive is no finding. Default true. */
    storeExpected?: boolean;
  },
): Promise<RemoteCheck> {
  const findings: Finding[] = [];
  // BACKUP-1 (issue #321): the wiki first (it holds all the canon), and checked whatever the snapshot store's state:
  // W7b will remove that store.
  const wiki = await checkRemoteWiki(s, o);
  findings.push(...wiki.findings);
  const store = await checkRemoteStore(s, o);
  findings.push(...store.findings);
  // The newest database copy, through SQLite's own check.
  const db = await newestDatabase(s);
  let bytes = wiki.bytes + store.bytes;
  let dbResult: string | null = null;
  if (!db)
    findings.push({ kind: 'database_missing', path: 'database/', detail: 'no database copy on Drive' });
  else {
    const gz = join(s.tmp, db);
    const r = await s.rc(['copyto', `${CRYPT_REMOTE}:database/${db}`, gz, ...s.common]);
    bytes += r.stats?.bytes ?? 0;
    const c =
      r.code === 0
        ? await checkDatabaseCopy(gz, join(s.tmp, 'check.db'))
        : { ok: false, detail: 'could not be downloaded' };
    await rm(gz, { force: true });
    await rm(join(s.tmp, 'check.db'), { force: true });
    dbResult = c.ok ? `${db}: ok` : `${db}: ${c.detail}`;
    if (!c.ok) findings.push({ kind: 'database_bad', path: `database/${db}`, detail: c.detail });
    // BACKUP-1: the wiki's copy as fresh as the bridge's: more than a day older is a finding, saying both dates.
    const wikiAt = wiki.name ? copyTime(wiki.name, WIKI_COPY) : null;
    const bridgeAt = copyTime(db, DB_COPY);
    if (wiki.name && wikiAt !== null && bridgeAt !== null && bridgeAt - wikiAt > 86_400_000)
      findings.push({
        kind: 'database_missing',
        path: `database/${wiki.name}`,
        detail: `the wiki’s newest copy is from ${fmtCopyTime(wikiAt)}, more than a day older than the bridge’s newest (${db}, from ${fmtCopyTime(bridgeAt)}): the wiki’s copies have stopped`,
      });
  }
  return {
    findings,
    downloaded: store.downloaded + (db ? 1 : 0) + wiki.downloaded,
    bytes,
    counts: {
      ...wiki.counts,
      storeOnDrive: store.present ? 'yes' : o.storeExpected === false ? 'none made' : 'no',
      objectsOnDrive: store.objects,
      manifests: store.manifests,
      piecesNamed: store.referenced,
      sampled: store.sampled,
      sampleChecked: store.checked,
      database: dbResult,
    },
  };
}

/** The snapshot store's part of the verify: every manifest read and its pieces present, a sample re-hashed. */
async function checkRemoteStore(
  s: Session,
  o: { samplePercent: number; sampleMin: number; everyObject: boolean; storeExpected?: boolean },
): Promise<{
  findings: Finding[];
  present: boolean;
  objects: number;
  manifests: number;
  referenced: number;
  sampled: number;
  checked: number;
  downloaded: number;
  bytes: number;
}> {
  const findings: Finding[] = [];
  const list = await s.rc(['lsjson', '-R', '--files-only', `${CRYPT_REMOTE}:store`, ...s.common]);
  if (list.code === 3) {
    return {
      findings:
        o.storeExpected === false
          ? []
          : [
              {
                kind: 'store_missing',
                path: 'store/',
                detail: 'there is no copy of the store in this folder',
              },
            ],
      present: false,
      objects: 0,
      manifests: 0,
      referenced: 0,
      sampled: 0,
      checked: 0,
      downloaded: 0,
      bytes: 0,
    };
  }
  if (list.code !== 0) throw new Error(`rclone could not list the store (exit ${list.code ?? list.signal}).`);
  const entries = (JSON.parse(list.stdout || '[]') as { Path: string; Size: number }[]).filter(
    (e) => typeof e.Path === 'string',
  );
  const objects = new Map<string, string>(); // sha → path
  const manifests: string[] = [];
  for (const e of entries) {
    const m = OBJECT_PATH.exec(e.Path);
    if (m && m[1] === m[2]!.slice(0, 2)) objects.set(m[2]!, e.Path);
    else if (MANIFEST_PATH.test(e.Path)) manifests.push(e.Path);
  }
  const all = [...objects.values()];
  const sample = pickRandom(all, sampleSize(all.length, o));
  const listFile = join(s.tmp, 'files-from.txt');
  await writeFile(listFile, `${[...manifests, ...sample].join('\n')}\n`, { mode: 0o600 });
  const into = join(s.tmp, 'sample');
  await mkdir(into, { mode: 0o700 });
  const dl = await s.rc(['copy', `${CRYPT_REMOTE}:store`, into, '--files-from', listFile, ...s.common]);
  // Whatever arrived is checked; a piece that did not arrive is a finding below.
  const bytes = dl.stats?.bytes ?? 0;
  let referenced = 0;
  const referencedSet = new Set<string>();
  for (const mp of manifests) {
    let man: Manifest;
    try {
      man = JSON.parse(gunzipSync(await readFile(join(into, mp))).toString('utf8')) as Manifest;
      if (!Array.isArray(man.pages)) throw new Error('not a manifest');
    } catch (e) {
      findings.push({ kind: 'manifest_unreadable', path: `store/${mp}`, detail: shortErr(e) });
      continue;
    }
    for (const p of manifestPieces(man)) {
      if (!p.sha256) continue;
      referenced++;
      if (referencedSet.has(p.sha256)) continue;
      referencedSet.add(p.sha256);
      if (!objects.has(p.sha256)) {
        findings.push({
          kind: 'missing',
          path: `store/objects/${p.sha256.slice(0, 2)}/${p.sha256}.gz`,
          detail: `named by ${mp.split('/').pop()} (${p.piece}${p.pageId !== '*' ? ` of page ${p.pageId}` : ''}) but not on Drive`,
        });
      }
    }
  }
  let checked = 0;
  for (const op of sample) {
    const sha = OBJECT_PATH.exec(op)![2]!;
    try {
      const raw = gunzipSync(await readFile(join(into, op)));
      const got = createHash('sha256').update(raw).digest('hex');
      if (got !== sha)
        findings.push({
          kind: 'corrupt',
          path: `store/${op}`,
          detail: `decrypts and unpacks, but hashes to ${got.slice(0, 16)}…`,
        });
      checked++;
    } catch (e) {
      findings.push({
        kind: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'corrupt',
        path: `store/${op}`,
        detail:
          (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'listed but could not be downloaded' : shortErr(e),
      });
    }
  }
  await rm(into, { recursive: true, force: true });
  return {
    findings,
    present: true,
    objects: objects.size,
    manifests: manifests.length,
    referenced,
    sampled: sample.length,
    checked,
    downloaded: manifests.length + checked,
    bytes,
  };
}

/** How many of `n` to sample: the percentage, at least the minimum, at most all (every one when asked). */
function sampleSize(
  n: number,
  o: { samplePercent: number; sampleMin: number; everyObject: boolean },
): number {
  return o.everyObject ? n : Math.min(n, Math.max(o.sampleMin, Math.ceil((n * o.samplePercent) / 100)));
}

/**
 * BACKUP-1 (issue #321): the wiki's part of the verify, when this installation has a wiki (bridge.db's record, or Drive
 * holds a wiki copy or `wiki-images/`). Its newest database copy downloaded, unpacked (as a stream) and checked as the
 * restore checks it (integrity_check, the wiki's application_id); `wiki-images/` listed, and every image the copy
 * refers to there, apart from those deleted for good on purpose (the list on Drive, `deleted-images.json`); and a sample
 * of those images (the same percentage and minimum as the store's, counted on their own) downloaded and re-hashed.
 */
async function checkRemoteWiki(
  s: Session,
  o: { samplePercent: number; sampleMin: number; everyObject: boolean; wikiRecorded?: boolean },
): Promise<{
  findings: Finding[];
  name: string | null;
  downloaded: number;
  bytes: number;
  counts: Record<string, number | string | null>;
}> {
  const findings: Finding[] = [];
  const name = await newestDatabase(s, WIKI_COPY);
  const listed = await s.rc(['lsjson', '-R', '--files-only', `${CRYPT_REMOTE}:wiki-images`, ...s.common]);
  const onDrive = new Set<string>();
  let hasList = false;
  if (listed.code === 0) {
    let entries: { Path?: unknown }[] = [];
    try {
      entries = JSON.parse(listed.stdout || '[]') as typeof entries;
    } catch {
      entries = [];
    }
    for (const e of entries) {
      if (typeof e.Path !== 'string') continue;
      if (e.Path === DELETED_LIST) hasList = true;
      if (WIKI_IMAGE_PATH.test(e.Path)) onDrive.add(e.Path);
    }
  } else if (listed.code !== 3)
    throw new Error(`rclone could not list the wiki's images (exit ${listed.code ?? listed.signal}).`);
  const hasWiki = o.wikiRecorded === true || name !== null || onDrive.size > 0 || hasList;
  if (!hasWiki) return { findings, name: null, downloaded: 0, bytes: 0, counts: { wiki: null } };
  const counts: Record<string, number | string | null> = {
    wiki: 'checked',
    wikiDatabase: null,
    wikiCopyAt: name
      ? (() => {
          const t = copyTime(name, WIKI_COPY);
          return t === null ? null : new Date(t).toISOString();
        })()
      : null,
    wikiImagesOnDrive: onDrive.size,
    wikiImagesReferenced: null,
    wikiImagesSampled: 0,
    wikiImagesChecked: 0,
    wikiImagesPassedOver: 0,
  };
  if (!name) {
    findings.push({
      kind: 'database_missing',
      path: 'database/wiki-*',
      detail: 'no copy of the wiki’s database on Drive',
    });
    counts.wikiDatabase = 'none';
    return { findings, name, downloaded: 0, bytes: 0, counts };
  }
  const dir = join(s.tmp, 'wiki');
  await mkdir(dir, { mode: 0o700 });
  let bytes = 0;
  let downloaded = 0;
  try {
    const gz = join(dir, name);
    const r = await s.rc(['copyto', `${CRYPT_REMOTE}:database/${name}`, gz, ...s.common]);
    bytes += r.stats?.bytes ?? 0;
    if (r.code !== 0) {
      findings.push({ kind: 'database_bad', path: `database/${name}`, detail: 'could not be downloaded' });
      counts.wikiDatabase = `${name}: could not be downloaded`;
      return { findings, name, downloaded, bytes, counts };
    }
    downloaded++;
    const opened = await openWikiCopy(gz, join(dir, 'wiki.db'));
    await rm(gz, { force: true });
    if (!opened.ok) {
      findings.push({ kind: 'database_bad', path: `database/${name}`, detail: opened.detail });
      counts.wikiDatabase = `${name}: ${opened.detail}`;
      return { findings, name, downloaded, bytes, counts };
    }
    counts.wikiDatabase = `${name}: ok`;
    let refs: string[];
    try {
      refs = referencedImages(opened.db);
    } finally {
      opened.db.close();
    }
    // The list of images deleted for good, as a restore from Drive would read it.
    let deleted = new Map<string, DeletedEntry>();
    if (hasList) {
      const l = await s.rc([
        'copyto',
        `${CRYPT_REMOTE}:wiki-images/${DELETED_LIST}`,
        join(dir, DELETED_LIST),
        ...s.common,
      ]);
      if (l.code === 0) deleted = readDeletedList(dir);
    }
    const c = classifyImages(refs, (sha) => onDrive.has(relativePathOf(sha)), deleted);
    counts.wikiImagesReferenced = refs.length;
    counts.wikiImagesPassedOver = c.passedOver;
    for (const sha of c.missing)
      findings.push({
        kind: 'missing',
        path: `wiki-images/${relativePathOf(sha)}`,
        detail: `an image the wiki’s copy ${name} refers to, not on Drive`,
      });
    const sample = pickRandom(c.present, sampleSize(c.present.length, o));
    counts.wikiImagesSampled = sample.length;
    if (sample.length) {
      const listFile = join(dir, 'images-from.txt');
      await writeFile(listFile, `${sample.map(relativePathOf).join('\n')}\n`, { mode: 0o600 });
      const into = join(dir, 'images');
      await mkdir(into, { mode: 0o700 });
      const dl = await s.rc([
        'copy',
        `${CRYPT_REMOTE}:wiki-images`,
        into,
        '--files-from',
        listFile,
        ...s.common,
      ]);
      bytes += dl.stats?.bytes ?? 0;
      let checked = 0;
      for (const sha of sample) {
        const rel = relativePathOf(sha);
        try {
          const got = createHash('sha256')
            .update(await readFile(join(into, rel)))
            .digest('hex');
          checked++;
          if (got !== sha)
            findings.push({
              kind: 'corrupt',
              path: `wiki-images/${rel}`,
              detail: `decrypts, but hashes to ${got.slice(0, 16)}…`,
            });
        } catch (e) {
          const gone = (e as NodeJS.ErrnoException).code === 'ENOENT';
          findings.push({
            kind: gone ? 'missing' : 'corrupt',
            path: `wiki-images/${rel}`,
            detail: gone ? 'listed but could not be downloaded' : shortErr(e),
          });
        }
      }
      counts.wikiImagesChecked = checked;
      downloaded += checked;
    }
    return { findings, name, downloaded, bytes, counts };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The time in a database copy's name (`…-20261113T041500Z.db.gz`), or null. */
function copyTime(name: string, pattern: RegExp): number | null {
  const m = pattern.exec(name);
  if (!m) return null;
  const t = m[2]!;
  const at = Date.parse(
    `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(9, 11)}:${t.slice(11, 13)}:${t.slice(13, 15)}Z`,
  );
  return Number.isFinite(at) ? at : null;
}

/** A copy's time in words (24 December 2026, 04:15 UTC). */
function fmtCopyTime(at: number): string {
  const d = new Date(at);
  const date = d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `${date}, ${d.toISOString().slice(11, 16)} UTC`;
}

/** Every object under `dir/objects` re-hashed against its name, and every manifest's pieces present. */
async function checkLocalStore(
  dir: string,
  progress?: (what: string, done: number, total: number) => void,
): Promise<{ findings: Finding[]; objects: number; manifests: number; referenced: number }> {
  const findings: Finding[] = [];
  const have = new Set<string>();
  let objects = 0;
  const objectFiles = (await walk(join(dir, 'objects'))).filter((rel) => OBJECT_PATH.test(`objects/${rel}`));
  progress?.('objects', 0, objectFiles.length);
  for (const rel of objectFiles) {
    const p = `objects/${rel}`;
    const m = OBJECT_PATH.exec(p)!;
    objects++;
    progress?.('objects', objects, objectFiles.length);
    try {
      const got = createHash('sha256')
        .update(gunzipSync(await readFile(join(dir, p))))
        .digest('hex');
      if (got === m[2]) have.add(m[2]);
      else findings.push({ kind: 'corrupt', path: p, detail: `hashes to ${got.slice(0, 16)}…` });
    } catch (e) {
      findings.push({ kind: 'corrupt', path: p, detail: shortErr(e) });
    }
  }
  let manifests = 0;
  let referenced = 0;
  const manifestFiles = (await walk(join(dir, 'manifests'))).filter((rel) => rel.endsWith('.json.gz'));
  progress?.('manifests', 0, manifestFiles.length);
  for (const rel of manifestFiles) {
    manifests++;
    progress?.('manifests', manifests, manifestFiles.length);
    try {
      const man = JSON.parse(
        gunzipSync(await readFile(join(dir, 'manifests', rel))).toString('utf8'),
      ) as Manifest;
      for (const p of manifestPieces(man)) {
        if (!p.sha256) continue;
        referenced++;
        if (!have.has(p.sha256) && !findings.some((f) => f.path?.includes(p.sha256!)))
          findings.push({
            kind: 'missing',
            path: `objects/${p.sha256.slice(0, 2)}/${p.sha256}.gz`,
            detail: `named by ${rel}`,
          });
      }
    } catch (e) {
      findings.push({ kind: 'manifest_unreadable', path: `manifests/${rel}`, detail: shortErr(e) });
    }
  }
  if (!(await exists(join(dir, 'STORE.json'))))
    findings.push({ kind: 'store_missing', path: 'STORE.json', detail: 'the store marker was not pulled' });
  return { findings, objects, manifests, referenced };
}

/**
 * Unpacks a `.db.gz` copy to `out` as a stream (BACKUP-1: the verify runs under the off-site unit's 768 MB limit, and
 * the live wiki unpacks to more than 400 MB, so never whole in memory).
 */
async function unpackTo(gz: string, out: string): Promise<void> {
  await pipeline(createReadStream(gz), createGunzip(), createWriteStream(out, { mode: 0o600 }));
}

/** Unpacks a `.db.gz` copy to `out` and runs SQLite's integrity_check; also checks it is a bridge database. */
async function checkDatabaseCopy(gz: string, out: string): Promise<{ ok: boolean; detail: string }> {
  try {
    await unpackTo(gz, out);
  } catch (e) {
    return { ok: false, detail: `does not unpack: ${shortErr(e)}` };
  }
  let db: Database.Database | undefined;
  try {
    db = new Database(out, { readonly: true, fileMustExist: true });
    const r = db.pragma('integrity_check', { simple: true });
    if (r !== 'ok') return { ok: false, detail: `integrity_check: ${String(r).slice(0, 200)}` };
    const n = db
      .prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'schema_migrations'")
      .get() as { n: number };
    if (n.n !== 1) return { ok: false, detail: 'not a bridge database (no schema_migrations table)' };
    return { ok: true, detail: 'ok' };
  } catch (e) {
    return { ok: false, detail: `SQLite cannot open it: ${shortErr(e)}` };
  } finally {
    db?.close();
  }
}

/**
 * W2b (ADR 0108), shared by the restore and (BACKUP-1) the verify: the wiki's database copy unpacked to `out` and
 * checked (integrity_check, the wiki's application_id). On success the caller has the database open, read-only, and
 * closes it.
 */
async function openWikiCopy(
  gz: string,
  out: string,
): Promise<{ ok: true; db: Database.Database } | { ok: false; detail: string }> {
  try {
    await unpackTo(gz, out);
  } catch (e) {
    return { ok: false, detail: `does not unpack: ${shortErr(e)}` };
  }
  let db: Database.Database | undefined;
  try {
    db = new Database(out, { readonly: true, fileMustExist: true });
    const r = db.pragma('integrity_check', { simple: true });
    if (r !== 'ok') {
      db.close();
      return { ok: false, detail: `integrity_check: ${String(r).slice(0, 200)}` };
    }
    if (db.pragma('application_id', { simple: true }) !== WIKI_APPLICATION_ID) {
      db.close();
      return { ok: false, detail: 'not the wiki’s database' };
    }
    return { ok: true, db };
  } catch (e) {
    db?.close();
    return { ok: false, detail: `SQLite cannot open it: ${shortErr(e)}` };
  }
}

/**
 * W2b (ADR 0108): the wiki's database copy unpacked and checked (integrity_check, the wiki's application_id), then every
 * image it refers to checked in the pulled image directory (present, and hashing to its name).
 */
async function checkWikiCopy(
  gz: string,
  out: string,
  imageDir: string,
): Promise<{ findings: Finding[]; line: string }> {
  const bad = (detail: string) => ({
    findings: [{ kind: 'database_bad' as const, path: gz.split('/').pop() ?? gz, detail }],
    line: `FAILED its check (${detail})`,
  });
  const opened = await openWikiCopy(gz, out);
  if (!opened.ok) return bad(opened.detail);
  const db = opened.db;
  try {
    const c = checkImageDir(db, imageDir);
    const findings: Finding[] = [
      ...c.missing.map((p) => ({
        kind: 'missing' as const,
        path: `wiki-images/${p}`,
        detail: 'an image the wiki refers to',
      })),
      ...c.corrupt.map((p) => ({
        kind: 'corrupt' as const,
        path: `wiki-images/${p}`,
        detail: 'does not hash to its name',
      })),
    ];
    return {
      findings,
      line: `integrity_check ok, unpacked to wiki.db; ${c.referenced} referenced image${c.referenced === 1 ? '' : 's'}: ${c.missing.length} missing, ${c.corrupt.length} corrupt${c.passedOver ? `; ${c.passedOver} deleted for good on purpose passed over` : ''}`,
    };
  } catch (e) {
    return bad(`SQLite cannot read it: ${shortErr(e)}`);
  } finally {
    db.close();
  }
}

// ================================================================================================ helpers

/** OPS1: a count with thousands separators (26,974). */
function fmtCount(n: number): string {
  return n.toLocaleString('en-GB');
}

/** OPS1: bytes in plain units (396.9 MB). */
function fmtSize(n: number): string {
  if (n < 1000) return `${n} bytes`;
  const units = ['kB', 'MB', 'GB', 'TB'];
  let v = n;
  let u = -1;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u++;
  }
  return `${v.toFixed(1)} ${units[u]}`;
}

/** OPS1: a duration in plain words (1 h 32 min, 4 min 10 s, 12 s). */
function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${s % 60} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** OPS1: one of rclone's stats lines as words: files and bytes done, of the total where rclone gives it. */
export function progressText(p: RcloneProgress, elapsedMs: number): string {
  const of = (done: string, total: number | null, fmt: (n: number) => string) =>
    total !== null && total > 0 ? `${done} of ${fmt(total)}` : done;
  const parts = [
    `${of(fmtCount(p.files), p.totalFiles, fmtCount)} files`,
    of(fmtSize(p.bytes), p.totalBytes, fmtSize),
  ];
  if (p.checks > 0) parts.push(`${of(fmtCount(p.checks), p.totalChecks, fmtCount)} checked`);
  parts.push(`${fmtElapsed(p.elapsed !== null ? p.elapsed * 1000 : elapsedMs)} so far`);
  if (p.eta !== null && p.eta > 0) parts.push(`about ${fmtElapsed(p.eta * 1000)} to go`);
  return parts.join(', ');
}

function triggerOf(r: OffsiteRequest): RunTrigger {
  return r.trigger === 'after_full' ? 'after_full' : 'request';
}

function stepOf(name: string, r: RcloneResult): StepRecord {
  return {
    name,
    code: r.code,
    bytes: r.stats?.bytes ?? 0,
    files: r.stats?.files ?? 0,
    errors: r.stats?.errors ?? (r.code === 0 ? 0 : 1),
    ms: r.ms,
  };
}

function sumSteps(steps: readonly StepRecord[]): { bytes: number; files: number; errors: number } {
  return steps.reduce(
    (a, s) => ({ bytes: a.bytes + s.bytes, files: a.files + s.files, errors: a.errors + s.errors }),
    {
      bytes: 0,
      files: 0,
      errors: 0,
    },
  );
}

function summarise(c: RemoteCheck): string {
  const k = c.counts;
  // BACKUP-1 (issue #321): the wiki first: its database copy and date, its images on Drive, how many were sampled.
  const wiki =
    k.wiki === 'checked'
      ? `wiki: database ${k.wikiDatabase ?? 'none'}${k.wikiCopyAt ? ` (taken ${fmtCopyTime(Date.parse(String(k.wikiCopyAt)))})` : ''}, ${k.wikiImagesOnDrive ?? 0} images on Drive${k.wikiImagesReferenced !== null && k.wikiImagesReferenced !== undefined ? ` (${k.wikiImagesReferenced} referenced${k.wikiImagesPassedOver ? `, ${k.wikiImagesPassedOver} deleted for good passed over` : ''})` : ''}, ${k.wikiImagesChecked ?? 0} of ${k.wikiImagesSampled ?? 0} sampled re-hashed; `
      : '';
  const store =
    k.storeOnDrive === 'none made'
      ? 'no snapshot store (none was ever made)'
      : k.storeOnDrive === 'no'
        ? 'no snapshot store on Drive'
        : `${k.objectsOnDrive ?? 0} objects and ${k.manifests ?? 0} manifests on Drive; ${k.piecesNamed ?? 0} pieces named, ${k.sampleChecked ?? 0} of ${k.sampled ?? 0} sampled objects re-hashed`;
  const head = `${wiki}${store}; database ${k.database ?? 'none'}`;
  if (c.findings.length === 0) return `All good: ${head}.`;
  const by = new Map<string, number>();
  for (const f of c.findings) by.set(f.kind, (by.get(f.kind) ?? 0) + 1);
  return `${c.findings.length} problem(s) (${[...by].map(([kk, n]) => `${n} ${kk}`).join(', ')}): ${head}.`;
}

function pickRandom<T>(items: readonly T[], n: number): T[] {
  if (n >= items.length) return [...items];
  const a = [...items];
  for (let i = 0; i < n; i++) {
    const j = i + (randomBytes(4).readUInt32BE(0) % (a.length - i));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a.slice(0, n);
}

function shortErr(e: unknown): string {
  return redactSecrets(e instanceof Error ? e.message : String(e)).slice(0, 200);
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function walk(dir: string, prefix = ''): Promise<string[]> {
  let names: Dirent[];
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const d of names) {
    const rel = prefix ? `${prefix}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...(await walk(join(dir, d.name), rel)));
    else if (d.isFile()) out.push(rel);
  }
  return out;
}

/**
 * L-1 (issue #347): the local snapshot store's state. `present`: STORE.json and at least one manifest. `empty`:
 * STORE.json with no manifest. `incomplete`: objects or manifests without STORE.json. `none`: nothing at all (a new
 * installation, since W7a nothing makes a store).
 */
async function localStore(dir: string): Promise<'present' | 'empty' | 'incomplete' | 'none'> {
  const manifests = await countFiles(join(dir, 'manifests'));
  if (await exists(join(dir, 'STORE.json'))) return manifests > 0 ? 'present' : 'empty';
  return manifests > 0 || (await countFiles(join(dir, 'objects'))) > 0 ? 'incomplete' : 'none';
}

/** L-2 (issue #381): said once when a full restore leaves out a store that was never copied. */
const NO_STORE_RESTORE =
  'The copy holds no snapshot store (none was made on the server it came from), so the store was not pulled; everything else was.';

/** L-2: the stop for a store that a copy (`by`) sent to the folder and Drive no longer holds. */
function storeLostMessage(by: string): string {
  return `The Drive folder has no snapshot store (store/STORE.json), but ${by} sent one there. Stopping, so a lost store is not passed over: check the folder (--folder, offsite.sh generations) or restore with --wiki-only.`;
}

/**
 * L-2 follow-up (issue #381): the id of a successful copy into the folder at `path` that sent the store's marker, as
 * recorded in another bridge database (the copy a restore pulled), or null. Opened read-only; a database without the
 * off-site tables records none.
 */
function storeSentIn(dbPath: string, path: string): number | null {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const rows = db
      .prepare(
        "SELECT id, detail_json FROM offsite_runs WHERE kind = 'copy' AND state = 'succeeded' AND folder = ? ORDER BY id DESC",
      )
      .all(path) as { id: number; detail_json: string | null }[];
    for (const r of rows) {
      try {
        const steps = (JSON.parse(r.detail_json ?? 'null') as { steps?: unknown } | null)?.steps;
        if (
          Array.isArray(steps) &&
          (steps as StepRecord[]).some((st) => st.name === 'store-marker' && st.code === 0)
        )
          return r.id;
      } catch {
        // a detail that cannot be read records no store
      }
    }
    return null;
  } catch (e) {
    if (/no such table/.test((e as Error).message)) return null;
    throw e;
  } finally {
    db.close();
  }
}

/**
 * L-2 follow-up: what Drive's `store/` holds. `marker`: `STORE.json`. `partial`: objects or manifests without it (a copy
 * of the store that never finished). `none`: nothing.
 */
async function remoteStoreState(s: Session): Promise<'marker' | 'partial' | 'none'> {
  if (await remoteStoreMarker(s)) return 'marker';
  const r = await s.rc(['lsjson', '-R', '--files-only', `${CRYPT_REMOTE}:store`, ...s.common]);
  if (r.code === 3) return 'none';
  if (r.code !== 0)
    throw new Error(
      `rclone could not list the store on Drive (exit ${r.code ?? r.signal}): ${r.logTail.slice(-2).join(' | ')}`,
    );
  try {
    return (JSON.parse(r.stdout || '[]') as unknown[]).length > 0 ? 'partial' : 'none';
  } catch {
    throw new Error('rclone listed the store on Drive in a form that could not be read.');
  }
}

/** L-1: whether the Drive folder holds the store's marker, `store/STORE.json` (an earlier run copied a store there). */
async function remoteStoreMarker(s: Session): Promise<boolean> {
  const r = await s.rc(['lsjson', '--files-only', '--max-depth', '1', `${CRYPT_REMOTE}:store`, ...s.common]);
  if (r.code === 3) return false; // no store/ at all
  if (r.code !== 0)
    throw new Error(
      `rclone could not list the store on Drive (exit ${r.code ?? r.signal}): ${r.logTail.slice(-2).join(' | ')}`,
    );
  try {
    return (JSON.parse(r.stdout || '[]') as { Name?: unknown }[]).some((e) => e.Name === 'STORE.json');
  } catch {
    throw new Error('rclone listed the store on Drive in a form that could not be read.');
  }
}

async function countFiles(dir: string): Promise<number> {
  return (await walk(dir)).length;
}

async function chmodTree(dir: string): Promise<void> {
  for (const rel of await walk(dir)) await chmod(join(dir, rel), 0o600).catch(() => undefined);
}

/**
 * Whether a process is still there (OPS3, ADR 0115: the shared liveness helper, so a zombie or another user's process
 * is gone, and a frozen one is still there: it may still use what it holds).
 */
export function pidAlive(pid: number): boolean {
  return pid === process.pid || isPresent(inspectProcess(pid));
}

/** OPS4 (ADR 0137): the LegendKeeper-era archive's file name (as the once-only command wrote it), as rclone matches it. */
export const LK_ARCHIVE_PATTERN = 'lk-archive-*.db.gz';

/** Whether the backup directory holds a LegendKeeper-era archive to send. */
async function hasLkArchive(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).some((n) => /^lk-archive-.+\.db\.gz$/.test(n));
  } catch {
    return false;
  }
}

/** The time an entry of the deleted list was deleted, or null when its date does not read. */
function listedAt(e: DeletedEntry): number | null {
  const t = Date.parse(e.deletedAt);
  return Number.isFinite(t) ? t : null;
}
