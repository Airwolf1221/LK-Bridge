/**
 * v3 F10 (ADR 0078, C3): the chronology repaired soon after an edit.
 *
 * ChatGPT often edits an age table directly (write_page), so the timeline goes without its events until the chronology
 * check runs. When a job's change snapshot shows a chronology document changed (the Main table, an age table or an age
 * timeline), this schedules that project's chronology check `CHRONOLOGY_CHECK_DELAY_MS` (default 10 minutes) after the
 * last such change: debounced (a burst of edits gives one check), one run at a time per project, through the runtime's
 * background runner (src/background.ts: awaited on stop, never inside a request). When the check finishes, the
 * automation's chronology codes act on its findings straight away, within the caps, as the nightly run does.
 *
 * The chronology's own changes (the timeline tools, sync_timeline_event, the repairs, a rename's rows, a revert) keep
 * the table and the timeline in step and verify themselves, so their change snapshots schedule nothing. The table is
 * the authority: nothing here reads the timeline to change a table.
 *
 * R4 A1-02: the delayed check honours the runner's abort signal (a stop ends its waits, and the automation does not
 * run after a stopped check), and a check still owed at a stop (its debounce dropped, or the check cut short) is kept
 * (`runtime_settings`, `pendingChecksIn`) and scheduled again at the next start (`resume`), at its due time.
 */
import { partsOf, partTableName, tableDocumentIds } from './parts.js';
import type { BackgroundRunner } from '../background.js';
import type { Db } from '../db/open.js';
import type { ChangeTaken } from '../snapshots/service.js';
import type { ChronologyConfig } from './settings.js';

/** The tools whose jobs keep the chronology in step themselves (their change snapshots schedule no check). */
export const CHRONOLOGY_JOB_TOOLS: ReadonlySet<string> = new Set([
  'create_timeline_event',
  'update_timeline_event',
  'delete_timeline_event',
  'sync_timeline_event',
  'chronology_propose_fix',
  'chronology_count_fix',
  'chronology_kcy_fix',
  'chronology_uri_fix',
  'chronology_order_fix',
  'chronology_style_fix',
  'chronology_part_fix',
  'chronology_label_fix',
  'chronology_tab_fix',
  'chronology_split',
  'job_revert',
]);

export const isChronologyJobTool = (tool: string | null): boolean =>
  tool !== null && (CHRONOLOGY_JOB_TOOLS.has(tool) || tool.startsWith('automation.chronology_'));

/**
 * The chronology documents a change snapshot took (by name: `Main`, `<Age> - Table`, `<Age> - Timeline`), or none.
 * A whole page taken (`all`) counts as all of them.
 */
export function chronologyDocumentsTouched(config: ChronologyConfig, change: ChangeTaken): string[] {
  if (!config.resourceId) return [];
  const page = change.pages.find((p) => p.pageId === config.resourceId);
  if (!page) return [];
  const docs = new Map<string, string>();
  if (config.mainDocumentId) docs.set(config.mainDocumentId, config.names.mainDocument);
  for (const a of config.ages) {
    // v3 F15 (ADR 0090): every part's table document.
    for (const p of partsOf(a)) docs.set(p.tableDocumentId, partTableName(config, a.name, p));
    docs.set(a.timelineDocumentId, `${a.name}${config.names.timelineSuffix}`);
  }
  if (page.documents === 'all') return [...docs.values()];
  return page.documents.flatMap((d) => (docs.has(d) ? [docs.get(d)!] : []));
}

export interface AfterEditDeps {
  readonly chronology: {
    readiness(
      projectId: string,
    ): { readonly ok: true; readonly config: ChronologyConfig } | { readonly ok: false };
    check(
      projectId: string,
      trigger: string,
      priority?: 'P3',
      o?: { readonly signal?: AbortSignal },
    ): Promise<{ summary: string; skipped?: boolean }>;
  };
  /**
   * The automation's chronology codes (absent: the check alone). `workstreamOf` names, for an age, the workstream of
   * the table edit that caused the check (C5: its repairs are attributed to it), where one is recorded.
   */
  readonly automation?: {
    runChronology(
      projectId: string,
      o?: { readonly workstreamOf?: (age: string) => string | null },
    ): Promise<unknown>;
  };
  /** The workstream a job was labelled with (F5c), or null. */
  readonly workstreamOfJob?: (projectId: string, jobId: string) => string | null;
  readonly background: Pick<BackgroundRunner, 'trigger'>;
  /** CHRONOLOGY_CHECK_DELAY_MS, read on each use. */
  readonly delayMs: () => number;
  /** R4 A1-02: where the owed checks are kept across a restart (absent: only the runner's debounce, lost on a stop). */
  readonly pending?: PendingChecks;
  /** The clock (default `Date.now`). */
  readonly now?: () => number;
  /**
   * P1 (ADR 0095): whether background work may run for the project. A sandbox project has no chronology automation: an
   * edit of its chronology schedules nothing, and a check it owed is dropped at the start. Absent: every project.
   */
  readonly runsFor?: (projectId: string) => boolean;
  readonly log?: { info?(obj: Record<string, unknown>, msg: string): void };
}

/** R4 A1-02: the delayed checks still owed (scheduled, not yet made), per project, kept across a restart. */
export interface PendingChecks {
  /** A check is owed: the time of the newest edit that asked for it, and when it is due. */
  save(projectId: string, due: { readonly editedAt: number; readonly dueAt: number }): void;
  /** The check that started at `startedAt` was made: forgotten, unless an edit since its start owes the next one. */
  done(projectId: string, startedAt: number): void;
  /** Every check owed. */
  all(): readonly { readonly projectId: string; readonly editedAt: number; readonly dueAt: number }[];
}

