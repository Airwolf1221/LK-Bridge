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
 * (src/snapshots/service.ts). W5a.3 (ADR 0139): the last scheduled LegendKeeper reads stop too (`LK_SWEEP_JOBS`).
 * Snapshot retention (which never removes a kept snapshot) and verification, the wiki's own jobs and the bridge's own
 * upkeep go on; the backups and their off-site copy are systemd timers (deploy/), outside the scheduler.
 */
/**
 * W5a.3 (ADR 0139): the scheduled jobs that only read LegendKeeper for LegendKeeper-era features, stopped in primary:
 * the repository tree's hourly sweep and nightly check, the asset tree's refresh and nightly check (the snapshot, the
 * appraisal and the LegendKeeper-era readers they fed are stopped or withdrawn), and the template list refresh (it
 * serves the creation and pack tools, withdrawn in primary). Each id with its name, for the pages and bridge_info.
 */
export const LK_SWEEP_JOBS: readonly { readonly id: string; readonly name: string }[] = [
  { id: 'tree-sweep', name: 'Repository tree sweep' },
  { id: 'tree-check', name: 'Repository tree consistency check' },
  { id: 'asset-refresh', name: 'Asset tree refresh' },
  { id: 'asset-check', name: 'Asset tree consistency check' },
  { id: 'templates-refresh', name: 'Template list refresh' },
];

export const FROZEN_JOBS: ReadonlySet<string> = new Set([
  'automation-run',
  'assign-block-ids-sweep',
  'audit-run',
  'chronology-check',
  'link-sweep',
  'snapshot-full',
  ...LK_SWEEP_JOBS.map((j) => j.id),
]);

/**
 * The frozen jobs that went on running in primary until a later stage stopped them (OPS4's full snapshot, W5a.3's
 * sweeps): their runs since the switch-over were expected, so the switch-over check does not count them.
 */
export const STOPPED_AFTER_SWITCH_OVER: ReadonlySet<string> = new Set([
  'snapshot-full',
  ...LK_SWEEP_JOBS.map((j) => j.id),
]);

/** A frozen job's skip reason (its run record on the Maintenance page, when it is run by hand). */
export const FROZEN_JOB_REASON = 'Skipped: LegendKeeper is frozen: the wiki is primary (ADR 0121).';

/** W5a.3 (ADR 0139): what a frozen job says on the Maintenance page and in bridge_info, paused or not. */
export const FROZEN_JOB_STOPPED = 'stopped: LegendKeeper is frozen (primary)';

/** W5a.3 (ADR 0139): the note on the Jobs and Maintenance pages and in bridge_info: which LegendKeeper jobs stopped. */
export const LK_JOBS_STOPPED_NOTE =
  'LegendKeeper’s scheduled jobs are stopped: LegendKeeper is frozen (primary). Nothing reads it on a schedule any ' +
  `more: ${LK_SWEEP_JOBS.map((j) => j.name.toLowerCase()).join(', ')}, as well as the automation, the audit, the ` +
  'block-id sweep, the chronology check, the link sweep and the nightly full snapshot. The backups, their off-site ' +
  'copy, the wiki’s own jobs and the nightly wiki sweep go on.';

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

/** What goes on in primary. */
export const LK_KEEPS: readonly string[] = [
  'the last full snapshot of each project (kept through every retention prune), its verification and off-site copy',
  'the backups and their off-site copy, the wiki’s own jobs and the nightly wiki sweep (wiki_sweep)',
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
