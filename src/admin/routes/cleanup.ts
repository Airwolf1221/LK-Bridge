/**
 * I1.2 (ADR 0097, part 8): the dashboard's Clean-up page (under Quality). Reads the bridge's own data; its writes are
 * the owner's accepts of agents' proposals (one job each, If-Match, journaled under "Current-canon clean-up", with
 * Revert on the Review page: `POST /api/admin/jobs/:id/revert`).
 *
 * - `GET  /api/admin/cleanup/pages?limit&offset`: pages by their design-history score, with their open proposals.
 * - `GET  /api/admin/cleanup/findings?pageId`: one page's findings (sections, sentences, clauses, legacy provenance).
 * - `POST /api/admin/cleanup/scan`: the detection, now (it also rides the nightly audit).
 * - `GET  /api/admin/cleanup/proposals?state&pageId`: agents' proposals, with their flags and accounting.
 * - `POST /api/admin/cleanup/proposals/:id/accept` `{ keep?, confirm: true }`: accept (or edit and accept: `keep` names
 *   the cuts or blocks to leave as they are).
 * - `POST /api/admin/cleanup/proposals/:id/draft`: C1.1 (ADR 0098), Edit and apply's draft: the blocks the proposal's
 *   cuts touch as Markdown, the cuts applied as far as they can be, and why an automatic plan stops (if it does).
 * - `POST /api/admin/cleanup/proposals/:id/edit-apply` `{ documentId?, blocks: [{ blockId, base, markdown }], confirm }`:
 *   the owner's own text for those blocks, one job (If-Match, journalled, Revert on the Review page).
 * - `POST /api/admin/cleanup/proposals/:id/reject` `{ note? }`: remembered by the removed text's hash.
 * - `POST /api/admin/cleanup/bulk-accept` `{ pattern, confirm: true }`: every open proposal whose headings match.
 * - `GET  /api/admin/cleanup/edits`: agents' direct small edits, each with its job (Revert from the Review page).
 * - `POST /api/admin/cleanup/findings/:key/not-design-history` `{ scope: 'page' | 'everywhere', note? }`: C1.1, the
 *   finding's matched words are never flagged again there (a negated retired mention's finding also marks its
 *   Inconsistencies item intentional). `GET /api/admin/cleanup/exclusions`, `POST /api/admin/cleanup/exclusions/:id/remove`.
 */
import * as z from 'zod';
import { InconsistencyError } from '../../inconsistencies/store.js';
import { proposalView, type Cleanup } from '../../cleanup/service.js';
import { AdminHttpError } from '../http.js';
import { limitSchema, parseInput, projectFor, projectParam, type Register } from './util.js';

const idArg = z.object({ id: z.string().min(3).max(80) });

/** C1.1 (ADR 0098): an Edit and apply's blocks (each the Markdown the owner started from and their text). */
export const ownerEditArgs = {
  documentId: z.string().min(1).max(64).optional(),
  blocks: z
    .array(
      z.object({
        blockId: z.string().min(1).max(64),
        base: z.string().max(40_000),
        markdown: z.string().max(40_000),
      }),
    )
    .min(1)
    .max(20),
};

