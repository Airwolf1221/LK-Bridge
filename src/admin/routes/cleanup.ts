/**
 * I1.2 (ADR 0096, part 8): the dashboard's Clean-up page (under Quality). Reads the bridge's own data; its writes are
 * the owner's accepts of agents' proposals (one job each, If-Match, journaled under "Current-canon clean-up", with
 * Revert on the Review page: `POST /api/admin/jobs/:id/revert`).
 *
 * - `GET  /api/admin/cleanup/pages?limit&offset`: pages by their design-history score, with their open proposals.
 * - `GET  /api/admin/cleanup/findings?pageId`: one page's findings (sections, sentences, clauses, legacy provenance).
 * - `POST /api/admin/cleanup/scan`: the detection, now (it also rides the nightly audit).
 * - `GET  /api/admin/cleanup/proposals?state&pageId`: agents' proposals, with their flags and accounting.
 * - `POST /api/admin/cleanup/proposals/:id/accept` `{ keep?, confirm: true }`: accept (or edit and accept: `keep` names
 *   the cuts or blocks to leave as they are).
 * - `POST /api/admin/cleanup/proposals/:id/reject` `{ note? }`: remembered by the removed text's hash.
 * - `POST /api/admin/cleanup/bulk-accept` `{ pattern, confirm: true }`: every open proposal whose headings match.
 * - `GET  /api/admin/cleanup/edits`: agents' direct small edits, each with its job (Revert from the Review page).
 */
import * as z from 'zod';
import { InconsistencyError } from '../../inconsistencies/store.js';
import { proposalView, type Cleanup } from '../../cleanup/service.js';
import { AdminHttpError } from '../http.js';
import { limitSchema, parseInput, projectFor, projectParam, type Register } from './util.js';

const idArg = z.object({ id: z.string().min(3).max(80) });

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
};
