/**
 * I1 (ADR 0094, Part 3): the dashboard's Inconsistencies page. Reads the bridge's own data; the one write to
 * LegendKeeper is the owner's confirmed Fix (one job, If-Match; src/inconsistencies/fix.ts).
 *
 * - `GET  /api/admin/inconsistencies?subject&source&state&limit&offset`: one list of the consistency findings, the
 *   retired-description findings and the agents' reports, with counts and the subjects to filter by.
 * - `GET  /api/admin/inconsistencies/item?key=`: one item, its passages side by side with the authority.
 * - `POST /api/admin/inconsistencies/decide` `{ key, decision: intentional|dismissed, note? }`: never reported again.
 * - `POST /api/admin/inconsistencies/reopen` `{ key }`: undoes Intentional or Dismiss.
 * - `POST /api/admin/inconsistencies/fix` `{ key, passageId?, text, confirm: true }`: ONE job editing the stale passage
 *   to the owner's text (the owner's confirmation is the approval, ADR 0081). A consistency finding keeps its own
 *   "Pick the right value" (routes/consistency.ts).
 * - `GET  /api/admin/inconsistencies/declarations`, `POST …/declarations` (add), `POST …/declarations/:id` (update),
 *   `POST …/declarations/:id/delete`: the owner's retired descriptions (Part 1). Each audited `inconsistency.*`.
 */
import * as z from 'zod';
import { ConsistencyError } from '../../consistency/service.js';
import { InconsistencyError } from '../../inconsistencies/store.js';
import type { Inconsistencies } from '../../inconsistencies/service.js';
import { AdminHttpError } from '../http.js';
import { limitSchema, parseInput, projectFor, projectParam, type Register } from './util.js';

const keyArg = z.string().min(3).max(300);
const declarationBody = z.object({
  project: projectParam,
  subject: z.string().trim().min(1).max(200),
  identityPageId: z.string().trim().min(1).max(64).nullable().optional(),
  authorityPageIds: z.array(z.string().trim().min(1).max(64)).min(1).max(20),
  terms: z.array(z.string().max(80)).min(1).max(20),
  replacement: z.string().max(300).optional(),
  aliases: z.array(z.string().max(200)).max(20).optional(),
  note: z.string().max(2000).optional(),
  active: z.boolean().optional(),
});

