/**
 * OPS5 (ADR 0148): the feedback log's export on Google Drive, for build sessions: what the bridge and the off-site runner
 * share. The bridge renders the wiki's feedback log to one Markdown file in its state directory (src/wiki/feedback-
 * export.ts); the runner (runner.ts) uploads it with `rclone copyto` through the plain drive remote, to a top-level Drive
 * folder of its own, never inside the encrypted copy's folder. One row of the bridge's database (`feedback_export`,
 * migration 5890) says what each side last did; nothing in it, or in the file, is a secret.
 *
 * The settings (FEEDBACK_DRIVE_EXPORT, FEEDBACK_DRIVE_FOLDER) are ordinary registry settings: the bridge reads them live,
 * and the runner reads them at each start the way the bridge would, the env file with the Settings page's values on top.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Db } from '../db/open.js';
import { envWithOverrides, readConfigOverrides } from '../config/live.js';
import { loadToolsConfig } from '../config/tools.js';

/** The file's name, here and on Drive. */
export const FEEDBACK_EXPORT_FILE = 'LK-Bridge feedback log.md';
export const DEFAULT_FEEDBACK_FOLDER = 'LK-Bridge feedback';

/** `<directory of the database>/feedback/LK-Bridge feedback log.md`. */
export function feedbackExportPath(dbPath: string): string {
  return join(dirname(dbPath), 'feedback', FEEDBACK_EXPORT_FILE);
}

/** The Drive address of a file, by its id. */
export function driveLink(fileId: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
}

/** The SHA-256 of a file's bytes, or null when it is not there. */
export async function fileFingerprint(path: string): Promise<string | null> {
  try {
    return createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  } catch {
    return null;
  }
}

export interface FeedbackExportSettings {
  readonly enabled: boolean;
  readonly folder: string;
}

/**
 * The two settings as the runner sees them: the env file, with the Settings page's values on top (the bridge's own
 * precedence). A value that does not load gives the default, so a bad value never stops the backup.
 */
export function feedbackExportSettings(
  env: Readonly<Record<string, string | undefined>>,
  db: Pick<Db, 'prepare'>,
): FeedbackExportSettings {
  const pick = (e: Readonly<Record<string, string | undefined>>) => {
    const t = loadToolsConfig({
      FEEDBACK_DRIVE_EXPORT: e.FEEDBACK_DRIVE_EXPORT,
      FEEDBACK_DRIVE_FOLDER: e.FEEDBACK_DRIVE_FOLDER,
    });
    return {
      enabled: t.feedbackDriveExport ?? true,
      folder: t.feedbackDriveFolder ?? DEFAULT_FEEDBACK_FOLDER,
    };
  };
  try {
    return pick(envWithOverrides(env, readConfigOverrides(db).values));
  } catch {
    try {
      return pick(env);
    } catch {
      return { enabled: true, folder: DEFAULT_FEEDBACK_FOLDER };
    }
  }
}

/**
 * Why the export may not go to a folder, or null. The export lives in a top-level folder of its own: never the encrypted
 * copy's folder, inside it or above it, so no sync, purge or verify of the copy can see it or remove it.
 */
export function feedbackFolderProblem(feedbackFolder: string, backupFolder: string): string | null {
  const top = backupFolder.split('/')[0]!.trim();
  if (feedbackFolder.includes('/'))
    return `"${feedbackFolder}" is not a single top-level folder name: FEEDBACK_DRIVE_FOLDER is one folder at the top of Drive.`;
  if (feedbackFolder.trim().toLowerCase() === top.toLowerCase())
    return `The feedback folder "${feedbackFolder}" is the off-site copy’s own folder ("${backupFolder}"): choose another name (FEEDBACK_DRIVE_FOLDER on the Settings page).`;
  return null;
}

export interface FeedbackExportState {
  readonly writtenAt: number | null;
  readonly writtenFingerprint: string | null;
  readonly writtenOpen: number | null;
  readonly writtenClosed: number | null;
  readonly attemptedAt: number | null;
  readonly uploadedAt: number | null;
  readonly uploadedFingerprint: string | null;
  readonly driveFolder: string | null;
  readonly driveFileId: string | null;
  readonly driveLink: string | null;
  readonly error: string | null;
  readonly errorAt: number | null;
}

const EMPTY: FeedbackExportState = {
  writtenAt: null,
  writtenFingerprint: null,
  writtenOpen: null,
  writtenClosed: null,
  attemptedAt: null,
  uploadedAt: null,
  uploadedFingerprint: null,
  driveFolder: null,
  driveFileId: null,
  driveLink: null,
  error: null,
  errorAt: null,
};

/** The `feedback_export` row (migration 5890): each write one short statement, as both processes share the file. */
export class FeedbackExportDb {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  state(): FeedbackExportState {
    const r = this.db
      .prepare<[], Record<string, string | number | null>>(
        'SELECT written_at AS writtenAt, written_fingerprint AS writtenFingerprint, written_open AS writtenOpen, written_closed AS writtenClosed, attempted_at AS attemptedAt, uploaded_at AS uploadedAt, uploaded_fingerprint AS uploadedFingerprint, drive_folder AS driveFolder, drive_file_id AS driveFileId, drive_link AS driveLink, error, error_at AS errorAt FROM feedback_export WHERE id = 1',
      )
      .get();
    return r ? { ...EMPTY, ...r } : EMPTY;
  }

  /** The bridge: the file was written. */
  written(o: { fingerprint: string; open: number; closed: number }): void {
    const t = this.now();
    this.db
      .prepare(
        'UPDATE feedback_export SET written_at = ?, written_fingerprint = ?, written_open = ?, written_closed = ?, updated_at = ? WHERE id = 1',
      )
      .run(t, o.fingerprint, o.open, o.closed, t);
  }

  /** The runner: an upload went through. Clears the last error. */
  uploaded(o: { fingerprint: string; folder: string; fileId: string | null }): void {
    const t = this.now();
    this.db
      .prepare(
        'UPDATE feedback_export SET attempted_at = ?, uploaded_at = ?, uploaded_fingerprint = ?, drive_folder = ?, drive_file_id = ?, drive_link = ?, error = NULL, error_at = NULL, updated_at = ? WHERE id = 1',
      )
      .run(t, t, o.fingerprint, o.folder, o.fileId, o.fileId ? driveLink(o.fileId) : null, t);
  }

  /** The runner: an upload failed (the reason in plain words, never a secret). The last good upload is kept. */
  failed(error: string): void {
    const t = this.now();
    this.db
      .prepare(
        'UPDATE feedback_export SET attempted_at = ?, error = ?, error_at = ?, updated_at = ? WHERE id = 1',
      )
      .run(t, error.slice(0, 1000), t, t);
  }
}