export const registerCleanup: Register = (api, ctx) => {
  const service = (): Cleanup => {
    const s = ctx.deps.runtime.cleanup;
    if (!s)
      throw new AdminHttpError(503, 'CLEANUP_UNAVAILABLE', 'The current-canon clean-up is not running.');
    return s;
  };
  const wrap = async <T>(f: () => T | Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof InconsistencyError)
        throw new AdminHttpError(e.status, e.code, e.message, { details: e.details });
      throw e;
    }
  };

  api.get('/cleanup/pages', (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        limit: limitSchema(50, 500),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    const p = ctx.project(q.project);
    return wrap(async () => ({
      project: p.id,
      ...(await service().queue(p.id, { limit: q.limit, offset: q.offset })),
      rule: 'Current canon states what is true now. Design history (versions, retcons, what used to be) belongs in the Legacy Canon Archive or Design References. Agents trim sentences and clauses directly (each a job with Revert); anything larger is a proposal you accept or reject here.',
    }));
  });

  api.get('/cleanup/findings', (req) => {
    const q = parseInput(z.object({ project: projectParam, pageId: z.string().min(1).max(64) }), req.query);
    const p = ctx.project(q.project);
    return wrap(() => ({ findings: service().findings(p.id, q.pageId) }));
  });

  api.post('/cleanup/scan', (req) => {
    const b = parseInput(z.object({ project: projectParam }), req.body ?? {});
    const p = projectFor(ctx, req, b.project);
    return wrap(async () => ({ scan: await service().scan(p.id) }));
  });

  api.get('/cleanup/proposals', (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        state: z
          .enum(['open', 'applying', 'applied', 'rejected', 'failed', 'superseded', 'all'])
          .default('open'),
        pageId: z.string().min(1).max(64).optional(),
      }),
      req.query,
    );
    const p = ctx.project(q.project);
    return wrap(() => {
      const s = service();
      s.settle(p.id);
      const states =
        q.state === 'all' ? undefined : q.state === 'open' ? (['open', 'failed'] as const) : [q.state];
      return {
        proposals: s
          .proposals(p.id, {
            ...(q.pageId ? { pageId: q.pageId } : {}),
            ...(states ? { states: [...states] } : {}),
          })
          .map(proposalView),
      };
    });
  });

  api.post('/cleanup/proposals/:id/accept', (req) => {
    const { id } = parseInput(idArg, req.params);
    const b = parseInput(
      z.object({
        project: projectParam,
        keep: z.array(z.string().min(1).max(4000)).max(100).optional(),
        confirm: z.literal(true),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() => service().accept(p.id, id, 'owner', b.keep ?? []));
  });

  api.post('/cleanup/proposals/:id/draft', (req) => {
    const { id } = parseInput(idArg, req.params);
    const b = parseInput(z.object({ project: projectParam }), req.body ?? {});
    const p = projectFor(ctx, req, b.project);
    return wrap(async () => ({ draft: await service().draft(p.id, id) }));
  });

  api.post('/cleanup/proposals/:id/edit-apply', (req) => {
    const { id } = parseInput(idArg, req.params);
    const b = parseInput(
      z.object({ project: projectParam, ...ownerEditArgs, confirm: z.literal(true) }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() =>
      service().editApply(
        p.id,
        id,
        { ...(b.documentId ? { documentId: b.documentId } : {}), blocks: b.blocks },
        'owner',
      ),
    );
  });

  api.post('/cleanup/proposals/:id/reject', (req) => {
    const { id } = parseInput(idArg, req.params);
    const b = parseInput(
      z.object({ project: projectParam, note: z.string().max(2000).optional() }),
      req.body ?? {},
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() => ({ proposal: proposalView(service().reject(p.id, id, b.note ?? '', 'owner')) }));
  });

  api.post('/cleanup/bulk-accept', (req) => {
    const b = parseInput(
      z.object({ project: projectParam, pattern: z.string().min(1).max(300), confirm: z.literal(true) }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() => service().bulkAccept(p.id, b.pattern, 'owner'));
  });

  api.get('/cleanup/edits', (req) => {
    const q = parseInput(z.object({ project: projectParam, limit: limitSchema(200, 1000) }), req.query);
    const p = ctx.project(q.project);
    return wrap(() => ({ edits: service().edits(p.id, q.limit) }));
  });

  api.post('/cleanup/findings/:key/not-design-history', (req) => {
    const { key } = parseInput(z.object({ key: z.string().min(3).max(80) }), req.params);
    const b = parseInput(
      z.object({
        project: projectParam,
        scope: z.enum(['page', 'everywhere']),
        note: z.string().max(2000).optional(),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() =>
      service().notDesignHistory(p.id, key, { scope: b.scope, ...(b.note ? { note: b.note } : {}) }, 'owner'),
    );
  });

  api.get('/cleanup/exclusions', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    return wrap(() => ({ exclusions: service().exclusions(p.id) }));
  });

  api.post('/cleanup/exclusions/:id/remove', (req) => {
    const { id } = parseInput(idArg, req.params);
    const b = parseInput(z.object({ project: projectParam }), req.body ?? {});
    const p = projectFor(ctx, req, b.project);
    return wrap(() => {
      service().removeExclusion(p.id, id, 'owner');
      return { removed: id };
    });
  });
};
