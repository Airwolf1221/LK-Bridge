/**
 * Public surface of `src/maintenance` (docs/maintenance.md): the job registry, the scheduler, and the owner commands.
 *
 * ```ts
 * const maintenance = createMaintenance({ db, projects, policy, clock, settings });
 * maintenance.start();
 * await maintenance.stop();       // on shutdown
 * maintenance.commands            // owner commands for the admin routes (never for MCP)
 * ```
 */
import type { MaintenanceSettings } from '../config/maintenance.js';
import type { Db } from '../db/open.js';
import type { DatabaseUpkeep } from './database.js';
import type { Clock } from '../lk/index.js';
import type { ProjectRegistry, ProjectsRuntime } from '../projects/registry.js';
import type { Policy } from '../policy/index.js';
import { createMaintenanceCommands, type MaintenanceCommands } from './commands.js';
import { builtinJobs } from './jobs.js';
import { MaintenanceScheduler } from './scheduler.js';
import type { MaintenanceJobDef } from './types.js';

export interface Maintenance {
  readonly scheduler: MaintenanceScheduler;
  readonly commands: MaintenanceCommands;
  /** OPS2 (ADR 0112): the database's prunes, vacuum and measurement, when the runtime built it. */
  readonly upkeep: DatabaseUpkeep | null;
  start(): void;
  /** CR-2026-11-R3 (fix A): `waitMs` bounds the wait for runs in flight (a restart). */
  stop(waitMs?: number): Promise<void>;
}

export interface CreateMaintenanceOptions {
  readonly db: Db;
  /** Every project's governor, and which projects are served (v2 A1). */
  readonly projects: ProjectsRuntime & Partial<Pick<ProjectRegistry, 'clients'>>;
  readonly policy: Policy;
  readonly clock: Clock;
  readonly settings: MaintenanceSettings;
  readonly log?: {
    warn(o: Record<string, unknown>, m: string): void;
    info?(o: Record<string, unknown>, m: string): void;
  };
  /** OPS2 (ADR 0112): the database's prunes, vacuum and measurement (`database-prune`, the Database card). */
  readonly upkeep?: DatabaseUpkeep;
  /** Test seam: extra job definitions registered after the built-in ones. */
  readonly extraJobs?: readonly MaintenanceJobDef[];
}

export function createMaintenance(o: CreateMaintenanceOptions): Maintenance {
  const scheduler = new MaintenanceScheduler({
    db: o.db,
    projects: o.projects,
    clock: o.clock,
    settings: o.settings,
    jobs: [
      ...builtinJobs({
        projects: o.projects,
        db: o.db,
        ...(o.upkeep ? { upkeep: o.upkeep } : {}),
        connections: o.policy.connections,
      }),
      ...(o.extraJobs ?? []),
    ],
    ...(o.log ? { log: o.log } : {}),
  });
  return {
    scheduler,
    commands: createMaintenanceCommands({ scheduler, store: o.policy.store }),
    upkeep: o.upkeep ?? null,
    start: () => scheduler.start(),
    stop: async (waitMs?: number) => {
      await scheduler.stop(waitMs);
    },
  };
}

export { MaintenanceScheduler, MaintenanceError, type MaintenanceErrorCode } from './scheduler.js';
export { createMaintenanceCommands, type MaintenanceCommands } from './commands.js';
export { builtinJobs, PLACEHOLDER_IDS } from './jobs.js';
export {
  scheduleSchema,
  parseSchedule,
  nextRun,
  nextDailyRun,
  describeSchedule,
  londonOffsetMinutes,
  londonToUtc,
  type Schedule,
} from './schedule.js';
export type {
  MaintenanceJobDef,
  MaintenanceJobView,
  MaintenanceContext,
  MaintenanceResult,
  RunView,
  RunOutcome,
  RunTrigger,
  ProjectRunLine,
} from './types.js';
