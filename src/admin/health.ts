/**
 * "Is LegendKeeper reachable, is the key's role right, is the plan paid?" for the Overview page. Two cached reads at
 * the dashboard's own priority (P0), at most once a minute however many dashboards are open. W7a.5 (ADR 0145): sent
 * through the project's own client and governor (`callOp`), now that the job engine is gone.
 */
import type { LkClient } from '../lk/index.js';
import { callOp } from '../lk/lk-call.js';
import { requireOperation } from '../lk/registry.js';

export interface Health {
  readonly checkedAt: number;
  readonly reachable: boolean | null;
  readonly projectName: string | null;
  readonly keyRole: 'ADMIN' | 'MEMBER' | 'unknown';
  /** `ok`, `unpaid` (402 PAID_PLAN_REQUIRED) or `unknown`. */
  readonly plan: 'ok' | 'unpaid' | 'unknown';
  readonly note: string | null;
}

const TTL_MS = 60_000;

/** One cached check per project (v2 A1: each project has its own key, so its own answer). */
export function createHealthCheck(clientOf: (projectId: string) => LkClient | undefined, now: () => number) {
  const cache = new Map<string, Health>();
  const inFlight = new Map<string, Promise<Health>>();

  const probe = async (project: string): Promise<Health> => {
    let reachable: boolean | null = null;
    let projectName: string | null = null;
    let keyRole: Health['keyRole'] = 'unknown';
    let plan: Health['plan'] = 'unknown';
    let note: string | null = null;
    const prefix = `lkb.health.${now().toString(36)}`;
    try {
      const lk = clientOf(project);
      if (!lk)
        throw Object.assign(new Error('The project has no LegendKeeper client now.'), {
          code: 'PROJECT_UNAVAILABLE',
        });
      const p = await callOp(
        lk,
        requireOperation('getProject'),
        {},
        { priority: 'P0', requestIdPrefix: prefix },
      );
      reachable = true;
      plan = 'ok';
      projectName = ((p as { name?: unknown } | undefined)?.name as string | undefined) ?? null;
      try {
        const m = await callOp(
          lk,
          requireOperation('listMembers'),
          {},
          {
            priority: 'P0',
            requestIdPrefix: `${prefix}.m`,
          },
        );
        // LegendKeeper shows member emails to ADMIN keys only: the cheapest honest probe of the key's role.
        const members = ((m as { data?: { email?: unknown }[] } | undefined)?.data ?? []) as {
          email?: unknown;
        }[];
        if (members.some((x) => typeof x.email === 'string')) keyRole = 'ADMIN';
        else if (members.length > 0) keyRole = 'MEMBER';
      } catch (e) {
        const code = (e as { code?: string }).code;
        note = `The key’s role could not be checked${code ? ` (${code})` : ''}.`;
      }
    } catch (e) {
      // A LegendKeeper error carries its code and status itself (BridgeLkError).
      const lk = e as { code?: string; status?: number };
      const code = lk.code;
      if (code === 'PROJECT_UNAVAILABLE' || code === 'UNKNOWN_PROJECT') {
        note = (e as Error).message;
      } else if (lk?.code === 'PAID_PLAN_REQUIRED' || lk?.status === 402) {
        reachable = true;
        plan = 'unpaid';
        note = 'LegendKeeper says the project owner needs a paid plan.';
      } else if (lk?.status === 401 || lk?.status === 403) {
        reachable = true;
        note = 'LegendKeeper refused the key.';
      } else if (code === 'BUDGET_EXHAUSTED' || lk?.code === 'BUDGET_WAIT') {
        note = 'The health check is waiting for request budget.';
      } else if (typeof lk?.status === 'number') {
        // Any HTTP answer means LegendKeeper is there.
        reachable = true;
        note = `LegendKeeper answered the health check with an error (${lk.status}).`;
      } else {
        reachable = false;
        note = 'LegendKeeper could not be reached.';
      }
    }
    const h: Health = { checkedAt: now(), reachable, projectName, keyRole, plan, note };
    cache.set(project, h);
    return h;
  };

  const check = async (project: string, refresh = false): Promise<Health> => {
    const cached = cache.get(project);
    if (!refresh && cached && now() - cached.checkedAt < TTL_MS) return cached;
    let p = inFlight.get(project);
    if (!p) {
      p = probe(project).finally(() => inFlight.delete(project));
      inFlight.set(project, p);
    }
    return p;
  };
  /** PERF-4 (issue #279, part 3): the last known state, however old, without asking LegendKeeper; null if never checked. */
  const known = (project: string): Health | null => cache.get(project) ?? null;
  return Object.assign(check, { known });
}
