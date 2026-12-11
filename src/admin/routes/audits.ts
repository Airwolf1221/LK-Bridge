/**
 * Audits on the dashboard (v2 E2, ADR 0044; docs/dashboard.md): findings only, read from the snapshots.
 *
 * - the summary (by category and severity), the findings with their filters (category, code, severity, page path, new,
 *   acknowledged, gone), per-page grouping, and each finding's evidence, source snapshot and age;
 * - "Run an audit now" (reads the snapshot store and the bridge's own database; never LegendKeeper), the runs with their
 *   duration and snapshot;
 * - acknowledge (with a reason) and un-acknowledge;
 * - "Propose a fix" and "Re-check" / "Run this check now" (A1, ADR 0101: each finding says which it offers, or none and
 *   why): the only requests that read LegendKeeper, each for one finding, each audited;
 *   a fix becomes an ordinary proposal on the Proposals page, never applied by the audit;
 * - the rules editor, the tag-definition source and the audit settings: saving is audited (ADR 0081: no fresh code).
 */
import * as z from 'zod';
import { AuditError, CATEGORIES, CODES, SEVERITIES, type Audits } from '../../audits/index.js';
import { ChronologyError } from '../../chronology/index.js';
import { AdminHttpError } from '../http.js';
import {
  csv,
  limitSchema,
  ownerConfirmedOrigin,
  parseInput,
  projectParam,
  type Register,
  projectFor,
} from './util.js';

const STATUS: Readonly<Record<string, number>> = {
  NOT_FOUND: 404,
  INVALID_INPUT: 400,
  REASON_REQUIRED: 400,
  NO_FIX: 409,
  FINDING_GONE: 409,
  FIX_STALE: 409,
  FIX_NOT_APPLICABLE: 409,
  NOT_PROPOSED: 502,
  RECHECK_UNSUPPORTED: 409,
  RECHECK_TOO_MANY_PAGES: 409, // A1 (ADR 0101): details.offer is 'check'
  CHECK_RUNNING: 409,
  NO_SNAPSHOT: 409,
  CHECK_FAILED: 500,
  NOT_ALLOWABLE: 409,
  NOT_KEEPABLE: 409, // R4 B8
  NOT_OWNER: 403,
  COUNT_CHANGED: 409,
};

const idParam = z.object({ id: z.coerce.number().int().min(1) });

