/**
 * OPS4 (ADR 0137, part 5): what the bridge knows of the LegendKeeper-era archive (made once in
 * December 2026 by a command since removed, LEFT-1): its record (migration 5800), whether a job, proposal or journal entry went into it, and the
 * sentences the dashboard, bridge_info and the readers of something that has gone use. Read-only, and safe on a
 * database without migration 5800 (no record: nothing was archived).
 */
import type { Db } from './open.js';
import { prepared } from './statements.js';

/** What a row of `lk_archive_ids` is. */
export type ArchivedKind =
  | 'job'
  | 'artifact'
  | 'proposal'
  | 'journal'
  | 'snapshot'
  | 'snapshot_run'
  | 'appraisal_run'
  | 'audit_run'
  | 'audit_finding';

export interface LkArchiveRecord {
  /** The compressed file's name (lk-archive-<date>.db.gz), and its full path on the server. */
  readonly file: string;
  readonly path: string;
  /** The switch-over: jobs that finished before it went into the archive. */
  readonly cutoff: number;
  /** When the archive was made: "history before <this date> is archived". */
  readonly createdAt: number;
  readonly state: 'written' | 'deleting' | 'done';
  readonly finishedAt: number | null;
  readonly counts: Readonly<Record<string, number>>;
  /** The snapshots kept in bridge.db: the last full snapshot of each project. */
  readonly keptSnapshots: readonly string[];
}

interface Raw {
  file: string;
  path: string;
  cutoff: number;
  created_at: number;
  state: LkArchiveRecord['state'];
  finished_at: number | null;
  counts: string;
  kept_snapshots: string;
}

function parse<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** The archive's record, or null when nothing was archived (or the database predates migration 5800). */
export function lkArchiveRecord(db: Db | null | undefined): LkArchiveRecord | null {
  if (!db) return null;
  try {
    const r = prepared(
      db,
      'SELECT file, path, cutoff, created_at, state, finished_at, counts, kept_snapshots FROM lk_archive WHERE id = 1',
    ).get() as Raw | undefined;
    if (!r) return null;
    return {
      file: r.file,
      path: r.path,
      cutoff: r.cutoff,
      createdAt: r.created_at,
      state: r.state,
      finishedAt: r.finished_at,
      counts: parse<Record<string, number>>(r.counts, {}),
      keptSnapshots: parse<string[]>(r.kept_snapshots, []),
    };
  } catch {
    return null;
  }
}

/**
 * Whose archived job, proposal or journal entry a reader may be told of: an agent passes its project and principal, so
 * another principal's (or another project's) still looks like one that never was. The owner passes nothing.
 */
export interface ArchivedScope {
  readonly projectId?: string | undefined;
  readonly principalId?: string | undefined;
}

/** The archive's record when `id` (of `kind`, within `scope`) went into it; null otherwise. */
export function archivedIn(
  db: Db | null | undefined,
  kind: ArchivedKind,
  id: string | number,
  scope: ArchivedScope = {},
): LkArchiveRecord | null {
  if (!db) return null;
  try {
    const hit = prepared(
      db,
      `SELECT 1 AS x FROM lk_archive_ids WHERE kind = ? AND id = ?
          AND (? IS NULL OR project_id = ?) AND (? IS NULL OR principal_id = ?)`,
    ).get(
      kind,
      String(id),
      scope.projectId ?? null,
      scope.projectId ?? null,
      scope.principalId ?? null,
      scope.principalId ?? null,
    );
    return hit ? lkArchiveRecord(db) : null;
  } catch {
    return null;
  }
}

/** A day as the dashboard gives it: "16 December 2026" (London). */
export function londonDate(at: number): string {
  return new Date(at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/London',
  });
}

/** The pages' and bridge_info's sentence: what is archived, before when, and where. */
export function lkHistoryNote(r: LkArchiveRecord): string {
  return (
    `LegendKeeper’s history before ${londonDate(r.createdAt)} is archived in ${r.file} (beside the backups): ` +
    'the jobs that finished before the switch-over with their steps and artefacts, the write journal, proposals, the ' +
    'appraisal and audit runs, and every snapshot but the last full one.'
  );
}

