/**
 * W4b.2 (ADR 0121): LegendKeeper frozen in primary. The owner's decision of 14 December: at switch-over LegendKeeper's AI
 * REPOSITORY is frozen, so in primary nothing may write to it (until W6). The bridge therefore stops its LegendKeeper
 * automation (OPS4: the nightly full snapshot too, the last one kept), and the dashboard's LegendKeeper-era actions are
 * refused (their pages say so and offer none). The tools the freeze withdraws are in src/wiki/primary-tools.ts.
 */
import type { Db } from '../db/open.js';

/**
 * The maintenance jobs that stop in primary: the ones that write to LegendKeeper (automation, the block-id sweep), the
 * nightly audit and the checks that feed LegendKeeper fixes (the chronology check), and the link index sweep (it serves
 * archive_page and move_to_working only). OPS4 (ADR 0137, the owner's decision of 16 December 2026): the nightly full
 * snapshot stops too; the last full snapshot of each project is kept, exempt from every snapshot retention setting
 * (src/snapshots/service.ts). Snapshot retention (which never removes a kept snapshot) and verification, the tree
 * and asset sweeps (left alone, though the snapshot no longer reads them) and the bridge's own upkeep go on.
 */
export const FROZEN_JOBS: ReadonlySet<string> = new Set([
  'automation-run',
  'assign-block-ids-sweep',
  'audit-run',
  'chronology-check',
  'link-sweep',
  'snapshot-full',
]);

/** A frozen job's skip reason (its run record on the Maintenance page). */
export const FROZEN_JOB_REASON = 'Skipped: LegendKeeper is frozen: the wiki is primary (ADR 0121).';

/** What stops in primary, for the switch-over check, the runbook and the report. */
export const LK_STOPS: readonly string[] = [
  'every write to LegendKeeper: the job engine is read-only in primary, whatever LK_READ_ONLY says',
  'the nightly LegendKeeper audit (after the full snapshot and on its schedule) and the appraisal rebuilt after it',
  'automation (its automatic and proposed fixes) and the block-id sweep',
  'the chronology check and the link index sweep',
  'retag runs, the inconsistency sweep and the clean-up (their tools are withdrawn and their dashboard actions refused)',
  'change snapshots (the snapshot taken after each job that wrote to LegendKeeper)',
  'the nightly full snapshot (OPS4): the last full snapshot of each project is kept, whatever the snapshot retention says',
  'every tool that writes to LegendKeeper, and the LegendKeeper-era readers the wiki replaces',
  'the dashboard’s LegendKeeper-era actions (Revert of a LegendKeeper write, proposals, fixes, restores, uploads)',
];

/** What goes on in primary. */
export const LK_KEEPS: readonly string[] = [
  'the last full snapshot of each project (kept through every retention prune), its verification and off-site copy',
  'the repository and asset tree sweeps',
  'the bridge’s operations: budgets, jobs, journal, errors, upkeep',
];

/**
 * The dashboard's LegendKeeper-era actions, refused in primary (409 LK_FROZEN): each is a write to LegendKeeper or work
 * that leads to one. Paths are relative to /api/admin; reads (GET) stay open, so the pages still show their history.
 */
const FROZEN_ADMIN_WRITES: readonly RegExp[] = [
  /^\/appraisal\//,
  /^\/art\//,
  /^\/audits\//,
  /^\/automation\//,
  /^\/chronology\//,
  /^\/projects\/[^/]+\/chronology(\/|$)/,
  /^\/cleanup\//,
  /^\/inconsistencies\//,
  /^\/legacy-dates\//,
  /^\/index-classification\//,
  /^\/nation-subindexes\//,
  /^\/reference-types\//,
  /^\/tagging\//,
  /^\/templated-names\//,
  /^\/review\//,
  /^\/jobs\/[^/]+\/revert(\/|$)/,
  /^\/proposals\//,
  // OPS4 (ADR 0137): "Take a full snapshot now" too; the nightly one has stopped.
  /^\/snapshots\/(full|restore|restores|restore-image|rehearsals)(\/|$)/,
  /^\/staging\//,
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
