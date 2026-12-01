/**
 * The Snapshots page's API (v2 E1a, ADR 0042; docs/dashboard.md › Snapshots), behind the owner session and CSRF like
 * every admin route:
 *
 * - `GET /snapshots`: the store (its size, the deduplication ratio, the disk's free space against the minimum), the
 *   project's snapshots, runs, findings (missing or damaged pieces) and notices, the next full snapshot's estimate, the
 *   restores proposed, the rehearsals, the snapshot jobs' schedules and the nightly database copies with their age.
 * - `GET /snapshots/pages` and `GET /snapshots/pages/:pageId`: the pages the snapshots hold (a deleted page too) and one
 *   page's history, newest first, piece by piece. Free: the bridge's own index. The 25 November 2026 freeze (ADR 0042
 *   amendment 2): both from the page index, paged (`limit`, `cursor`: the previous answer's `next`), the list filtered
 *   on the server (`q`: name contains; `branch`: the first index below the root, by id); never every snapshot.
 *
 * `GET /snapshots` never waits on a running snapshot (ADR 0042 amendment 2): the stored list, the store's usage as last
 * measured (the walk is background work), the missing pieces recorded when each snapshot was indexed, and the running
 * full snapshot's progress (`running`: pages done of the total). A request whose client has gone stops (ADR 0061
 * amendment 2).
 * - `GET /snapshots/diff`: one piece's Markdown diff between a snapshot and the page now (a few reads at P1) or between
 *   two snapshots (free).
 * - `POST /snapshots/full`: a full snapshot of the project now (the nightly one runs on its own);
 *   `POST /snapshots/runs/:id/abandon`: stops an interrupted run for good.
 * - `POST /snapshots/restore` and `POST /snapshots/restore-image`: "Propose a restore". ALWAYS a proposal, approved as
 *   normal on the Proposals page; `dryRun` shows the plan without proposing.
 * - `POST /snapshots/rehearsals/plan`, `POST /snapshots/rehearsals`, `POST /snapshots/rehearsals/:id/delete-root`: the
 *   restore rehearsal into a sandbox project's throwaway root (its estimate first; the owner starts it).
 *
 * Every change is audited (`snapshots.full`, `snapshots.abandon`, `snapshots.restore`, `snapshots.rehearsal`,
 * `snapshots.rehearsal_delete_root`).
 */
import * as z from 'zod';
import { isHiddenDocument } from '../../documents/hidden.js';
import { ResumeError } from '../../resume/service.js';
import { diffText } from '../../snapshots/diff.js';
import { documentsOf, historyOf, pieceNow, pieceThen } from '../../snapshots/history.js';

/** v3 F2: at most this many missing pieces are listed per snapshot (the rest are counted). */
const MISSING_SHOWN = 200;
import { imageRestoreDeps, restoreImage } from '../../snapshots/image-restore.js';
import type { Rehearsals } from '../../snapshots/rehearsal.js';
import { RestoreError } from '../../snapshots/restore.js';
import type { Restores } from '../../snapshots/restores.js';
import type { SnapshotService } from '../../snapshots/service.js';
import { AdminHttpError } from '../http.js';
import {
  closedSignal,
  limitSchema,
  ownerConfirmedOrigin,
  parseInput,
  projectParam,
  stopIfClosed,
  type Register,
} from './util.js';

const PAGE_ID = z.string().regex(/^[a-z][0-9a-z]{5,31}$/, 'a LegendKeeper resource id');
const SNAPSHOT_ID = z.string().regex(/^\d{8}T\d{6}Z-(full|change|daily)-[0-9a-f]{1,32}$/, 'a snapshot id');
const ASSET_ID = z.string().min(1).max(64);
const projectQuery = z.object({ project: projectParam });
/** A keyset cursor (the previous answer's `next`). */
const CURSOR = z.string().min(1).max(400).optional();
const pieceQuery = z.object({
  piece: z.enum(['resource', 'sidebar', 'document']).optional(),
  ref: z.string().min(1).max(64).optional(),
});
const SNAPSHOT_JOBS = ['snapshot-full', 'snapshot-prune', 'snapshot-verify'];

interface Services {
  readonly svc: SnapshotService;
  readonly restores: Restores;
  readonly rehearsals: Rehearsals;
}