export const registerAudits: Register = (api, ctx) => {
  const audits = (): Audits => {
    const a = ctx.deps.runtime.audits;
    if (!a) throw new AdminHttpError(503, 'AUDITS_UNAVAILABLE', 'The audits are not running.');
    return a;
  };
  const wrap = async <T>(f: () => T | Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof AuditError)
        throw new AdminHttpError(STATUS[e.code] ?? 400, e.code, e.message, { details: e.details });
      // v2 E6 (ADR 0048): a chronology fix's refusal (an ambiguous pairing, a shape change to confirm, an event that
      // has a row after all), with its reason, as the Chronology page gives it.
      if (e instanceof ChronologyError)
        throw new AdminHttpError(409, e.code, e.message, { details: e.details });
      throw e;
    }
  };

  /** What the page needs to open: the summary, the newest run, whether one is running, the codes with findings. */
  api.get('/audits', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    const a = audits();
    const snapshots = ctx.deps.runtime.snapshots;
    const fulls = snapshots ? snapshots.index.snapshots(p.id, { kind: 'full', limit: 5 }) : [];
    const newestFull = fulls.find((s) => s.state === 'complete') ?? null;
    const cfg = a.store.config(p.id);
    return {
      project: p,
      summary: a.store.summary(p.id),
      latestRun: a.store.latestRun(p.id),
      running: a.store.runningRun(p.id),
      runs: a.store.runs(p.id, 20),
      codes: a.store.codes(p.id),
      catalogue: {
        categories: CATEGORIES,
        severities: SEVERITIES,
        codes: Object.entries(CODES).map(([code, c]) => ({ code, ...c })),
      },
      newestFullSnapshot: newestFull
        ? {
            id: newestFull.id,
            takenAt: newestFull.takenAt,
            ageMs: Math.max(0, ctx.now() - newestFull.takenAt),
          }
        : null,
      maxSnapshotAgeHours: cfg.settings.maxSnapshotAgeHours,
      now: ctx.now(),
    };
  });

  /** The findings, filtered. `group=page` adds a per-page grouping of the page of results. */
  api.get('/audits/findings', (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        category: csv.optional(),
        code: csv.optional(),
        severity: csv.optional(),
        page: z.string().max(200).optional(),
        pageId: z.string().max(64).optional(),
        new: z.enum(['true', 'false']).optional(),
        acknowledged: z.enum(['hide', 'only', 'include']).default('hide'),
        state: z.enum(['open', 'gone', 'all']).default('open'),
        limit: limitSchema(100, 500),
        offset: z.coerce.number().int().min(0).default(0),
        group: z.enum(['page']).optional(),
      }),
      req.query,
    );
    const p = ctx.project(q.project);
    const r = audits().list(p.id, {
      ...(q.category ? { category: q.category } : {}),
      ...(q.code ? { code: q.code } : {}),
      ...(q.severity ? { severity: q.severity } : {}),
      ...(q.page ? { page: q.page } : {}),
      ...(q.pageId ? { pageId: q.pageId } : {}),
      onlyNew: q.new === 'true',
      acknowledged: q.acknowledged,
      state: q.state,
      limit: q.limit,
      offset: q.offset,
    });
    const groups =
      q.group === 'page'
        ? [
            ...r.findings
              .reduce((m, f) => {
                const key = f.pageId ?? `(${f.category})`;
                const g = m.get(key) ?? {
                  pageId: f.pageId,
                  pageName: f.pageName,
                  pagePath: f.pagePath,
                  findings: [] as number[],
                };
                g.findings.push(f.id);
                m.set(key, g);
                return m;
              }, new Map<string, { pageId: string | null; pageName: string | null; pagePath: string | null; findings: number[] }>())
              .values(),
          ]
        : undefined;
    // A1 (ADR 0101): each finding says which re-check it offers (pages, check, or none with the reason).
    const a = audits();
    const findings = r.findings.map((f) => ({ ...f, recheck: a.recheckOf(p.id, f) }));
    return { project: p, ...r, findings, ...(groups ? { groups } : {}), now: ctx.now() };
  });

  api.get('/audits/findings/:id', (req) => {
    const { id } = parseInput(idParam, req.params);
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    const f = audits().store.get(p.id, id);
    if (!f) throw new AdminHttpError(404, 'NOT_FOUND', `No finding ${id}.`);
    return { project: p, finding: { ...f, recheck: audits().recheckOf(p.id, f) }, now: ctx.now() };
  });

  /** Runs an audit now, in the background (GET /audits follows it). Reads the snapshot store only. */
  api.post('/audits/run', (req) => {
    const b = parseInput(z.object({ confirm: z.literal(true), project: projectParam }), req.body);
    const p = projectFor(ctx, req, b.project);
    const a = audits();
    if (a.store.runningRun(p.id))
      throw new AdminHttpError(409, 'AUDIT_RUNNING', 'An audit of this project is already running.');
    // v3 F6a.1: owned by the runtime (a stop waits for it before the database closes).
    const run = a.run(p.id, 'manual');
    if (ctx.deps.runtime.background)
      void ctx.deps.runtime.background.track('the audit run (Run audit now)', run);
    else void run.catch(() => undefined);
    return { started: true };
  });

  api.post('/audits/findings/:id/acknowledge', async (req) => {
    const { id } = parseInput(idParam, req.params);
    const b = parseInput(
      z.object({
        confirm: z.literal(true),
        project: projectParam,
        reason: z.string().trim().min(1).max(1000),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return { finding: await wrap(() => audits().acknowledge('owner', p.id, id, b.reason)) };
  });

  /**
   * "Acknowledge all shown": the open findings the current filter matches (all of them, not one page), one reason, one
   * audited entry. `expected` is the count the owner confirmed; another count now refuses with COUNT_CHANGED.
   */
  api.post('/audits/acknowledge-shown', async (req) => {
    const b = parseInput(
      z
        .object({
          confirm: z.literal(true),
          project: projectParam,
          reason: z.string().trim().min(1).max(1000),
          expected: z.number().int().min(1).max(100_000),
          category: csv.optional(),
          code: csv.optional(),
          severity: csv.optional(),
          page: z.string().max(200).optional(),
          new: z.boolean().optional(),
        })
        .strict(),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() =>
      audits().acknowledgeShown(
        'owner',
        p.id,
        {
          ...(b.category ? { category: b.category } : {}),
          ...(b.code ? { code: b.code } : {}),
          ...(b.severity ? { severity: b.severity } : {}),
          ...(b.page ? { page: b.page } : {}),
          ...(b.new ? { onlyNew: true } : {}),
        },
        b.reason,
        b.expected,
      ),
    );
  });

  /**
   * R4 B8: "Keeps its own identity" on an `owner_identity_copy_drift` page (audited `audits.keep_identity`): silent until
   * the page's identity rows or its identity page's change. Beside F6c's "Keep it here" on the Audits page.
   */
  api.post('/audits/findings/:id/keep-identity', async (req) => {
    const { id } = parseInput(idParam, req.params);
    const b = parseInput(
      z
        .object({
          confirm: z.literal(true),
          project: projectParam,
          reason: z.string().trim().min(1).max(1000),
        })
        .strict(),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() => audits().keepIdentity('owner', p.id, id, b.reason));
  });

  api.post('/audits/findings/:id/unacknowledge', async (req) => {
    const { id } = parseInput(idParam, req.params);
    const b = parseInput(z.object({ confirm: z.literal(true), project: projectParam }), req.body);
    const p = projectFor(ctx, req, b.project);
    return { finding: await wrap(() => audits().unacknowledge('owner', p.id, id)) };
  });

  /**
   * v3 F4a (ADR 0063): "Allow this name" on a governance finding naming an external skill: the name joins the audit
   * settings' allowed names and is never reported again (its open findings go now). Audited `audits.allow_name`. Like an
   * acknowledgement it silences a report and changes nothing else; removing an allowed name is a settings change.
   */
  api.post('/audits/findings/:id/allow-name', async (req) => {
    const { id } = parseInput(idParam, req.params);
    const b = parseInput(z.object({ confirm: z.literal(true), project: projectParam }), req.body);
    const p = projectFor(ctx, req, b.project);
    return wrap(() => audits().allowName('owner', p.id, id));
  });

  /**
   * "Apply fix": re-reads the target live, then (v3 F12, ADR 0081) runs it at once as one job, the owner having confirmed
   * it in its dialog (`confirm: true`); no proposal to approve next.
   */
  api.post('/audits/findings/:id/propose-fix', async (req) => {
    const { id } = parseInput(idParam, req.params);
    const b = parseInput(
      z.object({
        confirm: z.literal(true),
        project: projectParam,
        // v2 E6 (ADR 0048): a chronology repair that turns a range into a single date (or the reverse).
        confirmShapeChange: z.boolean().optional(),
        // v3 F2.1: the owner's choice in a chronology tie: "Use this event", "Make a new event", "Pair with this row".
        eventId: z.string().min(1).max(64).optional(),
        createNew: z.boolean().optional(),
        rowId: z.string().min(1).max(64).optional(),
        // v3 F14 (ADR 0084): "Propose a fix" (one proposal to approve) rather than "Apply fix…" (one job at once).
        propose: z.boolean().optional(),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    if (b.createNew === true && b.eventId !== undefined)
      throw new AdminHttpError(400, 'INVALID_INPUT', 'createNew and eventId cannot be given together.');
    return wrap(() =>
      audits().proposeFix('owner', p.id, id, {
        ...(b.propose === true ? {} : { origin: ownerConfirmedOrigin('audits.apply_fix') }),
        ...(b.confirmShapeChange === true ? { confirmShapeChange: true } : {}),
        ...(b.eventId !== undefined ? { eventId: b.eventId } : {}),
        ...(b.createNew === true ? { createNew: true } : {}),
        ...(b.rowId !== undefined ? { rowId: b.rowId } : {}),
      }),
    );
  });

  /**
   * A1 (ADR 0101): "Re-check" reads the pages the finding involves live and runs its check again; "Run this check now"
   * (`mode: 'check'`, or a finding whose re-check is a check) runs that one check over the current snapshot.
   */
  api.post('/audits/findings/:id/recheck', async (req) => {
    const { id } = parseInput(idParam, req.params);
    const b = parseInput(
      z.object({ confirm: z.literal(true), project: projectParam, mode: z.enum(['check']).optional() }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(async () => {
      const r = await audits().recheck('owner', p.id, id, b.mode ? { mode: b.mode } : {});
      return {
        ...r,
        finding: r.finding ? { ...r.finding, recheck: audits().recheckOf(p.id, r.finding) } : null,
      };
    });
  });

  // ------------------------------------------------------------------------------------------ rules and settings

  /** The rules (the owner's, or the seeded defaults), the tag source, the settings and what the editor offers. */
  const configView = (p: { id: string; name: string }) => {
    const cfg = audits().config(p.id);
    const types = ctx.deps.runtime.registry.forProject(p.id).store.listTypes();
    const node = (id: string) => {
      try {
        return ctx.deps.runtime.tree.queries.node(p.id, id).data;
      } catch {
        return null;
      }
    };
    const src = cfg.tagSource ? node(cfg.tagSource.pageId) : null;
    return {
      project: p,
      ...cfg,
      registryTypes: types.map((t) => ({
        id: t.id,
        singular: t.singular,
        plural: t.plural,
        roles: [
          ...(t.indexTemplateId ? ['index'] : []),
          ...t.pageTemplates.filter((x) => x.templateId).map((x) => x.role),
        ],
        placementKind: t.placementKind,
      })),
      tagSourcePage: src
        ? {
            id: src.id,
            name: src.rawName,
            path: src.path.names.join(' / '),
            documents: src.documents.map((d) => ({ id: d.id, name: d.name, type: d.type })),
          }
        : null,
    };
  };

  api.get('/audits/config', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    return configView(ctx.project(q.project));
  });

  /**
   * Saves the rules, the tag source and/or the settings (`rules: null` restores the seeded defaults; a field left out is
   * kept). `confirm: true` required (ADR 0081: no fresh code), audited (`audits.set_config`, with the old and new
   * values).
   */
  api.put('/audits/config', async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    parseInput(z.object({ confirm: z.literal(true) }).loose(), body);
    const { confirm: _c, project, ...rest } = body;
    const p = projectFor(ctx, req, typeof project === 'string' ? project : undefined);
    await wrap(() => audits().setConfig('owner', p.id, rest));
    return configView(p);
  });
};
