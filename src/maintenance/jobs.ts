/**
 * The maintenance job registry: the implemented jobs and one placeholder (PLAN §8 page 6, docs/maintenance.md;
 * v2 A2 added the repository tree's sweep and check, replacing the `tree-snapshot` placeholder).
 * A placeholder has no `run`, cannot be enabled and cannot be run. Its real logic is a later chunk's work.
 */
import type { JobEngine } from '../jobs/index.js';
import type { LkClient } from '../lk/index.js';
import type { ProjectsRuntime } from '../projects/registry.js';
import { optimizeDatabase, type Db } from '../db/open.js';
import type { ConnectionManager } from '../policy/connections.js';
import type { ProposalService } from '../policy/proposals.js';
import type { DatabaseUpkeep } from './database.js';
import type { MaintenanceJobDef, MaintenanceResult } from './types.js';

/** v2 E1a (ADR 0042): the snapshot jobs (src/snapshots). */
export interface SnapshotMaintenance {
  full(projectId: string, trigger: string): Promise<MaintenanceResult>;
  prune(): Promise<{ removed: number; gc: { removed: number; freed: number; kept: number } }>;
  verify(): Promise<{ summary: string; missing: number; corrupt: number; badManifests: number }>;
  /** v3 F9 (ADR 0074): whether a full snapshot of the project is under way (or its after-snapshot hooks are). */
  fullInProgress?(projectId: string): boolean;
}

export interface BuiltinJobDeps {
  readonly engine: JobEngine;
  /** Every project with a governor (the budget sampler samples each, v2 A1). */
  readonly projects: Pick<ProjectsRuntime, 'activeIds' | 'backgroundIds' | 'background' | 'anyClient'> & {
    clients?(): readonly { readonly id: string; readonly client: LkClient }[];
  };
  readonly db: Db;
  /** OPS2 (ADR 0112): the database's prunes, vacuum and measurement. Without it `database-prune` skips, saying why. */
  readonly upkeep?: DatabaseUpkeep;
  readonly proposals: Pick<ProposalService, 'expireDue' | 'pruneFinished'>;
  /** Hotfix (ADR 0033): the connection removal sweep. */
  readonly connections?: Pick<ConnectionManager, 'sweepInactive'>;
  /** POLICY_PROPOSAL_RETENTION_DAYS in milliseconds: what `proposal-prune` keeps. */
  readonly proposalRetentionMs: number;
  /** The proposal expiry sweep interval from the policy settings (POLICY_EXPIRY_SWEEP_SECONDS). */
  readonly expirySweepMs: number;
  /** v2 E1a: snapshots (full, retention and collector, verify). Without them the jobs skip, saying why. */
  readonly snapshots?: SnapshotMaintenance;
}

const NO_SNAPSHOTS: MaintenanceResult = { skipped: true, summary: 'Skipped: snapshots are not running.' };

const NOT_IMPLEMENTED = 'Not implemented yet';

/**
 * Ids of the placeholders, for tests and docs. (v2 A2: `tree-snapshot` became `tree-sweep` and `tree-check`; v3 F3.5,
 * ADR 0056: `assign-block-ids-sweep`, the last one, became the block-id sweep.) The framework still takes a placeholder
 * (`implemented: false`): it cannot be enabled, run or rescheduled.
 */
export const PLACEHOLDER_IDS: readonly string[] = [];