export const registerInconsistencies: Register = (api, ctx) => {
  const service = (): Inconsistencies => {
    const s = ctx.deps.runtime.inconsistencies;
    if (!s)
      throw new AdminHttpError(
        503,
        'INCONSISTENCIES_UNAVAILABLE',
        'The Inconsistencies page is not running.',
      );
    return s;
  };
  const wrap = async <T>(f: () => T | Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof InconsistencyError)
        throw new AdminHttpError(e.status, e.code, e.message, { details: e.details });
      if (e instanceof ConsistencyError)
        throw new AdminHttpError(409, e.code, e.message, { details: e.details });
      throw e;
    }
  };
  const audit = (action: string, target: string, before?: unknown, after?: unknown) =>
    ctx.deps.runtime.policy.store.audit('owner', `inconsistency.${action}`, target, before, after);

  api.get('/inconsistencies', (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        subject: z.string().max(300).optional(),
        source: z.enum(['rule', 'agent']).optional(),
        state: z.enum(['open', 'intentional', 'dismissed', 'fixed', 'all']).default('open'),
        limit: limitSchema(50, 500),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    const p = ctx.project(q.project);
    return wrap(() => ({
      project: p.id,
      ...service().items(p.id, {
        ...(q.subject ? { subject: q.subject } : {}),
        ...(q.source ? { source: q.source } : {}),
        state: q.state,
        limit: q.limit,
        offset: q.offset,
      }),
      rule: 'Fix edits the stale passage as one job (If-Match, on the Review page with Revert); Intentional and Dismiss are never reported again. Agents report; only you decide.',
    }));
  });

  api.get('/inconsistencies/item', (req) => {
    const q = parseInput(z.object({ project: projectParam, key: keyArg }), req.query);
    const p = ctx.project(q.project);
    return wrap(() => ({ item: service().item(p.id, q.key) }));
  });

  api.post('/inconsistencies/decide', (req) => {
    const b = parseInput(
      z.object({
        project: projectParam,
        key: keyArg,
        decision: z.enum(['intentional', 'dismissed']),
        note: z.string().max(2000).optional(),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() => ({ decision: service().decide(p.id, b.key, b.decision, b.note ?? '', 'owner') }));
  });

  api.post('/inconsistencies/reopen', (req) => {
    const b = parseInput(z.object({ project: projectParam, key: keyArg }), req.body);
    const p = projectFor(ctx, req, b.project);
    return wrap(() => {
      service().reopen(p.id, b.key, 'owner');
      return { reopened: b.key };
    });
  });

  api.post('/inconsistencies/fix', (req) => {
    const b = parseInput(
      z.object({
        project: projectParam,
        key: keyArg,
        passageId: z.string().min(1).max(40).optional(),
        text: z.string().min(1).max(4000),
        confirm: z.literal(true),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() =>
      service().fix(
        p.id,
        b.key,
        { ...(b.passageId ? { passageId: b.passageId } : {}), text: b.text },
        'owner',
      ),
    );
  });

  // ------------------------------------------------------------------------------------ retired descriptions (Part 1)

  api.get('/inconsistencies/declarations', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    return wrap(() => ({
      declarations: service().store.declarations(p.id),
      rule: 'A retired description: the terms no longer describe the subject. The nightly audit reports every sentence about the subject that still uses one (never a pronoun’s, never another name’s), except the authority pages’ own statements that it is retired.',
    }));
  });

  const prepared = async (projectId: string, b: z.infer<typeof declarationBody>) => {
    const s = service();
    const checked = s.checkDeclaration({
      subject: b.subject,
      identityPageId: b.identityPageId ?? null,
      authorityPageIds: b.authorityPageIds,
      terms: b.terms,
      ...(b.replacement !== undefined ? { replacement: b.replacement } : {}),
      ...(b.aliases !== undefined ? { aliases: b.aliases } : {}),
      ...(b.note !== undefined ? { note: b.note } : {}),
      ...(b.active !== undefined ? { active: b.active } : {}),
    });
    const r = await s.resolveDeclarationSubject(projectId, checked);
    return { ...checked, identityPageId: r.identityPageId };
  };

  api.post('/inconsistencies/declarations', (req) => {
    const b = parseInput(declarationBody, req.body);
    const p = projectFor(ctx, req, b.project);
    return wrap(async () => {
      const d = service().store.addDeclaration(p.id, await prepared(p.id, b), 'owner');
      audit('declaration.add', d.id, undefined, { projectId: p.id, subject: d.subject, terms: d.terms });
      return { declaration: d };
    });
  });

  api.post('/inconsistencies/declarations/:id', (req) => {
    const { id } = parseInput(z.object({ id: z.string().min(1).max(64) }), req.params);
    const b = parseInput(declarationBody, req.body);
    const p = projectFor(ctx, req, b.project);
    return wrap(async () => {
      const before = service().store.declaration(p.id, id);
      if (!before) throw new AdminHttpError(404, 'NOT_FOUND', `No retired description ${id}.`);
      const d = service().store.updateDeclaration(p.id, id, await prepared(p.id, b), 'owner');
      audit('declaration.update', id, before, {
        projectId: p.id,
        subject: d.subject,
        terms: d.terms,
        active: d.active,
      });
      return { declaration: d };
    });
  });

  api.post('/inconsistencies/declarations/:id/delete', (req) => {
    const { id } = parseInput(z.object({ id: z.string().min(1).max(64) }), req.params);
    const b = parseInput(z.object({ project: projectParam }), req.body ?? {});
    const p = projectFor(ctx, req, b.project);
    return wrap(() => {
      const before = service().store.declaration(p.id, id);
      if (!before) throw new AdminHttpError(404, 'NOT_FOUND', `No retired description ${id}.`);
      service().store.deleteDeclaration(p.id, id);
      audit('declaration.delete', id, before, { projectId: p.id });
      return { deleted: id };
    });
  });
};
