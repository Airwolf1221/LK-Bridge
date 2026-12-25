/**
 * The budget samples behind the Budgets page's sparklines (chunk 6): one row of `budget_samples` per project every five
 * minutes (every 10 seconds before LEFT-2, #349), written by the `budget-sampler` maintenance job and pruned by `database-prune`. W7a.5 (ADR 0145) moved the
 * writer and the reader here from the job engine, unchanged in what they store; both go with the governor at W7b.
 */
import type { Db } from '../db/open.js';
import type { BudgetSnapshot } from '../lk/index.js';

export interface BudgetSampleView {
  readonly projectId: string;
  readonly at: number;
  readonly tiers: Record<
    string,
    { used: number; limit: number | null; remaining: number | null; blocked: boolean; drift: number | null }
  >;
  readonly queues: Record<string, number>;
  readonly inFlight: number;
}

/** Stores one budget sample of one project's governor (each project has its own, v2 A1). */
export function recordBudgetSample(db: Db, projectId: string, s: BudgetSnapshot): void {
  const tiers: BudgetSampleView['tiers'] = {};
  for (const [id, t] of Object.entries(s.tiers)) {
    tiers[id] = {
      used: t.used,
      limit: t.limit,
      remaining: t.remaining,
      blocked: t.blockedUntilMs !== null,
      drift: t.drift?.delta ?? null,
    };
  }
  db.prepare('INSERT INTO budget_samples (project_id, at, data) VALUES (?, ?, ?)').run(
    projectId,
    s.atMs,
    JSON.stringify({ tiers, queues: s.queues, inFlight: s.inFlight }),
  );
}

/** One project's samples in a time range, oldest first (at most 50,000). */
export function listBudgetSamples(
  db: Db,
  projectId: string,
  range: { since?: number; until?: number; limit?: number } = {},
): BudgetSampleView[] {
  const rows = db
    .prepare(
      `SELECT project_id, at, data FROM budget_samples WHERE project_id = ? AND at >= ? AND at <= ?
       ORDER BY at LIMIT ?`,
    )
    .all(
      projectId,
      range.since ?? 0,
      range.until ?? Number.MAX_SAFE_INTEGER,
      Math.min(range.limit ?? 10_000, 50_000),
    ) as { project_id: string; at: number; data: string }[];
  return rows.map((r) => {
    let data: Omit<BudgetSampleView, 'projectId' | 'at'> = { tiers: {}, queues: {}, inFlight: 0 };
    try {
      data = JSON.parse(r.data) as typeof data;
    } catch {
      // A damaged row reads as empty, as before.
    }
    return { projectId: r.project_id, at: r.at, ...data };
  });
}
