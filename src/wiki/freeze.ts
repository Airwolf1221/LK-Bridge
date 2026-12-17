/**
 * W4b.2 (ADR 0121): LegendKeeper frozen in primary. The owner's decision of 14 December: at switch-over LegendKeeper's AI
 * REPOSITORY is frozen, so in primary nothing may write to it (until W6). The bridge therefore stops its LegendKeeper
 * automation (OPS4: the nightly full snapshot too, the last one kept), and the dashboard's LegendKeeper-era actions are
 * refused (their pages say so and offer none). W7a.2 (ADR 0145) removed the
 * withdrawn tools, the stopped jobs and most of the refused actions.
 */
import type { Db } from '../db/open.js';

/**
 * The maintenance jobs that stopped in primary (W4b.2, OPS4, W5a.3): the ones that wrote to LegendKeeper, the nightly
 * audit, the chronology check, the link sweep, the nightly full snapshot and the scheduled LegendKeeper reads. W7a.2
 * (ADR 0145) removed them; their ids stay here for the switch-over check, which reads their past runs.
 */
const LK_SWEEP_JOB_IDS = [
  'tree-sweep',
  'tree-check',
  'asset-refresh',
  'asset-check',
  'templates-refresh',
] as const;

export const FROZEN_JOBS: ReadonlySet<string> = new Set([
  'automation-run',
  'assign-block-ids-sweep',
  'audit-run',
  'chronology-check',
  'link-sweep',
  'snapshot-full',
  ...LK_SWEEP_JOB_IDS,
]);

/**
 * The frozen jobs that went on running in primary until a later stage stopped them (OPS4's full snapshot, W5a.3's
 * sweeps): their runs since the switch-over were expected, so the switch-over check does not count them.
 */
export const STOPPED_AFTER_SWITCH_OVER: ReadonlySet<string> = new Set(['snapshot-full', ...LK_SWEEP_JOB_IDS]);

/** What stops in primary, for the switch-over check, the runbook and the report. */
export const LK_STOPS: readonly string[] = [
  'every write to LegendKeeper: the job engine is read-only in primary, whatever LK_READ_ONLY says',
  'the nightly LegendKeeper audit (after the full snapshot and on its schedule) and the appraisal rebuilt after it',
  'automation (its automatic and proposed fixes) and the block-id sweep',
  'the chronology check and the link index sweep',
  'retag runs, the inconsistency sweep and the clean-up (their tools are withdrawn and their dashboard actions refused)',
  'change snapshots (the snapshot taken after each job that wrote to LegendKeeper)',
  'the nightly full snapshot (OPS4): the last full snapshot of each project is kept, whatever the snapshot retention says',
  'the last scheduled LegendKeeper reads (W5a.3): the repository and asset tree sweeps and checks, and the template list refresh',
  'every tool that writes to LegendKeeper, and the LegendKeeper-era readers the wiki replaces',
  'the dashboard’s LegendKeeper-era actions (Revert of a LegendKeeper write, proposals, fixes, restores, uploads)',
];

/**
 * The dashboard's LegendKeeper-era actions, refused in primary (409 LK_FROZEN): each is a write to LegendKeeper or work
 * that leads to one. Paths are relative to /api/admin; reads (GET) stay open, so the pages still show their history.
 */
const FROZEN_ADMIN_WRITES: readonly RegExp[] = [
  // W7a.2 (ADR 0145): the other LegendKeeper-era actions are gone with their routes; the proposals stay until W7a.5.
  /^\/proposals\//,
];

/** Whether an admin request (method, path under /api/admin, no query) is a LegendKeeper-era action refused in primary. */
export function frozenAdminWrite(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  return FROZEN_ADMIN_WRITES.some((r) => r.test(path));
}

/** The notice the dashboard's LegendKeeper-era pages show, and the refusal's message. */
export function frozenNotice(since: number | null): string {
  const when =
    since === null
      ? 'the switch-over'
      : new Date(since).toLocaleDateString('en-GB', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          timeZone: 'Europe/London',
        });
  return `LegendKeeper is frozen since ${when}: the wiki is primary.`;
}

/** When the wiki file became primary: the earliest `primary_since` of its wikis (null before the first primary start). */
export function primarySinceOf(db: Db | null | undefined): number | null {
  if (!db) return null;
  try {
    return db.prepare<[], { t: number | null }>('SELECT MIN(primary_since) AS t FROM wikis').get()?.t ?? null;
  } catch {
    return null;
  }
}
