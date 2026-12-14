/**
 * OPS1 (ADR 0111): the wiki's shadow sync in plain words, for the dashboard's Wiki page (`GET /api/admin/wiki/status`).
 * Read-only: it reads the wiki's own record of its runs (import_runs), the snapshot index and the sync's in-memory
 * state, and runs the quick completeness report (existence only, no re-hashing). It writes nothing and makes no
 * LegendKeeper request.
 *
 * Whatever the state, it answers: when the wiki or the shadow sync is off, or the wiki has not been imported into the
 * bridge's own file, `blocked` says so in words with what to do, instead of the bare 409 or 503 the action routes give.
 */
import { heldMessage, readWikiLock } from '../writer-lock.js';
import type { CompletenessReport } from '../images/completeness.js';
import type { WikiService } from '../service.js';
import type { CatchUpResult, ShadowSync, SyncRunning } from './sync.js';

export interface WikiStatusInput {
  readonly project: { readonly id: string; readonly name: string };
  /** The open wiki, or null (WIKI_ENABLED off, or not open yet). */
  readonly wiki: WikiService | null;
  readonly wikiEnabled: boolean;
  /** The shadow sync, or null (WIKI_SHADOW_SYNC off). */
  readonly sync: ShadowSync | null;
  readonly imageDir: string | null;
  /** A snapshot's time and kind by id (the snapshot index), or null. */
  readonly snapshot: (id: string) => { takenAt: number } | null;
  /** The project's change snapshots taken after a time (ms), with the pages each took. */
  readonly changesAfter: (after: number) => { id: string; takenAt: number; pages: number }[];
  /** The quick completeness report (no re-hashing); absent when it cannot be made. */
  readonly completeness?: () => CompletenessReport;
}

export interface WikiRunView {
  readonly kind: 'full' | 'change' | 'check';
  readonly label: string;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly snapshot: string | null;
  readonly snapshotTakenAt: number | null;
  readonly revisions: number;
  readonly pages: number;
  /** One plain sentence on how it ended. */
  readonly result: string;
  readonly ok: boolean;
}

export interface WikiStatus {
  readonly project: string;
  readonly wikiEnabled: boolean;
  readonly syncEnabled: boolean;
  readonly imported: boolean;
  /** Why "Catch up now" cannot run, in words, with what to do; null when it can. */
  readonly blocked: { code: string; message: string; todo: string } | null;
  /** One sentence for the top of the page. */
  readonly summary: string;
  readonly lastRun: WikiRunView | null;
  /** The last run that wrote (an import, a catch-up or a change re-import), as opposed to a drift check. */
  readonly lastWrite: WikiRunView | null;
  readonly waiting: {
    /** Change snapshots taken since the last run that wrote, and the pages they took. */
    readonly changeSnapshots: number;
    readonly pages: number;
    readonly since: number | null;
    /** Images the wiki lists and does not hold (the quick completeness report). */
    readonly missingImages: number | null;
  };
  readonly running: (SyncRunning & { label: string }) | null;
  /** When a catch-up of this project was asked for and has not finished (queued or running). */
  readonly catchUpRequestedAt: number | null;
  readonly lastCatchUp: CatchUpResult | null;
  /**
   * OPS3 (ADR 0115): another writer holds the wiki's lock now (a command-line import, clone or check), read from the
   * lock file as the page reads it, or the last run the lock turned away: who, running or frozen since when, and the fix.
   */
  readonly heldBy: { readonly message: string; readonly frozen: boolean; readonly since: number } | null;
  readonly images: {
    readonly clean: boolean;
    readonly verdict: string;
    readonly assets: { total: number; local: number; missing: number; refused: number };
    readonly blocks: { total: number; local: number; awaiting: number; broken: number };
    readonly files: { total: number; missing: number };
    readonly addresses: number;
    readonly checkedAt: string;
  } | null;
  readonly imagesError: string | null;
  readonly fullReport: string;
}

const RUN_LABEL: Record<WikiRunView['kind'], string> = {
  full: 'an import (the first import, or a catch-up)',
  change: 'a re-import after a change snapshot',
  check: 'a drift check after a full snapshot',
};

export const RUNNING_LABEL: Record<SyncRunning['kind'], string> = {
  'catch-up': 'a catch-up',
  change: 'a re-import after a change snapshot',
  check: 'a drift check after a full snapshot',
};