/** The change-snapshot hook, with `resume` for the start. */
export type AfterEditHook = ((projectId: string, change: ChangeTaken) => boolean) & {
  /** R4 A1-02: each check a stop left owed is scheduled again, at its due time (or a second on). Returns how many. */
  resume(): number;
};

/** The trigger key of a project's delayed check (one run at a time per project). */
export const afterEditKey = (projectId: string) => `chronology-check:${projectId}`;

/** How soon after the start an overdue check is made. */
const RESUME_MIN_MS = 1_000;

/** The change-snapshot hook: schedules the delayed check when a chronology document changed. True when it did. */
export function createAfterEdit(d: AfterEditDeps): AfterEditHook {
  /** Per project, the workstream of the newest edit of each chronology document since its check last started. */
  const causes = new Map<string, Map<string, string>>();
  const now = d.now ?? Date.now;
  /** The delayed check of a project, then the automation's chronology codes on its findings. */
  const schedule = (projectId: string, delay: number): void =>
    d.background.trigger(
      afterEditKey(projectId),
      'chronology check after an edit',
      async (signal) => {
        const startedAt = now();
        try {
          // The edits this run answers: those up to its start (a later edit schedules the next run).
          const mine = causes.get(projectId) ?? new Map<string, string>();
          causes.delete(projectId);
          // R4 A1-02: the runner's signal reaches the check (a stop ends its waits), and a stopped check stops here.
          const r = await d.chronology.check(projectId, 'after-edit', 'P3', { signal });
          if (r.skipped === true || signal.aborted) return;
          const ready = d.chronology.readiness(projectId);
          const workstreamOf = (ageName: string): string | null => {
            if (!ready.ok) return null;
            const a = ready.config.ages.find((x) => x.name === ageName);
            return (
              (a
                ? (tableDocumentIds(a)
                    .map((x) => mine.get(x))
                    .find((x) => x !== undefined) ?? mine.get(a.timelineDocumentId))
                : undefined) ??
              (ready.config.mainDocumentId ? mine.get(ready.config.mainDocumentId) : undefined) ??
              null
            );
          };
          await d.automation?.runChronology(projectId, mine.size > 0 ? { workstreamOf } : {});
        } finally {
          // Made (or refused): no longer owed, unless an edit since it started owes the next; a stopped one stays owed.
          if (!signal.aborted) d.pending?.done(projectId, startedAt);
        }
      },
      { debounceMs: delay },
    );
  const hook = (projectId: string, change: ChangeTaken): boolean => {
    if (isChronologyJobTool(change.tool)) return false;
    if (d.runsFor?.(projectId) === false) return false;
    const ready = d.chronology.readiness(projectId);
    if (!ready.ok) return false;
    const touched = chronologyDocumentsTouched(ready.config, change);
    if (touched.length === 0) return false;
    const ws = d.workstreamOfJob?.(projectId, change.jobId) ?? null;
    if (ws !== null) {
      const page = change.pages.find((p) => p.pageId === ready.config.resourceId);
      const c = ready.config;
      const docs =
        page?.documents === 'all'
          ? [c.mainDocumentId, ...c.ages.flatMap((a) => [...tableDocumentIds(a), a.timelineDocumentId])]
          : (page?.documents ?? []);
      const m = causes.get(projectId) ?? new Map<string, string>();
      for (const doc of docs) if (doc) m.set(doc, ws);
      causes.set(projectId, m);
    }
    const delay = d.delayMs();
    d.log?.info?.(
      { project: projectId, job: change.jobId, documents: touched, delayMs: delay },
      'a chronology document changed: its check is scheduled',
    );
    const at = now();
    d.pending?.save(projectId, { editedAt: at, dueAt: at + delay });
    schedule(projectId, delay);
    return true;
  };
  return Object.assign(hook, {
    resume(): number {
      const owed = (d.pending?.all() ?? []).filter((p) => d.runsFor?.(p.projectId) !== false);
      for (const p of owed) schedule(p.projectId, Math.max(RESUME_MIN_MS, p.dueAt - now()));
      return owed.length;
    },
  });
}

/** The `runtime_settings` key of a project's owed check. */
const OWED = 'chronology.check_owed.';

/** R4 A1-02: the owed checks in the bridge's `runtime_settings` (a row per project: the edit's and the due time). */
export function pendingChecksIn(db: Db): PendingChecks {
  const parse = (value: string): { editedAt: number; dueAt: number } | null => {
    try {
      const v = JSON.parse(value) as { editedAt?: unknown; dueAt?: unknown };
      return typeof v.editedAt === 'number' && typeof v.dueAt === 'number'
        ? { editedAt: v.editedAt, dueAt: v.dueAt }
        : null;
    } catch {
      return null;
    }
  };
  return {
    save(projectId, due) {
      db.prepare(
        `INSERT INTO runtime_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, 'bridge')
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(
        `${OWED}${projectId}`,
        JSON.stringify({ editedAt: due.editedAt, dueAt: due.dueAt }),
        due.editedAt,
      );
    },
    done(projectId, startedAt) {
      // One statement: a save between the read and the delete cannot be lost.
      db.prepare(`DELETE FROM runtime_settings WHERE key = ? AND json_extract(value, '$.editedAt') < ?`).run(
        `${OWED}${projectId}`,
        startedAt,
      );
    },
    all() {
      const rows = db
        .prepare('SELECT key, value FROM runtime_settings WHERE substr(key, 1, ?) = ? ORDER BY key')
        .all(OWED.length, OWED) as { key: string; value: string }[];
      return rows.flatMap((r) => {
        const v = parse(r.value);
        return v ? [{ projectId: r.key.slice(OWED.length), ...v }] : [];
      });
    },
  };
}