export function builtinJobs(d: BuiltinJobDeps): MaintenanceJobDef[] {
  return [
    {
      id: 'budget-sampler',
      name: 'Budget sampler',
      description:
        'Stores one snapshot of every project’s request budgets (each project has its own governor) every 10 seconds. The Request Budgets sparklines are drawn from these samples.',
      defaultSchedule: { kind: 'interval', everySeconds: 10 },
      defaultEnabled: true,
      implemented: true,
      writes: false,
      usesLk: false,
      record: 'on-change', // every 10 s: a job record only if it fails
      scope: 'bridge', // one run samples every project's governor
      run: () => {
        // P1 (ADR 0095): a sandbox project is not sampled (the Budgets page shows one world).
        const sampled = d.projects.clients
          ? d.projects
              .clients()
              .filter((c) => d.projects.background(c.id))
              .map((c) => ({ id: c.id, lk: c.client }))
          : d.projects.backgroundIds().map((id) => ({ id, lk: d.projects.anyClient(id)! }));
        for (const p of sampled) d.engine.recordBudgetSample(p.id, p.lk.governor.snapshot());
        return {
          summary: `Stored a budget sample for ${sampled.length} ${sampled.length === 1 ? 'project' : 'projects'}.`,
        };
      },
    },
    {
      id: 'journal-prune',
      name: 'Journal prune',
      description:
        'Removes write-journal entries older than the retention period, then the oldest ones if the journal is over its size limit. Covers every project.',
      defaultSchedule: { kind: 'daily', time: '03:30' },
      defaultEnabled: true,
      implemented: true,
      writes: false,
      usesLk: false,
      record: 'always',
      scope: 'bridge',
      run: async () => {
        // OPS2 (ADR 0112): unchanged in what it removes; it now reports the space too, and vacuums after.
        const before = d.upkeep?.beforeJournalPrune();
        const r = d.engine.pruneJournal();
        const n = r.removedByAge + r.removedBySize;
        if (!d.upkeep || !before)
          return {
            summary: `Removed ${n} journal ${n === 1 ? 'entry' : 'entries'} (${r.removedByAge} by age, ${r.removedBySize} by size).`,
            changed: n > 0,
          };
        const rec = d.upkeep.recordJournalPrune(r, before);
        const vac = await d.upkeep.incrementalVacuum();
        return { summary: `${rec.summary} ${vac.summary}`, changed: n > 0 };
      },
    },
    {
      id: 'proposal-expiry',
      name: 'Proposal expiry',
      description:
        'Expires pending proposals that the owner has not decided before their expiry time, in every project.',
      defaultSchedule: { kind: 'interval', everySeconds: Math.max(10, Math.round(d.expirySweepMs / 1000)) },
      defaultEnabled: true,
      implemented: true,
      writes: false,
      usesLk: false,
      record: 'on-change', // a job record only when something expired (or the sweep failed)
      scope: 'bridge',
      run: () => {
        const n = d.proposals.expireDue();
        return {
          summary:
            n === 0 ? 'No proposals had expired.' : `Expired ${n} ${n === 1 ? 'proposal' : 'proposals'}.`,
          changed: n > 0,
        };
      },
    },
    {
      id: 'proposal-prune',
      name: 'Proposal prune',
      description: `Deletes, in every project, executed, rejected, expired and failed proposals that finished more than ${Math.round(d.proposalRetentionMs / 86_400_000)} days ago, with their stored before-state. Pending and conflicted proposals are never deleted; jobs and journal entries keep the proposal id.`,
      // Daily, a quarter of an hour after journal-prune, so the two never contend for the database.
      defaultSchedule: { kind: 'daily', time: '03:45' },
      defaultEnabled: true,
      implemented: true,
      writes: false,
      usesLk: false,
      record: 'always',
      scope: 'bridge',
      run: async () => {
        const r = d.proposals.pruneFinished(d.proposalRetentionMs);
        const summary = `Removed ${r.removed} finished ${r.removed === 1 ? 'proposal' : 'proposals'} that finished before ${new Date(r.cutoff).toISOString()}.`;
        // OPS2 (ADR 0112): an incremental vacuum after each prune.
        const vac = r.removed > 0 && d.upkeep ? await d.upkeep.incrementalVacuum() : null;
        return { summary: vac ? `${summary} ${vac.summary}` : summary, changed: r.removed > 0 };
      },
    },
    {
      id: 'connection-removal',
      name: 'Connection removal',
      description:
        'Removes revoked and expired connections (OAuth grants and personal access tokens) once they have been dead for the number of days set on Clients & Access (connections.auto_remove_days, default 30; 0 = never). The day count starts at the revocation, or at the expiry for a connection that expired without being revoked. Their credentials are deleted; a tombstone keeps each name for the journal, proposals, jobs and errors. Audited as connection.remove by the system.',
      // Daily, after the other prunes.
      defaultSchedule: { kind: 'daily', time: '04:00' },
      defaultEnabled: true,
      implemented: true,
      writes: false,
      usesLk: false,
      record: 'on-change', // a job record only when something was removed (or the sweep failed)
      scope: 'bridge',
      run: () => {
        if (!d.connections) return { skipped: true, summary: 'Skipped: the policy layer is not running.' };
        const r = d.connections.sweepInactive();
        return {
          summary:
            r.removed === 0
              ? 'No revoked or expired connection was due for removal.'
              : `Removed ${r.removed} revoked or expired ${r.removed === 1 ? 'connection' : 'connections'}.`,
          changed: r.removed > 0,
        };
      },
    },
    {
      id: 'sqlite-optimise',
      name: 'SQLite optimise',
      description:
        'Runs PRAGMA optimize and checkpoints the write-ahead log, so the database file stays in good shape.',
      defaultSchedule: { kind: 'interval', everySeconds: 7 * 86_400 },
      defaultEnabled: true,
      implemented: true,
      writes: false,
      usesLk: false,
      record: 'always',
      scope: 'bridge',
      run: () => {
        const opt = optimizeDatabase(d.db);
        if (!opt.ok) throw new Error(`PRAGMA optimize failed: ${opt.error ?? 'unknown error'}`);
        const rows = d.db.pragma('wal_checkpoint(PASSIVE)') as {
          busy: number;
          log: number;
          checkpointed: number;
        }[];
        const c = rows[0];
        return {
          summary: c
            ? `Optimised; checkpointed ${c.checkpointed} of ${c.log} log pages${c.busy ? ' (a reader was busy)' : ''}.`
            : 'Optimised.',
        };
      },
    },
    {
      id: 'snapshot-prune',
      name: 'Snapshot retention',
      description:
        'Removes the snapshots past their retention (every full snapshot for 30 days, then one a week, the latest of ' +
        'each ISO week, for 8 weeks; change snapshots for 30 days: SNAPSHOT_KEEP_FULL_DAYS, SNAPSHOT_KEEP_WEEKLY, ' +
        'SNAPSHOT_KEEP_DAYS), then the stored pieces no snapshot refers to any more, ' +
        'keeping the bytes kept before an asset delete for their own retention.',
      defaultSchedule: { kind: 'daily', time: '04:40' },
      defaultEnabled: true,
      implemented: true,
      writes: false,
      usesLk: false,
      record: 'always',
      scope: 'bridge',
      run: async () => {
        if (!d.snapshots) return NO_SNAPSHOTS;
        const r = await d.snapshots.prune();
        return {
          summary: `Removed ${r.removed} ${r.removed === 1 ? 'snapshot' : 'snapshots'} past their retention and ${r.gc.removed} unreferenced pieces (${r.gc.freed} bytes); ${r.gc.kept} pieces kept.`,
          changed: r.removed + r.gc.removed > 0,
        };
      },
    },
    {
      id: 'snapshot-verify',
      name: 'Snapshot verify',
      description:
        'Re-hashes every stored piece the snapshots (and the kept bytes) refer to, and reads every manifest. A missing or ' +
        'damaged piece is a finding on the Snapshots page, and every snapshot that uses it becomes partial. Reads the disk ' +
        'only; no request to LegendKeeper.',
      defaultSchedule: { kind: 'weekly', day: 'sun', time: '05:10' },
      defaultEnabled: true,
      implemented: true,
      writes: false,
      usesLk: false,
      record: 'always',
      scope: 'bridge',
      background: true,
      run: async () => {
        if (!d.snapshots) return NO_SNAPSHOTS;
        const r = await d.snapshots.verify();
        return { summary: r.summary, changed: r.missing + r.corrupt + r.badManifests > 0 };
      },
    },
    // OPS2 (ADR 0112): the database stops growing without limit (last, so earlier positions do not move).
    {
      id: 'database-prune',
      name: 'Database prune',
      description:
        'Every night, after the journal prune: deletes budget samples older than BUDGET_SAMPLE_RETENTION_DAYS (the ' +
        'Budgets page charts the last 48 hours at most); deletes the artefacts and empties the step payloads of finished ' +
        'jobs that wrote nothing and finished before the write journal’s window (their row, summary and steps stay on ' +
        'the Jobs page; never a job that is running, paused, resumable, uncertain, unreviewed or still in the journal); ' +
        'deletes the pages of retag audit runs beyond the newest RETAG_RUNS_KEPT of each project (never one an open ' +
        'reconciliation or a live batch names). Each prune reports the table, the rows and the space; then an ' +
        'incremental vacuum gives the free space back, and the largest tables are measured again (Database card below).',
      defaultSchedule: { kind: 'daily', time: '03:50' },
      defaultEnabled: true,
      implemented: true,
      writes: false,
      usesLk: false,
      record: 'always',
      scope: 'bridge',
      background: true,
      run: async () => {
        const u = d.upkeep;
        if (!u) return { skipped: true, summary: 'Skipped: the database upkeep is not running.' };
        const parts: string[] = [];
        let changed = false;
        for (const prune of [
          () => u.pruneBudgetSamples(),
          () => u.pruneJobPayloads(),
          () => u.pruneRetagPages(),
        ]) {
          const r = await prune();
          parts.push(r.summary);
          if (r.removed.some((t) => t.rows > 0)) changed = true;
        }
        const vac = await u.incrementalVacuum();
        parts.push(vac.summary);
        try {
          const m = await u.measureSizes();
          parts.push(`Measured the largest tables (${m.ms} ms).`);
        } catch (e) {
          parts.push(
            `The largest tables could not be measured: ${e instanceof Error ? e.message : String(e)}.`,
          );
        }
        return { summary: parts.join(' '), changed };
      },
    },
  ];
}

export { NOT_IMPLEMENTED };
