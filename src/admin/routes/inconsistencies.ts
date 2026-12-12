/**
 * I1 (ADR 0094, Part 3): the dashboard's Inconsistencies page. Reads the bridge's own data; the one write to
 * LegendKeeper is the owner's confirmed Fix (one job, If-Match; src/inconsistencies/fix.ts).
 *
 * - `GET  /api/admin/inconsistencies?subject&source&state&limit&offset`: one list of the consistency findings, the
 *   retired-description findings and the agents' reports, with counts and the subjects to filter by.
 * - `GET  /api/admin/inconsistencies/item?key=`: one item, its passages side by side with the authority.
 * - `POST /api/admin/inconsistencies/decide` `{ key, decision: intentional|not_now, note? }`: I1.3 (ADR 0102) "Not a
 *   conflict" (`intentional`: both stand, never raised again for these passages) or "Not now" (closed, raised again once
 *   its passages change). `dismissed` is still taken, as Not a conflict.
 * - `POST /api/admin/inconsistencies/reopen` `{ key }`: undoes Not a conflict or Not now.
 * - `POST /api/admin/inconsistencies/fix` `{ key, passageId?, text, confirm: true }`: ONE job editing the stale passage
 *   to the owner's text (the owner's confirmation is the approval, ADR 0081). A consistency finding keeps its own
 *   "Pick the right value" (routes/consistency.ts).
 * - `GET  /api/admin/inconsistencies/declarations`, `POST …/declarations` (add), `POST …/declarations/:id` (update),
 *   `POST …/declarations/:id/active` `{ active }` (Disable or Enable, whatever the other fields hold; I1.4),
 *   `POST …/declarations/:id/delete`: the owner's retired descriptions (Part 1). Each audited `inconsistency.*`.
 *   I1.4 (ADR 0103): `replacementTerm` (a drop-in, the only text a Fix substitutes) and `explanation` (for reading);
 *   a term naming a current page answers `TERM_IS_A_NAME` until the body carries `allowNameTerms: true`.
 *
 * I1.2 (ADR 0097):
 * - `POST /api/admin/inconsistencies/flip` `{ key }`: the other side is the decided one (basis `owner`).
 * - `POST /api/admin/inconsistencies/answer` `{ key, kind: side|both|other, decided?, note?, text? }`: the owner
 *   answers a question (I1.3, ADR 0102): "This side is right" (`side`, the passages of the side), "Both stand: not a
 *   conflict" (`both`, an optional note) or "Something else" (`other`, the owner's words). `{ key, decided, note? }`
 *   without a kind is a `side` answer.
 * - `GET  /api/admin/inconsistencies/priorities`, `POST …/prioritise` `{ subjects, reason? }`,
 *   `POST …/unprioritise` `{ subject }`: subjects at the front of the sweep queue.
 * - `GET  /api/admin/legacy-dates?state&kind`, `POST /api/admin/legacy-dates/scan`, `POST …/accept`
 *   `{ key, text?, confirm: true }`, `POST …/bulk-accept` `{ keys, confirm: true }`, `POST …/reject` `{ key, note? }`,
 *   `POST …/reopen` `{ key }`: legacy era dates in current canon (an accept is one job, If-Match, with Revert).
 *
 * C1.1 (ADR 0099): never a dead end. A Fix or Accept the bridge cannot make by itself answers `NEEDS_EDIT` with
 * `details.draft` (the affected blocks as Markdown, the change applied as far as it could be, and why it stopped);
 * Edit and apply writes the owner's own text:
 * - `POST /api/admin/inconsistencies/draft` `{ key, passageId?, text?, remove? }` (`remove`: a negated mention's Remove), `POST …/edit-apply`
 *   `{ key, passageId?, documentId?, blocks: [{ blockId, base, markdown }], confirm: true }`;
 * - `POST /api/admin/legacy-dates/draft` `{ key, text? }`, `POST /api/admin/legacy-dates/edit-apply` (the same body).
 */
import * as z from 'zod';
import { ConsistencyError } from '../../consistency/service.js';
import { InconsistencyError } from '../../inconsistencies/store.js';
import type { Inconsistencies } from '../../inconsistencies/service.js';
import { legacyView, type LegacyDates } from '../../inconsistencies/legacy-scan.js';
import { AdminHttpError } from '../http.js';
import { limitSchema, parseInput, projectFor, projectParam, type Register } from './util.js';
import { ownerEditArgs } from './cleanup.js';
import {
  EXPLANATION_MAX_CHARS,
  REPLACEMENT_TERM_MAX_CHARS,
  RETIRED_TERM_MAX_CHARS,
} from '../../inconsistencies/limits.js';

