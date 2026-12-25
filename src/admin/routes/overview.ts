import * as z from 'zod';
import { ADMIN_CSRF_PURPOSE, sessionTokenOf } from '../guard.js';
import { budgetPayload } from '../stream.js';
import { redactDeep } from '../redact.js';
import type { Health } from '../health.js';
import { csv, limitSchema, parseInput, projectParam, type Register } from './util.js';
import { primarySinceOf } from '../../wiki/freeze.js';
import { Enrichment } from '../../wiki/enrichment.js';
import { Sweeps } from '../../wiki/sweep.js';
import { Feedback } from '../../wiki/feedback.js';
import { unreviewedImages } from '../../wiki/gallery-page.js';
import { unreviewedCount } from '../../wiki/review.js';
import type { DiskHealth } from '../../observability/disk.js';

/** BACKUP-1: the Overview's disk line (the free bytes stay on the server's side: the messages say them). */
function diskLine(h: DiskHealth): { state: DiskHealth['state']; messages: string[] } {
  return { state: h.state, messages: h.messages };
}

export const registerOverview: Register = (api, ctx) => {
  const { deps, now } = ctx;
  const { projects, policy, secrets } = deps.runtime;
  const { owner, config, credentials } = deps.services;

  /** Who is signed in, and the two tokens the dashboard needs: CSRF for its requests, and for the sign-out form. */
  api.get('/session', (req) => {
    const token = sessionTokenOf(req);
    return {
      authenticated: true,
      username: config.owner.username,
      csrfToken: owner.csrfToken(token, ADMIN_CSRF_PURPOSE),
      logoutCsrfToken: owner.csrfToken(token, 'logout'),
      logoutPath: '/oauth/logout',
      version: deps.version,
      publicUrl: config.publicUrl,
      totpEnabled: credentials.totpRequired(),
      // W4b.2 (ADR 0121): the wiki's mode, and when it became primary (LegendKeeper's pages say it is frozen since then).
      wikiMode: deps.runtime.config.wiki.mode,
      primarySince:
        deps.runtime.config.wiki.mode === 'primary' ? primarySinceOf(deps.runtime.wiki?.wiki()?.db) : null,
      // OPS4 (ADR 0137): in primary, the stopped nightly snapshot (the last full one kept) and the LegendKeeper-era
      // archive, for the Jobs, Maintenance and LegendKeeper-era pages; W5a.3 (ADR 0139): and the LegendKeeper jobs
      // stopped, and why.
      lkHistory: lkHistoryOf(deps.runtime.config.wiki.mode, deps.runtime.lkArchive?.session() ?? null),
    };
  });

  api.get('/overview', async (req) => {
    const q = parseInput(
      z.object({
        refresh: z.stringbool().default(false),
        project: projectParam,
        parts: csv
          .pipe(
            z.array(
              z.enum([
                'unreviewedRevisions',
                'questionsWaiting',
                'openFeedback',
                'unreviewedImages',
                'enrichment',
                'lastSweep',
              ]),
            ),
          )
          .optional(),
      }),
      req.query,
    );
    // The Overview must show a project that is not served (a refused key, a mismatched id, LegendKeeper unreachable at
    // start-up) even before its key ever proved its id: such a project has no data yet, only its status and reason.
    const view = q.project ? projects.find(q.project) : projects.defaultProject();
    if (!view) ctx.project(q.project); // throws the 400 UNKNOWN_PROJECT
    const project = { id: view!.id, name: view!.name };
    // A live refresh reads just the requested wiki counters. In particular,
    // do not run health checks or materialise the last sweep on each edit.
    const wiki = (() => {
      const svc = deps.runtime.wiki?.wiki();
      if (!svc) return null;
      let w;
      try {
        w = svc.wiki(project.name);
      } catch {
        return null;
      }
      const readers = {
        unreviewedRevisions: () => unreviewedCount(svc, w.id),
        questionsWaiting: () => svc.questions(project.name, { state: 'open', limit: 1 }).total,
        openFeedback: () => new Feedback(svc, project.name).list({ limit: 1 }).open,
        enrichment: () => new Enrichment(svc, project.name).overview(),
        lastSweep: () => new Sweeps(svc, project.name).latest(),
        unreviewedImages: () => unreviewedImages(svc, w.id),
      };
      if (q.parts) return Object.fromEntries([...new Set(q.parts)].map((key) => [key, readers[key]()]));
      return {
        name: w.name,
        mode: deps.runtime.wiki?.mode ?? 'shadow',
        primarySince: primarySinceOf(svc.db),
        ...Object.fromEntries(Object.entries(readers).map(([key, read]) => [key, read()])),
      };
    })();
    if (q.parts) return { wiki };
    const served = view!.status === 'active' && project.id !== null;
    // PERF-4 (issue #279, part 3): LegendKeeper is frozen and the wiki is the primary, so loading the Overview never
    // asks LegendKeeper or waits for it: the Health card shows the last known state, or "not checked", and only the
    // page's Refresh button (`refresh`) asks. In shadow mode the check runs as before (cached a minute).
    const askLk = deps.runtime.wiki?.mode !== 'primary' || q.refresh;
    const health: OverviewHealth = served
      ? askLk
        ? await ctx.health({ id: project.id!, name: project.name }, q.refresh)
        : (ctx.healthKnown({ id: project.id!, name: project.name }) ?? NOT_CHECKED)
      : {
          checkedAt: view!.checkedAt ?? now(),
          // A key LegendKeeper answered about (refused, unpaid, another project) means it was reachable.
          reachable: view!.keyValid !== null ? true : view!.status === 'unverified' ? false : null,
          projectName: view!.displayName,
          keyRole: 'unknown',
          plan: /paid plan/.test(view!.reason ?? '') ? 'unpaid' : 'unknown',
          note: view!.reason,
        };
    const lk = project.id ? projects.anyClient(project.id) : undefined;
    const budget = lk ? budgetPayload(lk) : null;
    const headline = ['write-min', 'key-min', 'key-hour', 'project-hour'] as const;
    return {
      project,
      // v2 A1: every project's status, so a stopped one (a refused key, a mismatched id) shows here.
      // P1 (ADR 0095): one world; the sandbox project is kept off the dashboard's views (the Projects page shows it).
      projects: projects
        .list()
        .filter((p) => !p.isSandbox)
        .map((p) => ({
          name: p.name,
          id: p.id,
          status: p.status,
          reason: p.reason,
          isDefault: p.isDefault,
          readOnly: p.readOnly,
        })),
      health,
      // W7a.5 (ADR 0145): the engine's controls, active jobs, errors, pending proposals and unknown writes went with it.
      // LEFT-2 (#349, D-23): and the writes in the last minute (only lk_draft writes to LegendKeeper now).
      budget: budget
        ? {
            queues: budget.snapshot.queues,
            // v3 F9 amendment 1 (ADR 0074): what holds each waiting class (tier, floor, when it frees).
            waits: budget.snapshot.waits ?? [],
            gauges: headline.map((t) => budget.snapshot.tiers[t]),
          }
        : null,
      // W4f (ADR 0135): the Wiki card, first on the page: since when the wiki is primary, and what waits for the owner.
      wiki,
      // v2 E1b (ADR 0043): the off-site copy's health, so a broken backup cannot go unnoticed: a broken Google
      // connection, a last good copy older than the setting (2 days), a failed copy, or a verify that found problems.
      offsite: deps.runtime.offsite ? deps.runtime.offsite.health() : null,
      // BACKUP-1 (issue #321): free space where the databases live, beside the off-site health and of its shape: amber
      // below DISK_WARN_GB, red below what a night's backup needs; nothing while there is room.
      disk: deps.runtime.disk ? diskLine(deps.runtime.disk.health()) : null,
      // OPS2: keys can now be changed from here, so the owner's own sign-in matters more: the page recommends the
      // authenticator strongly while it is off, and shows any secret-store problem and env/store key differences.
      security: (() => {
        const store = secrets.state();
        return {
          totpEnabled: credentials.totpRequired(),
          canManageKeys: projects.canManageKeys,
          storeProblem: store.problem,
          warnings: [
            ...credentials.warnings(),
            ...projects.notes,
            ...projects
              .list()
              .filter((p) => p.keyConflict !== null)
              .map((p) => `${p.name}: ${p.keyConflict}`),
            ...(store.underPrevious > 0
              ? [
                  `${store.underPrevious} secret(s) are still sealed with the previous master key: run the rotation command (runbook, "Rotating the master key").`,
                ]
              : []),
          ],
        };
      })(),
    };
  });

  api.get('/audit', (req) => {
    const q = parseInput(
      z.object({
        limit: limitSchema(50, 500),
        before: z.coerce.number().int().optional(),
        beforeId: z.coerce.number().int().positive().optional(),
        action: z.string().max(100).optional(),
      }),
      req.query,
    );
    const rows = policy.commands.listAudit('owner', {
      limit: q.limit + 1,
      ...(q.before !== undefined ? { before: q.before } : {}),
      ...(q.beforeId !== undefined ? { beforeId: q.beforeId } : {}),
      ...(q.action ? { action: q.action } : {}),
    });
    const entries = rows.slice(0, q.limit);
    return {
      entries: redactDeep(entries),
      nextBeforeId: rows.length > q.limit ? entries.at(-1)!.id : null,
    };
  });
};

/** The Overview's Health card: `checkedAt` is null when LegendKeeper has not been checked since the bridge started. */
type OverviewHealth = Omit<Health, 'checkedAt'> & { readonly checkedAt: number | null };

/** PERF-4: the Health card before the page's Refresh first asks LegendKeeper, while the wiki is primary. */
const NOT_CHECKED: OverviewHealth = {
  checkedAt: null,
  reachable: null,
  projectName: null,
  keyRole: 'unknown',
  plan: 'unknown',
  note: 'LegendKeeper is frozen, so loading this page does not check it. Refresh checks it.',
};

/**
 * W5a.3 (ADR 0139): the session's LegendKeeper history in primary (OPS4's stopped snapshot and archive); null outside
 * primary. W7a.2 (ADR 0145): the stopped jobs are gone, so it no longer lists them.
 */
function lkHistoryOf<T extends object>(mode: string, archive: T | null): T | null {
  return mode !== 'primary' ? null : archive;
}
