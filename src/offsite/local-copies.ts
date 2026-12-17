/**
 * The database copies on the server (`deploy/backup.sh`): `nightly-*`, `pre-deploy-*` and `offsite-*.db.gz` in the
 * backup directory (BACKUP_DIR, a bootstrap setting since R4 A6-01; unset: `backups/` next to the database, as
 * backup.sh's own), newest first, with their size and age.
 *
 * W7a.2 (ADR 0145) moved this here from the snapshot service when the Snapshots page went: the Off-site copy page shows
 * the list now (`GET /api/admin/offsite/backups`), with the warning when the newest nightly copy is over 36 hours old.
 */
import { readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface LocalCopy {
  readonly name: string;
  /** `nightly`, `pre-deploy` or `offsite`, from the file's name. */
  readonly label: string;
  readonly size: number;
  /** When it was taken, from the file's name (its modification time if the name's time does not parse). */
  readonly at: number;
}

export interface LocalCopies {
  readonly dir: string;
  readonly files: readonly LocalCopy[];
  /** Why the directory could not be read ("no backup directory yet" when it does not exist). */
  readonly error?: string;
}

/** The directory the copies are in: the setting, else `backups/` next to the database. */
export function localCopiesDir(backupDir: string | null | undefined, dbPath: string): string {
  return backupDir ?? join(dirname(dbPath), 'backups');
}

const COPY = /^(nightly|pre-deploy|offsite)-(\d{8}T\d{6}Z)\.db\.gz$/;

export async function listLocalCopies(dir: string): Promise<LocalCopies> {
  try {
    const files: LocalCopy[] = [];
    for (const f of await readdir(dir)) {
      const m = COPY.exec(f);
      if (!m) continue;
      const st = await stat(join(dir, f));
      const t = m[2]!;
      const at = Date.parse(
        `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(9, 11)}:${t.slice(11, 13)}:${t.slice(13, 15)}Z`,
      );
      files.push({ name: f, label: m[1]!, size: st.size, at: Number.isFinite(at) ? at : st.mtimeMs });
    }
    files.sort((a, b) => b.at - a.at);
    return { dir, files };
  } catch (e) {
    return {
      dir,
      files: [],
      error:
        (e as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'no backup directory yet'
          : String((e as Error).message),
    };
  }
}