/** What a reader of something archived says instead of "not found". */
export function archivedSentence(r: LkArchiveRecord, what: string): string {
  return `${what} is LegendKeeper-era history, archived on ${londonDate(r.createdAt)} in ${r.file} (beside the backups); it is no longer in the bridge’s database.`;
}

/** `message` with the archived sentence added when `id` went into the archive; `message` unchanged otherwise. */
export function withArchivedNote(
  db: Db | null | undefined,
  kind: ArchivedKind,
  id: string | number,
  what: string,
  message: string,
  scope: ArchivedScope = {},
): string {
  const r = archivedIn(db, kind, id, scope);
  return r ? `${/[.!?]$/.test(message) ? message : `${message}.`} ${archivedSentence(r, what)}` : message;
}

/** The newest full snapshot kept (any project), for "the last full one, of <date>, is kept". */
export function lastFullSnapshotAt(db: Db | null | undefined, projectId?: string): number | null {
  if (!db) return null;
  try {
    const r = (
      projectId
        ? prepared(
            db,
            "SELECT MAX(taken_at) AS t FROM snapshots WHERE project_id = ? AND kind = 'full' AND state = 'complete'",
          ).get(projectId)
        : prepared(
            db,
            "SELECT MAX(taken_at) AS t FROM snapshots WHERE kind = 'full' AND state = 'complete'",
          ).get()
    ) as { t: number | null } | undefined;
    return r?.t ?? null;
  } catch {
    return null;
  }
}

/** The sentence about the stopped nightly snapshot (OPS4). */
export function snapshotStoppedNote(lastFullAt: number | null): string {
  return lastFullAt === null
    ? 'The nightly full LegendKeeper snapshot has stopped (OPS4); no full snapshot is kept.'
    : `The nightly full LegendKeeper snapshot has stopped (OPS4); the last full one, of ${londonDate(lastFullAt)}, is kept, whatever the snapshot retention says.`;
}

/** The code a reader answers with for something archived (instead of its NOT_FOUND). */
export const LK_ARCHIVED = 'LK_ARCHIVED';

/** A reader's answer for `id` (of `kind`) when it went into the archive: `LK_ARCHIVED` and the sentence; null otherwise. */
export function archivedAnswer(
  db: Db | null | undefined,
  kind: ArchivedKind,
  id: string | number,
  what: string,
  scope: ArchivedScope = {},
): { readonly code: typeof LK_ARCHIVED; readonly message: string; readonly file: string } | null {
  const r = archivedIn(db, kind, id, scope);
  return r ? { code: LK_ARCHIVED, message: archivedSentence(r, what), file: r.file } : null;
}

/** The runtime's view of the archive, for the dashboard and the tools (which hold no database of their own). */
export class LkArchiveView {
  constructor(private readonly db: Db) {}

  record(): LkArchiveRecord | null {
    return lkArchiveRecord(this.db);
  }

  answer(
    kind: ArchivedKind,
    id: string | number,
    what: string,
    scope: ArchivedScope = {},
  ): ReturnType<typeof archivedAnswer> {
    return archivedAnswer(this.db, kind, id, what, scope);
  }

  lastFullSnapshotAt(projectId?: string): number | null {
    return lastFullSnapshotAt(this.db, projectId);
  }

  /** What the dashboard's session carries: the archive (if made) and the last full snapshot kept. */
  session(): {
    readonly lkArchive: {
      readonly file: string;
      readonly createdAt: number;
      readonly cutoff: number;
      readonly note: string;
    } | null;
    readonly lastFullSnapshotAt: number | null;
    readonly snapshotNote: string;
  } {
    const r = this.record();
    const last = this.lastFullSnapshotAt();
    return {
      lkArchive: r
        ? { file: r.file, createdAt: r.createdAt, cutoff: r.cutoff, note: lkHistoryNote(r) }
        : null,
      lastFullSnapshotAt: last,
      snapshotNote: snapshotStoppedNote(last),
    };
  }
}
