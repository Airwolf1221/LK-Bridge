/**
 * The maintenance job registry: the implemented jobs and one placeholder (PLAN §8 page 6, docs/maintenance.md;
 * v2 A2 added the repository tree's sweep and check, replacing the `tree-snapshot` placeholder).
 * A placeholder has no `run`, cannot be enabled and cannot be run. Its real logic is a later chunk's work.
 */
import type { LkClient } from '../lk/index.js';
import type { ProjectsRuntime } from '../projects/registry.js';
import { optimizeDatabase, type Db } from '../db/open.js';
import type { ConnectionManager } from '../policy/connections.js';
import { recordBudgetSample } from './budget-samples.js';
import type { DatabaseUpkeep } from './database.js';
import type { MaintenanceJobDef } from './types.js';

export interface BuiltinJobDeps {
  /** Every project with a governor (the budget sampler samples each, v2 A1). */
  readonly projects: Pick<ProjectsRuntime, 'activeIds' | 'backgroundIds' | 'background' | 'anyClient'> & {
    clients?(): readonly { readonly id: string; readonly client: LkClient }[];
  };
  readonly db: Db;
  /** OPS2 (ADR 0112): the database's prunes, vacuum and measurement. Without it `database-prune` skips, saying why. */
  readonly upkeep?: DatabaseUpkeep;
  /** Hotfix (ADR 0033): the connection removal sweep. */
  readonly connections?: Pick<ConnectionManager, 'sweepInactive'>;
}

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
        for (const p of sampled) recordBudgetSample(d.db, p.id, p.lk.governor.snapshot());
        return {
          summary: `Stored a budget sample for ${sampled.length} ${sampled.length === 1 ? 'project' : 'projects'}.`,
        };
      },
    },
    {
      id: 'connection-removal',
      name: 'Connection removal',
      description:
        'Removes revoked and expired connections (OAuth grants and personal access tokens) once they have been dead for the number of days set on Clients & Access (connections.auto_remove_days, default 30; 0 = never). The day count starts at the revocation, or at the expiry for a connection that expired without being revoked. Their credentials are deleted; a tombstone keeps each name for the history that names it. Audited as connection.remove by the system.',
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
    // OPS2 (ADR 0112): the database stops growing without limit (last, so earlier positions do not move).
    {
      id: 'database-prune',
      name: 'Database prune',
      description:
        'Every night: deletes budget samples older than BUDGET_SAMPLE_RETENTION_DAYS (the Budgets page charts the last ' +
        '48 hours at most), reporting the table, the rows and the space; then an incremental vacuum gives the free ' +
        'space back, and the largest tables are measured again (Database card below).',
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
        const r = await u.pruneBudgetSamples();
        parts.push(r.summary);
        if (r.removed.some((t) => t.rows > 0)) changed = true;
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