/** A refusal from the snapshot code, as a 409 with its code (never a 500). */
function refusal(e: unknown): never {
  if (e instanceof RestoreError) throw new AdminHttpError(409, e.code, e.message, e.details);
  throw e;
}

export const registerSnapshots: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;
  const services = (): Services => {
    if (!rt.snapshots || !rt.restores || !rt.rehearsals)
      throw new AdminHttpError(503, 'SNAPSHOTS_UNAVAILABLE', 'Snapshots are not running in this bridge.');
    return { svc: rt.snapshots, restores: rt.restores, rehearsals: rt.rehearsals };
  };
  const audit = (action: string, target: string, after?: unknown) =>
    rt.policy.store.audit('owner', action, target, undefined, after);
  const pageName = (projectId: string, pageId: string): string | null => {
    try {
      return rt.tree.queries.node(projectId, pageId).data?.rawName ?? null;
    } catch {
      return null;
    }
  };
  const sandboxes = () =>
    rt.projects
      .list()
      .filter((p) => p.isSandbox && p.id)
      .map((p) => ({ name: p.name, id: p.id, active: p.status === 'active' }));
  const jobs = () =>
    SNAPSHOT_JOBS.map((id) => {
      try {
        const j = rt.maintenance.commands.get('owner', id);
        return {
          id: j.id,
          name: j.name,
          enabled: j.enabled,
          scheduleText: j.scheduleText,
          nextRunAt: (j as { nextRunAt?: number | null }).nextRunAt ?? null,
          lastRun: (j as { lastRun?: unknown }).lastRun ?? null,
        };
      } catch {
        return null;
      }
    }).filter((j) => j !== null);

  api.get('/snapshots', async (req, reply) => {
    const signal = closedSignal(reply);
    const q = parseInput(
      z.object({
        project: projectParam,
        kind: z.enum(['full', 'change']).optional(),
        limit: limitSchema(100, 1000),
      }),
      req.query,
    );
    const project = ctx.project(q.project);
    const { svc, restores } = services();
    const [overview, backups] = await Promise.all([svc.overview(project.id), svc.databaseBackups()]);
    stopIfClosed(signal);
    // v3 F2 (ADR 0049 decision 4): a partial snapshot lists its missing pieces (page, piece, reference, reason). ADR 0042
    // amendment 2: recorded when it was indexed (before, its gzipped manifest was read and parsed on every list); `null`
    // with `missingPending` while the backfill has not listed an older snapshot's yet.
    const rows = svc.index.snapshots(project.id, { ...(q.kind ? { kind: q.kind } : {}), limit: q.limit });
    const snapshots = rows.map((row) => {
      if (row.missing === 0) return row;
      const m = svc.index.missingOf(row.id, { limit: MISSING_SHOWN });
      if (!m) return { ...row, missingPieces: null, missingPending: true };
      return {
        ...row,
        missingPieces: m.pieces,
        ...(m.total > MISSING_SHOWN ? { missingMore: m.total - MISSING_SHOWN } : {}),
      };
    });
    // The running full snapshot's progress (pages done of the total), from its run row: it never waits on the run.
    const run = svc.index.runningRun(project.id, 'full');
    return {
      project: project.name,
      overview,
      running: run
        ? {
            id: run.id,
            trigger: run.trigger,
            done: run.done,
            total: run.total,
            startedAt: run.startedAt,
            updatedAt: run.updatedAt,
          }
        : null,
      snapshots,
      restores: restores.list(project.id, { limit: 50 }),
      rehearsals: svc.index.rehearsals(project.id, 50),
      sandboxes: sandboxes(),
      jobs: jobs(),
      backups,
      now: ctx.now(),
    };
  });

  /**
   * The pages the snapshots hold (by name), newest first, one page of results at a time (`next`: the cursor of the
   * following one). A page deleted since is listed with `deleted`. From the page index (ADR 0042 amendment 2).
   */
  api.get('/snapshots/pages', (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        q: z.string().max(200).optional(),
        branch: PAGE_ID.optional(),
        limit: limitSchema(50, 200),
        cursor: CURSOR,
      }),
      req.query,
    );
    const project = ctx.project(q.project);
    const { svc } = services();
    const r = svc.pages.list(project.id, {
      ...(q.q?.trim() ? { query: q.q.trim() } : {}),
      ...(q.branch ? { branch: q.branch } : {}),
      limit: q.limit,
      ...(q.cursor ? { cursor: q.cursor } : {}),
    });
    return {
      project: project.name,
      pages: r.pages,
      next: r.next,
      branches: svc.pages.branches(project.id),
      index: svc.pages.status(project.id),
    };
  });

  /**
   * One page's snapshots, newest first, piece by piece (free), `limit` at a time (`next`: the cursor of the older ones),
   * and the documents its snapshots know. Reads only this page's rows of the snapshots shown (ADR 0042 amendment 2).
   */
  api.get('/snapshots/pages/:pageId', (req) => {
    const { pageId } = parseInput(z.object({ pageId: PAGE_ID }), req.params);
    const q = parseInput(
      projectQuery.merge(pieceQuery).extend({ limit: limitSchema(50, 500), cursor: CURSOR }),
      req.query,
    );
    const project = ctx.project(q.project);
    const { svc, restores } = services();
    const live = pageName(project.id, pageId);
    const known = svc.pages.page(project.id, pageId);
    // A page the backfill has not reached yet: its latest named row, from this page's own rows.
    const named =
      known || live
        ? null
        : (svc.index
            .pageHistory(project.id, pageId, { limit: 50 })
            .find((r) => r.name && r.piece !== 'document') ?? null);
    if (!live && !known && !named)
      throw new AdminHttpError(404, 'NOT_FOUND', `No snapshot holds the page ${pageId}.`);
    const f = q.piece ? { piece: q.piece, ...(q.ref ? { ref: q.ref } : {}) } : {};
    return {
      project: project.name,
      page: { id: pageId, name: live ?? known?.name ?? named?.name ?? pageId, live: live !== null },
      documents: [...documentsOf(svc, project.id, pageId)].map(([id, name]) => ({ id, name })),
      history: historyOf(svc, project.id, pageId, f, q.limit, q.cursor),
      restores: restores.list(project.id, { pageId, limit: 20 }),
    };
  });

  /** A piece's diff: `from` a snapshot `to` another (free) or to the page now (`to` left out: a few reads at P1). */
  api.get('/snapshots/diff', async (req, reply) => {
    const signal = closedSignal(reply);
    const q = parseInput(
      z
        .object({ project: projectParam, page: PAGE_ID, from: SNAPSHOT_ID, to: SNAPSHOT_ID.optional() })
        .merge(pieceQuery)
        .refine((v) => v.piece !== undefined, 'piece is required')
        .refine((v) => v.piece !== 'document' || v.ref !== undefined, 'a document needs ref (its id)'),
      req.query,
    );
    const project = ctx.project(q.project);
    const { svc } = services();
    const f = { piece: q.piece!, ...(q.ref ? { ref: q.ref } : {}) };
    try {
      const hidden = rt?.hiddenDocument ?? isHiddenDocument;
      if (f.piece === 'document') {
        const doc = rt?.tree.queries.node(project.id, q.page).data?.documents.find((d) => d.id === f.ref);
        if (doc && hidden(doc.name)) throw new RestoreError('HIDDEN_DOCUMENT', 'This document is hidden.');
      }
      const before = await pieceThen(svc, project.id, q.page, f, q.from, hidden);
      let after: string;
      let reads = 0;
      if (q.to) after = await pieceThen(svc, project.id, q.page, f, q.to, hidden);
      else {
        // ADR 0061 amendment 2: a closed request's reads leave the governor's queue.
        const now = await pieceNow(svc, project.id, q.page, f, signal, hidden);
        after = now.text;
        reads = now.reads;
      }
      stopIfClosed(signal);
      if (before === '(hidden document)' || after === '(hidden document)')
        throw new RestoreError('HIDDEN_DOCUMENT', 'This document is hidden.');
      const d = diffText(before, after);
      return {
        project: project.name,
        page: q.page,
        piece: q.piece,
        ref: q.ref ?? null,
        from: q.from,
        to: q.to ?? 'now',
        identical: d.identical,
        added: d.diff.added,
        removed: d.diff.removed,
        diff: d.diff,
        text: d.text,
        before,
        after,
        reads,
      };
    } catch (e) {
      refusal(e);
    }
  });

  /** A full snapshot of the project now; it runs in the background (the page follows its run). */
  api.post('/snapshots/full', async (req, reply) => {
    const q = parseInput(projectQuery, req.query);
    const project = ctx.project(q.project);
    const { svc } = services();
    const running = svc.index.runningRun(project.id, 'full');
    const done = svc.full(project.id, 'manual');
    done.catch(() => undefined); // a failure is recorded on the run
    // Answer once the run is recorded (or refused, or already finished).
    const first = await Promise.race([
      done.then((r) => ({ finished: r })),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 300)),
    ]);
    const run = svc.index.runs(project.id, 1)[0] ?? null;
    audit('snapshots.full', project.id, { continued: running?.id ?? null, run: run?.id ?? null });
    return reply.code(202).send({
      project: project.name,
      run,
      ...(first ? { outcome: first.finished } : {}),
    });
  });

  api.post('/snapshots/runs/:id/abandon', (req) => {
    const { id } = parseInput(z.object({ id: z.string().regex(/^run_[0-9a-f]{16}$/) }), req.params);
    parseInput(z.object({ confirm: z.literal(true) }), req.body);
    const { svc } = services();
    if (!svc.abandonRun(id)) throw new AdminHttpError(409, 'NOT_RUNNING', 'That run is not running.');
    audit('snapshots.abandon', id);
    return { run: svc.index.run(id) };
  });

  /**
   * v3 F2 (ADR 0049 decision 6): "Finish" a recreate that stopped part-way: the same request again, planning only what
   * the page it made still lacks. v3 F12 (ADR 0081): the owner confirms it and it runs at once as one job (no proposal).
   * Audited `snapshots.finish_recreate`.
   */
  api.post('/snapshots/restores/:id/finish', async (req) => {
    const q = parseInput(projectQuery, req.query);
    const { id } = parseInput(z.object({ id: z.string().regex(/^rst_[0-9a-f]{16}$/) }), req.params);
    const project = ctx.project(q.project);
    const { restores } = services();
    try {
      // v3 F3d (ADR 0058): the same mechanism as Resume on the Jobs page: the recreate's job (when it has one that can
      // be resumed) is resumed, which finishes it exactly as before (only what is missing, as a proposal).
      const resume = ctx.deps.runtime.resume;
      const jobId = restoreJob(ctx.deps.runtime.policy, restores, project.id, id);
      if (resume && jobId && resume.view(project.id, jobId).resumable) {
        const r = await resume.resume(
          project.id,
          jobId,
          { kind: 'owner' },
          ownerConfirmedOrigin('snapshots.finish_recreate'),
        );
        if (r.status === 'nothing_to_do') return { status: 'nothing_to_do', summary: r.summary };
        if (r.status === 'proposal_captured') {
          audit('snapshots.finish_recreate', r.proposalId, { project: project.id, restoreId: id, jobId });
          return { status: 'proposal_captured', proposalId: r.proposalId, summary: r.summary };
        }
        if (r.status === 'submitted') {
          audit('snapshots.finish_recreate', r.newJobId, { project: project.id, restoreId: id, jobId });
          return { status: 'submitted', jobId: r.newJobId, summary: r.summary };
        }
      }
      const r = await restores.finish(
        project.id,
        id,
        ownerConfirmedOrigin('snapshots.finish_recreate'),
        'owner',
      );
      if (r.status === 'nothing_to_do') return { status: 'nothing_to_do', summary: r.plan.summary };
      if (r.status === 'submitted') {
        audit('snapshots.finish_recreate', r.jobId, { project: project.id, restoreId: id, jobId: r.jobId });
        return { status: 'submitted', jobId: r.jobId, summary: r.summary };
      }
      audit('snapshots.finish_recreate', r.proposalId, { project: project.id, restoreId: id });
      return { status: 'proposal_captured', proposalId: r.proposalId, summary: r.summary };
    } catch (e) {
      if (e instanceof RestoreError) throw new AdminHttpError(409, e.code, e.message, e.details);
      if (e instanceof ResumeError) throw new AdminHttpError(409, e.code, e.message, e.details);
      throw e;
    }
  });

  api.post('/snapshots/restore', async (req) => {
    const q = parseInput(projectQuery, req.query);
    const b = parseInput(
      z
        .object({
          page: PAGE_ID,
          snapshot: SNAPSHOT_ID,
          scope: z.enum(['page', 'sidebar', 'document', 'deleted']),
          document: z.string().min(1).max(64).optional(),
          mode: z.enum(['auto', 'undelete', 'recreate']).optional(),
          ids: z.enum(['original', 'new']).optional(),
          parent: PAGE_ID.optional(),
          dryRun: z.boolean().optional(),
          // v3 F12 (ADR 0081): the owner's confirmation in the dialog; the restore then runs at once.
          confirm: z.literal(true).optional(),
        })
        .strict()
        .refine((v) => v.scope !== 'document' || v.document !== undefined, 'scope "document" needs document')
        .refine((v) => v.dryRun === true || v.confirm === true, 'a restore needs confirm: true (or dryRun)'),
      req.body,
    );
    const project = ctx.project(q.project);
    const { restores } = services();
    const input = {
      projectId: project.id,
      pageId: b.page,
      snapshotId: b.snapshot,
      scope: b.scope,
      ...(b.document ? { documentId: b.document } : {}),
      ...(b.mode ? { mode: b.mode } : {}),
      ...(b.ids ? { ids: b.ids } : {}),
      ...(b.parent ? { parentId: b.parent } : {}),
    } as const;
    try {
      const plan = await restores.plan(input);
      const view = {
        page: plan.page,
        scope: plan.scope,
        mode: plan.mode ?? null,
        snapshot: {
          id: plan.snapshot.id,
          takenAt: plan.snapshot.takenAt,
          kind: plan.snapshot.kind,
        },
        summary: plan.summary,
        pieces: plan.pieces.map((p) => ({ label: p.label, diff: p.diff })),
        writes: plan.steps.filter((s) => !s.op.startsWith('bridge.')).length,
        lost: plan.lost,
        kept: plan.kept,
        notRestored: plan.notRestored,
        warnings: plan.warnings,
        idMap: plan.idMap ?? null,
        followUp: plan.followUp ?? null,
        reads: plan.reads,
        // v2 E5.5: how long it should take once approved, and the figures used.
        estimate: plan.estimate ?? null,
      };
      if (plan.empty) return { status: 'nothing_to_do', plan: view };
      if (b.dryRun) return { status: 'dry_run', plan: view };
      const r = await restores.propose(input, ownerConfirmedOrigin('snapshots.restore'), 'owner', plan);
      if (r.status === 'nothing_to_do') return { status: 'nothing_to_do', plan: view };
      if (r.status === 'submitted') {
        audit('snapshots.restore', r.jobId, {
          project: project.id,
          page: b.page,
          snapshot: b.snapshot,
          scope: b.scope,
          restoreId: r.restoreId,
          jobId: r.jobId,
        });
        return { status: 'submitted', jobId: r.jobId, restoreId: r.restoreId, plan: view };
      }
      audit('snapshots.restore', r.proposalId, {
        project: project.id,
        page: b.page,
        snapshot: b.snapshot,
        scope: b.scope,
        restoreId: r.restoreId,
      });
      return {
        status: 'proposal_captured',
        proposalId: r.proposalId,
        restoreId: r.restoreId,
        ...(r.canonical ? { canonical: r.canonical } : {}),
        plan: view,
      };
    } catch (e) {
      refusal(e);
    }
  });

  /**
   * A deleted image back as a NEW asset (new URL), from the bridge's server copy; with `updateReferences` (the owner's
   * tick) the same job updates the pages that showed the old URL. v3 F12 (ADR 0081): confirmed by the owner, it runs at
   * once as one job (no proposal).
   */
  api.post('/snapshots/restore-image', async (req) => {
    const q = parseInput(projectQuery, req.query);
    const b = parseInput(
      z
        .object({
          snapshot: SNAPSHOT_ID,
          asset: ASSET_ID,
          updateReferences: z.boolean().default(false),
          dryRun: z.boolean().optional(),
          confirm: z.literal(true).optional(),
        })
        .strict()
        .refine(
          (v) => v.dryRun === true || v.confirm === true,
          'an image restore needs confirm: true (or dryRun)',
        ),
      req.body,
    );
    const project = ctx.project(q.project);
    const { svc } = services();
    if (!rt.images)
      throw new AdminHttpError(503, 'IMAGES_UNAVAILABLE', 'The image pipeline is not available.');
    try {
      const r = await restoreImage(
        imageRestoreDeps({
          svc,
          engine: rt.engine,
          images: rt.images,
          assets: rt.assets,
          tree: rt.tree,
          projectId: project.id,
        }),
        {
          projectId: project.id,
          snapshotId: b.snapshot,
          assetId: b.asset,
          updateReferences: b.updateReferences,
        },
        ownerConfirmedOrigin('snapshots.restore_image'),
        { ...(b.dryRun ? { dryRun: true } : {}) },
      );
      if (r.status !== 'dry_run')
        audit('snapshots.restore', r.jobId ?? r.proposalId ?? b.asset, {
          project: project.id,
          asset: b.asset,
          snapshot: b.snapshot,
          scope: 'image',
          updateReferences: b.updateReferences,
        });
      return r;
    } catch (e) {
      refusal(e);
    }
  });

  /** A rehearsal's plan: the pages, what they cover and its estimate (no request to LegendKeeper). */
  api.post('/snapshots/rehearsals/plan', async (req) => {
    const b = parseInput(
      z
        .object({
          target: z.string().min(1).max(64),
          snapshot: SNAPSHOT_ID,
          mode: z.enum(['sampled', 'full']),
          max: z.number().int().min(1).max(500).optional(),
        })
        .strict(),
      req.body,
    );
    const { rehearsals } = services();
    try {
      const { plan } = await rehearsals.plan({
        targetProject: b.target,
        snapshotId: b.snapshot,
        mode: b.mode,
        ...(b.max ? { max: b.max } : {}),
      });
      return { plan };
    } catch (e) {
      refusal(e);
    }
  });

  /**
   * Starts a rehearsal (the owner's job): it runs in the background, and its row records its progress and results.
   * ADR 0081: no fresh code (CR-2026-11-R4 had asked one).
   */
  api.post('/snapshots/rehearsals', async (req, reply) => {
    const b = parseInput(
      z
        .object({
          target: z.string().min(1).max(64),
          snapshot: SNAPSHOT_ID,
          mode: z.enum(['sampled', 'full']),
          keep: z.boolean().default(false),
          max: z.number().int().min(1).max(500).optional(),
          confirm: z.literal(true),
        })
        .strict(),
      req.body,
    );
    const { rehearsals } = services();
    try {
      const row = await rehearsals.start({
        targetProject: b.target,
        snapshotId: b.snapshot,
        mode: b.mode,
        keep: b.keep,
        by: 'owner',
        ...(b.max ? { max: b.max } : {}),
      });
      audit('snapshots.rehearsal', row.id, {
        target: row.projectId,
        source: row.sourceProjectId,
        snapshot: row.snapshotId,
        mode: row.mode,
        keep: row.keep,
      });
      return reply.code(202).send({ rehearsal: row });
    } catch (e) {
      refusal(e);
    }
  });

  api.get('/snapshots/rehearsals/:id', (req) => {
    const { id } = parseInput(z.object({ id: z.string().regex(/^rh_[0-9a-f]{16}$/) }), req.params);
    const { svc } = services();
    const row = svc.index.rehearsal(id);
    if (!row) throw new AdminHttpError(404, 'NOT_FOUND', `No rehearsal ${id}.`);
    return { rehearsal: row };
  });

  /** Deletes a kept rehearsal's root (and everything under it), and its asset folder. */
  api.post('/snapshots/rehearsals/:id/delete-root', async (req) => {
    const { id } = parseInput(z.object({ id: z.string().regex(/^rh_[0-9a-f]{16}$/) }), req.params);
    parseInput(z.object({ confirm: z.literal(true) }), req.body);
    const { rehearsals } = services();
    try {
      const row = await rehearsals.deleteRoot(id);
      audit('snapshots.rehearsal_delete_root', id, { root: row.rootId, state: row.rootState });
      return { rehearsal: row };
    } catch (e) {
      refusal(e);
    }
  });
};

/** v3 F3d (ADR 0058): the job a restore's proposal ran as, when it has one. */
function restoreJob(
  policy: { readonly proposals: { get(id: string): { readonly jobId: string | null } | undefined } },
  restores: {
    record(
      projectId: string,
      id: string,
    ): { readonly proposalId: string | null; readonly jobId: string | null } | null;
  },
  projectId: string,
  restoreId: string,
): string | null {
  const rec = restores.record(projectId, restoreId);
  if (rec?.jobId) return rec.jobId; // v3 F12: a restore that ran at once
  if (!rec?.proposalId) return null;
  return policy.proposals.get(rec.proposalId)?.jobId ?? null;
}
