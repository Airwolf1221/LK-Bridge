/**
 * W4f (ADR 0135): the reader's Types page. Types can be changed as revisions (src/wiki/type-changes.ts); here the owner
 * sees every type with its fields and the counts of the entities and facts using each, and changes them in place.
 *
 * - `GET /wiki/read/types`: every type, its fields, and what uses each.
 * - `GET /wiki/read/types/convert?type&field&types` (W4g.2, ADR 0138, 2g): what converting a text field to entities
 *   would map each value to (matched, unmatched, ambiguous, with fact counts); nothing changes.
 * - `POST /wiki/types/change` `{operation, summary?}`: one type change (add_type, add_field, change_field, remove_field,
 *   change_type, convert_field), as one revision by the owner, on Review with Revert. Refused (409 `WIKI_SHADOW`) while the wiki is a
 *   shadow; 400 `TYPE_IN_USE` with the counts of facts and where when it would take away what facts use. FB-145: the
 *   operation's `enrichAgain` (the Types page's tick box) makes every finished page of the type due again; the answer
 *   says whether any were made due.
 *
 * No LegendKeeper request.
 */
import { typeChangeDueWords } from '../../wiki/enrichment-changes.js';
import { SINGLE_VALUED } from '../../wiki/revisions.js';
import { WikiError } from '../../wiki/store.js';
import { typeOpSchema, typeOpWords, typesPage } from '../../wiki/type-changes.js';
import { AdminHttpError } from '../http.js';
import type { Register } from './util.js';
import { liveWiki, ownerWritable, requireWritable } from './wiki-target.js';

type Q = Record<string, string | undefined>;

export const registerWikiTypes: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;

  api.get('/wiki/read/types', (req) => {
    const t = liveWiki(ctx, ((req.query ?? {}) as Q).project);
    return {
      types: typesPage(t.svc.store, t.svc.wiki(t.slug).id, (k) => SINGLE_VALUED.has(k)),
      writable: ownerWritable(rt.wiki?.mode),
    };
  });

  api.get('/wiki/read/types/convert', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = liveWiki(ctx, q.project);
    const types = (q.types ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    if (!q.type || !q.field || !types.length)
      throw new AdminHttpError(400, 'INVALID', 'Give type, field and types (the types the field will name).');
    try {
      return t.svc.previewConvertField(t.slug, q.type, q.field, types);
    } catch (e) {
      if (e instanceof WikiError)
        throw new AdminHttpError(e.code === 'NOT_FOUND' ? 404 : 400, e.code, e.message);
      throw e;
    }
  });

  api.post('/wiki/types/change', (req) => {
    const t = liveWiki(ctx, ((req.query ?? {}) as Q).project);
    requireWritable(rt.wiki?.mode);
    const b = (req.body ?? {}) as { operation?: unknown; summary?: unknown };
    const op = typeOpSchema.safeParse(b.operation);
    if (!op.success)
      throw new AdminHttpError(
        400,
        'INVALID',
        `The change: ${op.error.issues.map((i) => `${i.path.join('.') || 'operation'}: ${i.message}`).join('; ')}.`,
      );
    const summary =
      typeof b.summary === 'string' && b.summary.trim() ? b.summary.trim().slice(0, 300) : undefined;
    try {
      const r = t.svc.edit(
        t.slug,
        { author: 'owner', summary: summary ?? `Type change: ${typeOpWords(op.data)}` },
        [op.data],
      );
      // FB-145: whether any finished pages came back into the enrichment queue.
      const enrichment = typeChangeDueWords(t.svc, t.svc.revisionOf(t.slug, r.revision).id);
      return {
        revision: r.revision,
        message: `Done: ${typeOpWords(op.data)} (${r.revision}, on Review with Revert).${enrichment ? ` ${enrichment}` : ''}`,
        ...(enrichment ? { enrichment } : {}),
      };
    } catch (e) {
      if (e instanceof WikiError)
        throw new AdminHttpError(
          e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
          e.code,
          e.message,
          e.details && typeof e.details === 'object' ? { details: e.details } : {},
        );
      throw e;
    }
  });
};
