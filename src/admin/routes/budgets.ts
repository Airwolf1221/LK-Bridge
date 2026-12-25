import * as z from 'zod';
import { listBudgetSamples, type BudgetSampleView } from '../../maintenance/budget-samples.js';
import { TIER_IDS } from '../../lk/registry-types.js';
import { redactDeep } from '../redact.js';
import { AdminHttpError } from '../http.js';
import { budgetPayload } from '../stream.js';
import { dayFloorsShape, reserveFloorsShape } from '../runtime-settings.js';
import { confirmBody, limitSchema, parseInput, projectParam, type Register } from './util.js';

interface Point {
  at: number;
  tiers: Record<string, { used: number; limit: number | null }>;
  queues: Record<string, number>;
}

/** Folds the samples (every five minutes; every 10 seconds before LEFT-2) into at most `points` buckets: the busiest value in each bucket, so spikes survive. */
export function bucketSamples(
  samples: readonly BudgetSampleView[],
  since: number,
  until: number,
  points: number,
) {
  const bucketMs = Math.max(10_000, Math.ceil((until - since) / points / 10_000) * 10_000);
  const buckets = new Map<number, Point>();
  for (const s of samples) {
    const key = Math.floor((s.at - since) / bucketMs);
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { at: since + key * bucketMs, tiers: {}, queues: {} }));
    for (const [tier, t] of Object.entries(s.tiers ?? {})) {
      const cur = b.tiers[tier];
      if (!cur || t.used > cur.used) b.tiers[tier] = { used: t.used, limit: t.limit };
    }
    for (const [c, n] of Object.entries(s.queues ?? {})) b.queues[c] = Math.max(b.queues[c] ?? 0, n);
  }
  return { bucketMs, points: [...buckets.entries()].sort(([a], [b]) => a - b).map(([, p]) => p) };
}

export const registerBudgets: Register = (api, ctx) => {
  const { projects, envConfig } = ctx.deps.runtime;
  const { db } = ctx.deps.runtime.policy.store;
  const { actions, now } = ctx;
  const clientOf = (project: { id: string; name: string }) => {
    const lk = projects.anyClient(project.id);
    if (!lk) {
      throw new AdminHttpError(409, 'PROJECT_UNAVAILABLE', `Project "${project.name}" has no governor now`);
    }
    return lk;
  };
  // Reserve floors are bridge-wide (every governor has the same); the default project's governor reports them.
  const floorsNow = () => {
    const g = projects.clients()[0]?.client.governor;
    if (!g) return envConfig.governor.reserveFloors;
    const f = g.settings.reserveFloors;
    return { interactive: f.P1, job: f.P2, maintenance: f.P3, bulk: f.P4 };
  };
  // v3 F9 amendment 1 (ADR 0074): the daily tier's floors, likewise bridge-wide.
  const dayFloorsNow = () => {
    const g = projects.clients()[0]?.client.governor;
    if (!g) return envConfig.governor.dayReserveFloors;
    const f = g.settings.dayReserveFloors;
    return { interactive: f.P1, job: f.P2, maintenance: f.P3, bulk: f.P4 };
  };
  const budgetQuery = z.object({
    hours: z.coerce.number().min(1).max(48).default(24),
    points: limitSchema(288, 1000),
    project: projectParam,
  });

  /** One project's budgets (each project has its own key, so its own governor and tiers; v2 A1). */
  api.get('/budgets', (req) => {
    const q = parseInput(budgetQuery, req.query);
    const p = ctx.project(q.project);
    const until = now();
    const since = until - q.hours * 3_600_000;
    const samples = listBudgetSamples(db, p.id, { since, until, limit: 50_000 });
    const live = budgetPayload(clientOf(p));
    const project = live.snapshot.tiers['project-hour'];
    return {
      project: p,
      ...(redactDeep(live) as object),
      tierOrder: TIER_IDS,
      reserveFloors: {
        current: floorsNow(),
        environment: envConfig.governor.reserveFloors,
        stored: actions.storedSettings().reserveFloors,
        // v3 F9 (ADR 0074): whether the bulk floor is set (saved here, or RESERVE_FLOOR_BULK) or follows the default.
        bulkExplicit:
          actions.storedSettings().reserveFloors?.bulk !== undefined ||
          envConfig.governor.bulkFloorSet !== null,
      },
      // v3 F9 amendment 1: the second row, the daily tier's floors (the first applies to the minute and hour tiers).
      dayReserveFloors: {
        current: dayFloorsNow(),
        environment: envConfig.governor.dayReserveFloors,
        stored: actions.storedSettings().dayReserveFloors,
      },
      // Observed (LegendKeeper's own count) against modelled (ours) for the tier other keys also draw on.
      projectDrift: project.drift,
      samples: { since, until, ...bucketSamples(samples, since, until, q.points), count: samples.length },
    };
  });

  /** Every project's budgets side by side: the live tiers and the 24 h history of each. */
  api.get('/budgets/all', (req) => {
    const q = parseInput(budgetQuery, req.query);
    const until = now();
    const since = until - q.hours * 3_600_000;
    return {
      tierOrder: TIER_IDS,
      projects: projects
        .clients()
        .filter((c) => projects.background(c.id))
        .map((c) => {
          const samples = listBudgetSamples(db, c.id, { since, until, limit: 50_000 });
          const live = budgetPayload(c.client);
          return {
            project: { id: c.id, name: c.name },
            status: projects.find(c.id)?.status ?? 'unknown',
            ...(redactDeep(live) as object),
            projectDrift: live.snapshot.tiers['project-hour'].drift,
            samples: {
              since,
              until,
              ...bucketSamples(samples, since, until, q.points),
              count: samples.length,
            },
          };
        }),
    };
  });

  api.put('/budgets/reserve-floors', (req) => {
    const body = parseInput(
      z.union([
        z.object({ reset: z.literal(true), confirm: z.literal(true) }),
        // The order (and the refusal naming both floors) is checked by the action, so its message reaches the page.
        reserveFloorsShape.and(confirmBody),
      ]),
      req.body,
    );
    if ('reset' in body) return { reserveFloors: actions.setReserveFloors(null) };
    const { confirm: _confirm, ...floors } = body;
    return { reserveFloors: actions.setReserveFloors(floors) };
  });

  /** v3 F9 amendment 1 (ADR 0074): the daily tier's floors, all four together (or back to the environment's). */
  api.put('/budgets/reserve-day-floors', (req) => {
    const body = parseInput(
      z.union([
        z.object({ reset: z.literal(true), confirm: z.literal(true) }),
        dayFloorsShape.and(confirmBody),
      ]),
      req.body,
    );
    if ('reset' in body) return { dayReserveFloors: actions.setDayReserveFloors(null) };
    const { confirm: _confirm, ...floors } = body;
    return { dayReserveFloors: actions.setDayReserveFloors(floors) };
  });
  // W7a.5 (ADR 0145): the writer pool, the locks and the writes brakes (pause, resume, drain) went with the job engine.
};