const keyArg = z.string().min(3).max(300);
const declarationBody = z.object({
  project: projectParam,
  subject: z.string().trim().min(1).max(200),
  identityPageId: z.string().trim().min(1).max(64).nullable().optional(),
  authorityPageIds: z.array(z.string().trim().min(1).max(64)).min(1).max(20),
  terms: z.array(z.string().max(RETIRED_TERM_MAX_CHARS)).min(1).max(20),
  // I1.4 (ADR 0103, parts 1 and 9): the same limits as the agents' tool (src/inconsistencies/limits.ts).
  replacementTerm: z.string().max(REPLACEMENT_TERM_MAX_CHARS).optional(),
  explanation: z.string().max(EXPLANATION_MAX_CHARS).optional(),
  aliases: z.array(z.string().max(200)).max(20).optional(),
  note: z.string().max(2000).optional(),
  active: z.boolean().optional(),
  /** I1.4: the owner keeps a term that is a current page's name, having been warned. */
  allowNameTerms: z.boolean().optional(),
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
        state: z
          .enum(['open', 'answered', 'fixing', 'intentional', 'not_now', 'dismissed', 'fixed', 'all'])
          .default('open'),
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
        state: q.state === 'dismissed' ? 'intentional' : q.state,
        limit: q.limit,
        offset: q.offset,
      }),
      rule: 'Fix and Edit and apply write one losing passage each, as one job (If-Match, on the Review page with Revert); the item closes when every losing passage is corrected or changed. Not a conflict is never raised again for these passages; Not now closes it until its passages change. Agents report; only you decide.',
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
        decision: z.enum(['intentional', 'not_now', 'dismissed']),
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

  api.post('/inconsistencies/draft', (req) => {
    const b = parseInput(
      z.object({
        project: projectParam,
        key: keyArg,
        passageId: z.string().min(1).max(40).optional(),
        text: z.string().min(1).max(4000).optional(),
        remove: z.boolean().optional(),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(async () => ({
      draft: await service().draft(p.id, b.key, {
        ...(b.passageId ? { passageId: b.passageId } : {}),
        ...(b.text ? { text: b.text } : {}),
        ...(b.remove ? { remove: true } : {}),
      }),
    }));
  });

  api.post('/inconsistencies/edit-apply', (req) => {
    const b = parseInput(
      z.object({
        project: projectParam,
        key: keyArg,
        passageId: z.string().min(1).max(40).optional(),
        ...ownerEditArgs,
        confirm: z.literal(true),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() =>
      service().editApply(
        p.id,
        b.key,
        {
          ...(b.passageId ? { passageId: b.passageId } : {}),
          ...(b.documentId ? { documentId: b.documentId } : {}),
          blocks: b.blocks,
        },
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
      ...(b.replacementTerm !== undefined ? { replacementTerm: b.replacementTerm } : {}),
      ...(b.explanation !== undefined ? { explanation: b.explanation } : {}),
      ...(b.aliases !== undefined ? { aliases: b.aliases } : {}),
      ...(b.note !== undefined ? { note: b.note } : {}),
      ...(b.active !== undefined ? { active: b.active } : {}),
    });
    // I1.4 (ADR 0103, part 1): a term that names a current page is refused until the owner keeps it knowingly.
    await s.refuseNameTerms(projectId, checked.terms, b.allowNameTerms === true);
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

  // I1.4 (ADR 0103, part 9): Disable and Enable work whatever the record's other fields hold.
  api.post('/inconsistencies/declarations/:id/active', (req) => {
    const { id } = parseInput(z.object({ id: z.string().min(1).max(64) }), req.params);
    const b = parseInput(z.object({ project: projectParam, active: z.boolean() }), req.body);
    const p = projectFor(ctx, req, b.project);
    return wrap(() => {
      const before = service().store.declaration(p.id, id);
      if (!before) throw new AdminHttpError(404, 'NOT_FOUND', `No retired description ${id}.`);
      const d = service().store.setDeclarationActive(p.id, id, b.active, 'owner');
      audit(
        b.active ? 'declaration.enable' : 'declaration.disable',
        id,
        { active: before.active },
        {
          projectId: p.id,
          active: d.active,
        },
      );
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

  // ---------------------------------------------------------------------------- I1.2: the decided side (part 3)

  api.post('/inconsistencies/flip', (req) => {
    const b = parseInput(z.object({ project: projectParam, key: keyArg }), req.body);
    const p = projectFor(ctx, req, b.project);
    return wrap(() => {
      service().flip(p.id, b.key, 'owner');
      return { item: service().item(p.id, b.key) };
    });
  });

  api.post('/inconsistencies/answer', (req) => {
    const b = parseInput(
      z.object({
        project: projectParam,
        key: keyArg,
        kind: z.enum(['side', 'both', 'other']).default('side'),
        decided: z.array(z.string().min(1).max(40)).min(1).max(50).optional(),
        note: z.string().max(2000).optional(),
        text: z.string().max(4000).optional(),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() => {
      if (b.kind === 'side' && !b.decided)
        throw new InconsistencyError(400, 'NAME_THE_SIDE', 'Name the passage (or passages) that are right.');
      service().answer(
        p.id,
        b.key,
        b.kind === 'side'
          ? { kind: 'side', decided: b.decided!, note: b.note ?? '' }
          : b.kind === 'both'
            ? { kind: 'both', note: b.note ?? '' }
            : { kind: 'other', text: b.text ?? b.note ?? '' },
        'owner',
      );
      return { item: service().item(p.id, b.key) };
    });
  });

  // ---------------------------------------------------------------------------- I1.2: queue priority (part 5)

  api.get('/inconsistencies/priorities', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    return wrap(() => ({
      priorities: [...service().store.priorities(p.id)].map(([subject, v]) => ({ subject, ...v })),
    }));
  });

  api.post('/inconsistencies/prioritise', (req) => {
    const b = parseInput(
      z.object({
        project: projectParam,
        subjects: z.array(z.string().trim().min(1).max(300)).min(1).max(50),
        reason: z.string().max(500).optional(),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(async () => ({
      prioritised: await service().prioritise(p.id, b.subjects, b.reason ?? 'the owner', {
        principalId: 'owner',
        label: 'owner',
      }),
    }));
  });

  api.post('/inconsistencies/unprioritise', (req) => {
    const b = parseInput(z.object({ project: projectParam, subject: z.string().min(1).max(300) }), req.body);
    const p = projectFor(ctx, req, b.project);
    return wrap(() => {
      const removed = service().store.unprioritise(p.id, b.subject);
      if (removed) audit('unprioritise', b.subject, undefined, { projectId: p.id });
      return { removed };
    });
  });

  // ---------------------------------------------------------------------------- I1.2: legacy era dates (part 6)

  const legacy = (): LegacyDates => {
    const s = ctx.deps.runtime.legacyDates;
    if (!s) throw new AdminHttpError(503, 'LEGACY_DATES_UNAVAILABLE', 'The legacy-date scan is not running.');
    return s;
  };
  const legacyKey = z.string().min(3).max(80);

  api.get('/legacy-dates', (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        state: z.enum(['open', 'fixing', 'accepted', 'rejected', 'all']).default('open'),
        kind: z.enum(['provenance', 'claim']).optional(),
      }),
      req.query,
    );
    const p = ctx.project(q.project);
    return wrap(() => {
      const l = legacy();
      l.settle(p.id);
      const states =
        q.state === 'all'
          ? undefined
          : q.state === 'open'
            ? (['open', 'fix_failed'] as const)
            : ([q.state] as const);
      const rows = l.rows(p.id, {
        ...(states ? { states: [...states] } : {}),
        ...(q.kind ? { kind: q.kind } : {}),
      });
      const at = l.scannedAt(p.id);
      return {
        project: p.id,
        scannedAt: at ? new Date(at).toISOString() : null,
        eraMap: l.map(),
        dates: rows.map(legacyView),
        rule: 'Legacy era dates in current canon, converted through the calendar (1E counts back from 3A; 2E, 3E and 4E relabel as 3A, 4A and 5A). A claim is a suggestion: accept writes the converted date as one job (If-Match, with Revert). Provenance (a source’s own date) goes to the clean-up.',
      };
    });
  });

  api.post('/legacy-dates/scan', (req) => {
    const b = parseInput(z.object({ project: projectParam }), req.body ?? {});
    const p = projectFor(ctx, req, b.project);
    return wrap(async () => ({ scan: await legacy().scan(p.id) }));
  });

  api.post('/legacy-dates/accept', (req) => {
    const b = parseInput(
      z.object({
        project: projectParam,
        key: legacyKey,
        text: z.string().min(1).max(4000).optional(),
        confirm: z.literal(true),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() => legacy().accept(p.id, b.key, b.text, 'owner'));
  });

  api.post('/legacy-dates/draft', (req) => {
    const b = parseInput(
      z.object({ project: projectParam, key: legacyKey, text: z.string().min(1).max(4000).optional() }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(async () => ({ draft: await legacy().draft(p.id, b.key, b.text) }));
  });

  api.post('/legacy-dates/edit-apply', (req) => {
    const b = parseInput(
      z.object({ project: projectParam, key: legacyKey, ...ownerEditArgs, confirm: z.literal(true) }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() =>
      legacy().editApply(
        p.id,
        b.key,
        { ...(b.documentId ? { documentId: b.documentId } : {}), blocks: b.blocks },
        'owner',
      ),
    );
  });

  api.post('/legacy-dates/bulk-accept', (req) => {
    const b = parseInput(
      z.object({ project: projectParam, keys: z.array(legacyKey).min(1).max(50), confirm: z.literal(true) }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() => legacy().bulkAccept(p.id, b.keys, 'owner'));
  });

  api.post('/legacy-dates/reject', (req) => {
    const b = parseInput(
      z.object({ project: projectParam, key: legacyKey, note: z.string().max(2000).optional() }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    return wrap(() => ({ date: legacyView(legacy().reject(p.id, b.key, b.note ?? '', 'owner')) }));
  });

  api.post('/legacy-dates/reopen', (req) => {
    const b = parseInput(z.object({ project: projectParam, key: legacyKey }), req.body);
    const p = projectFor(ctx, req, b.project);
    return wrap(() => ({ date: legacyView(legacy().reopen(p.id, b.key, 'owner')) }));
  });
};