interface RunRow {
  kind: 'full' | 'change' | 'check';
  base_snapshot: string | null;
  last_snapshot: string | null;
  started_at: number;
  finished_at: number | null;
  revisions: number;
  pages: number;
  refused: string | null;
  failures: number | null;
  drift: number | null;
}

export function wikiStatus(i: WikiStatusInput): WikiStatus {
  const fullReport = `/api/admin/wiki/images?project=${encodeURIComponent(i.project.name)}`;
  const base = {
    project: i.project.name,
    wikiEnabled: i.wikiEnabled,
    syncEnabled: i.sync !== null,
    fullReport,
  };
  const empty = {
    lastRun: null,
    lastWrite: null,
    waiting: { changeSnapshots: 0, pages: 0, since: null, missingImages: null },
    running: null,
    catchUpRequestedAt: null,
    lastCatchUp: null,
    heldBy: null,
    images: null,
    imagesError: null,
  };
  if (!i.wikiEnabled || !i.wiki) {
    const blocked = {
      code: 'WIKI_OFF',
      message: i.wikiEnabled
        ? 'The wiki is switched on but not open in this bridge yet (it opens a moment after the bridge starts).'
        : 'The wiki is switched off in this bridge (WIKI_ENABLED).',
      todo: i.wikiEnabled
        ? 'Reload this page in a minute. If it stays like this, look for a wiki error in the bridge’s log (journalctl -u lk-bridge).'
        : 'Turn on WIKI_ENABLED (Settings page, or the env file) and restart the bridge; WIKI_SHADOW_SYNC must be on too for a catch-up.',
    };
    return {
      ...base,
      imported: false,
      blocked,
      summary: blocked.message,
      ...empty,
    };
  }
  const svc = i.wiki;
  let wikiId: number | null;
  try {
    wikiId = svc.wiki(i.project.name).id;
  } catch {
    wikiId = null;
  }
  const rows =
    wikiId === null
      ? []
      : (svc.db
          .prepare(
            `SELECT kind, base_snapshot, last_snapshot, started_at, finished_at, revisions, pages,
                    json_extract(report, '$.refused') AS refused,
                    json_array_length(json_extract(report, '$.failures')) AS failures,
                    json_array_length(json_extract(report, '$.drift')) AS drift
               FROM import_runs WHERE wiki_id = ? ORDER BY started_at DESC, id DESC LIMIT 50`,
          )
          .all(wikiId) as RunRow[]);
  const imported = rows.some((r) => r.kind === 'full');
  const view = (r: RunRow | undefined): WikiRunView | null => {
    if (!r) return null;
    const refused = parseList(r.refused);
    const failures = r.failures ?? 0;
    const ok = refused.length === 0 && failures === 0;
    let result: string;
    if (refused.length) result = `Nothing was written: the plan looked implausible (${refused.join('; ')}).`;
    else if (r.kind === 'check')
      result =
        (r.drift ?? 0) === 0
          ? 'The wiki matched the snapshot.'
          : `${r.drift} subject${r.drift === 1 ? '' : 's'} differed from the snapshot (they are re-imported with the next change, or by a catch-up).`;
    else
      result = `${r.revisions === 0 ? 'Nothing needed writing' : `${r.revisions} revision${r.revisions === 1 ? '' : 's'} written`}${failures ? `; ${failures} subject${failures === 1 ? '' : 's'} failed` : ''}.`;
    return {
      kind: r.kind,
      label: RUN_LABEL[r.kind],
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      snapshot: r.last_snapshot,
      snapshotTakenAt: r.last_snapshot ? (i.snapshot(r.last_snapshot)?.takenAt ?? null) : null,
      revisions: r.revisions,
      pages: r.pages,
      result,
      ok,
    };
  };
  const lastRun = view(rows[0]);
  const lastWrite = view(rows.find((r) => r.kind !== 'check' && parseList(r.refused).length === 0));
  const since = lastWrite?.snapshotTakenAt ?? null;
  const changes = since === null ? [] : i.changesAfter(since);
  let images: WikiStatus['images'] = null;
  let imagesError: string | null = null;
  if (imported && i.imageDir && i.completeness) {
    try {
      const c = i.completeness();
      images = {
        clean: c.clean,
        verdict: c.verdict,
        assets: {
          total: c.assets.total,
          local: c.assets.local,
          missing: c.assets.missing.length,
          refused: c.assets.refused.length,
        },
        blocks: {
          total: c.blocks.total,
          local: c.blocks.local,
          awaiting: c.blocks.awaiting.length,
          broken: c.blocks.broken.length,
        },
        files: { total: c.files.total, missing: c.files.missing.length },
        addresses: c.addresses.current.length,
        checkedAt: c.checkedAt,
      };
    } catch (e) {
      imagesError = e instanceof Error ? e.message : String(e);
    }
  }
  const running = i.sync?.running() ?? null;
  const mine = running && running.projectId === i.project.id ? running : null;
  let blocked: WikiStatus['blocked'] = null;
  if (!i.sync)
    blocked = {
      code: 'WIKI_SYNC_OFF',
      message:
        'The shadow sync is off in this bridge (WIKI_SHADOW_SYNC): it is what catches the wiki up and fetches images.',
      todo: 'Turn on WIKI_SHADOW_SYNC (Settings page, or the env file; it is a bootstrap setting) and restart the bridge.',
    };
  else if (!imported)
    blocked = {
      code: 'WIKI_NOT_IMPORTED',
      message: `The wiki has not been imported into the bridge’s own wiki file for ${i.project.name} yet.`,
      todo: 'Run the first import on the server (runbook, “The first wiki import”: npm run wiki:import). The sync and catch-ups only follow an import.',
    };
  else if (!i.imageDir)
    blocked = {
      code: 'WIKI_IMAGES_UNAVAILABLE',
      message: 'The wiki’s image directory is not set in this bridge (WIKI_IMAGE_DIR).',
      todo: 'Set WIKI_IMAGE_DIR (or leave it at its default beside the database) and restart the bridge.',
    };
  // OPS3 (ADR 0115): who holds the writer lock now (another process: the bridge's own runs show as running above).
  let heldBy: WikiStatus['heldBy'] = null;
  const file = i.wiki.db.name;
  const lockNow = file && file !== ':memory:' ? readWikiLock(file) : null;
  if (lockNow && lockNow.info.kind !== 'gone' && lockNow.holder.pid !== process.pid) {
    heldBy = {
      message: heldMessage(file, lockNow.holder, lockNow.info),
      frozen: lockNow.info.kind === 'frozen',
      since: lockNow.holder.startedAt,
    };
  }
  const missingImages = images ? images.assets.missing : null;
  const waitingPages = changes.reduce((n, c) => n + c.pages, 0);
  const pendingAt = i.sync?.catchUpPending(i.project.id) ?? null;
  let summary: string;
  if (blocked) summary = blocked.message;
  else if (heldBy)
    summary = `The shadow sync is on but waits: ${heldBy.message.replace(/[;,]? then run this again\.$/, '.')} The sync and catch-ups wait until it is free.`;
  else if (mine) summary = `The shadow sync is on and running ${RUNNING_LABEL[mine.kind]} now.`;
  else if (pendingAt !== null)
    summary = 'The shadow sync is on; a catch-up is queued behind the run in progress.';
  else if (changes.length === 0 && (missingImages ?? 0) === 0)
    summary = 'The shadow sync is on and the wiki is caught up: nothing is waiting.';
  else
    summary = `The shadow sync is on; waiting: ${[
      changes.length
        ? `${waitingPages} page${waitingPages === 1 ? '' : 's'} from ${changes.length} change snapshot${changes.length === 1 ? '' : 's'} not yet caught up`
        : null,
      missingImages ? `${missingImages} missing image${missingImages === 1 ? '' : 's'}` : null,
    ]
      .filter(Boolean)
      .join(' and ')}.`;
  return {
    ...base,
    imported,
    blocked,
    summary,
    lastRun,
    lastWrite,
    waiting: { changeSnapshots: changes.length, pages: waitingPages, since, missingImages },
    running: mine ? { ...mine, label: RUNNING_LABEL[mine.kind] } : null,
    catchUpRequestedAt: pendingAt,
    lastCatchUp: i.sync?.lastCatchUp(i.project.id) ?? null,
    heldBy,
    images,
    imagesError,
  };
}

function parseList(v: string | null): string[] {
  if (!v) return [];
  try {
    const x = JSON.parse(v) as unknown;
    return Array.isArray(x) ? x.map(String) : [];
  } catch {
    return [];
  }
}
