/**
 * W4c.1 (ADR 0122): the owner's editor in the reader, `…/api/admin/wiki/edit/…`, behind the owner session like every
 * admin route. Each takes `wiki=live` (the default) or `wiki=trial`. Writes go to the trial always, and to the live
 * wiki once it is primary (as Revert on Wiki review). No route here makes a LegendKeeper request.
 *
 * - `GET edit/document?uid=`: a document as the editor opens it (blocks with versions; what its references show).
 * - `POST edit/changes` `{document, base}`: what changed under the editor since its versions.
 * - `POST edit/save` `{document, order, blocks, base, names?, summary?}`: one revision by the owner. 409
 *   `EDIT_CONFLICT` with `{conflicts, refs}` when a block the owner changed was changed by someone else meanwhile;
 *   400 with the store's words when a live check refuses it (the edit stays open in the editor).
 * - `POST edit/names` `{document, blocks}`: the new proper names in the owner's unsaved words, with likely entities.
 * - `GET edit/mentions?q=&type=`: entities by any name they have had, earlier names labelled, for `@` and `[[`.
 * - `GET edit/facts?entity=`: an entity's facts for the fact-reference picker, each value with its precision.
 * - `POST edit/refs` `{entities, facts}`: what mentions and fact references show now.
 */
import * as z from 'zod';
import {
  changesSince,
  EditConflictError,
  editorDocument,
  editorRefs,
  mentionChoices,
  namesToOffer,
  saveDocument,
} from '../../wiki/owner-edit.js';
import { factRef } from '../../wiki/render.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import { trialSlug } from '../../wiki/trial.js';
import { AdminHttpError } from '../http.js';
import type { Register } from './util.js';

type Q = Record<string, string | undefined>;

const uidList = (prefix: string) =>
  z
    .array(z.string().regex(new RegExp(`^${prefix}_[0-9a-z]{16}$`)))
    .max(2000)
    .optional();

const saveBody = z.object({
  document: z.string().regex(/^d_[0-9a-z]{16}$/),
  order: z.array(z.string().min(1).max(40)).max(20_000),
  blocks: z.array(z.object({ uid: z.string().min(1).max(40), content: z.unknown() })).max(20_000),
  base: z.record(z.string(), z.number().int()),
  names: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        stub: z.object({ type: z.string().min(1).max(60) }).optional(),
        notEntity: z.string().min(1).max(300).optional(),
      }),
    )
    .max(200)
    .optional(),
  summary: z.string().max(300).optional(),
});

/** What the editor may write: the trial always; the live wiki once it is primary. */
export function editorWritable(mode: string | undefined, which: 'live' | 'trial'): boolean {
  return which === 'trial' || mode === 'primary';
}

export const registerWikiEdit: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;

  const target = (q: Q): { svc: WikiService; slug: string; which: 'live' | 'trial' } => {
    const p = ctx.project(q.project);
    const which = q.wiki === 'trial' ? 'trial' : 'live';
    const svc = which === 'live' ? (rt.wiki?.wiki() ?? null) : (rt.wiki?.trial?.wiki() ?? null);
    if (!svc)
      throw which === 'live'
        ? new AdminHttpError(
            503,
            'WIKI_UNAVAILABLE',
            'The wiki is not open in this bridge (WIKI_ENABLED is off).',
          )
        : new AdminHttpError(
            404,
            'WIKI_NO_TRIAL',
            'There is no trial wiki yet: clone one from the live wiki.',
          );
    const slug = which === 'live' ? p.name : trialSlug(p.name);
    try {
      svc.wiki(slug);
    } catch {
      throw new AdminHttpError(
        404,
        which === 'live' ? 'WIKI_NOT_IMPORTED' : 'WIKI_NO_TRIAL',
        'There is no such wiki yet.',
      );
    }
    return { svc, slug, which };
  };
  const writable = (which: 'live' | 'trial') => {
    if (!editorWritable(rt.wiki?.mode, which))
      throw new AdminHttpError(
        409,
        'WIKI_SHADOW',
        'The live wiki is a shadow of LegendKeeper: only the import changes it. Edit in the trial wiki instead.',
      );
  };
  const fail = (e: unknown): never => {
    if (e instanceof EditConflictError)
      throw new AdminHttpError(409, 'EDIT_CONFLICT', e.message, { conflicts: e.conflicts, refs: e.refs });
    if (e instanceof WikiError)
      throw new AdminHttpError(
        e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
        e.code,
        e.message,
        e.details && typeof e.details === 'object' ? { details: e.details } : {},
      );
    throw e;
  };
  const run = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      return fail(e);
    }
  };

  api.get('/wiki/edit/document', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const uid = q.uid?.trim();
    if (!uid || !/^d_[0-9a-z]{16}$/.test(uid))
      throw new AdminHttpError(400, 'INVALID', 'Name a document (uid).');
    return run(() => ({
      ...editorDocument(t.svc, t.slug, uid),
      which: t.which,
      writable: editorWritable(rt.wiki?.mode, t.which),
    }));
  });

  api.post('/wiki/edit/changes', (req) => {
    const t = target((req.query ?? {}) as Q);
    const b = z
      .object({
        document: z.string().regex(/^d_[0-9a-z]{16}$/),
        base: z.record(z.string(), z.number().int()),
      })
      .safeParse(req.body);
    if (!b.success)
      throw new AdminHttpError(400, 'INVALID', 'Send the document and the versions the editor holds.');
    return run(() => changesSince(t.svc, t.slug, b.data.document, b.data.base));
  });

  api.post('/wiki/edit/save', { bodyLimit: 8 * 1024 * 1024 }, (req) => {
    const t = target((req.query ?? {}) as Q);
    writable(t.which);
    const b = saveBody.safeParse(req.body);
    if (!b.success)
      throw new AdminHttpError(
        400,
        'INVALID',
        `The save was not understood: ${b.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}.`,
      );
    return run(() => saveDocument(t.svc, t.slug, b.data));
  });

  api.post('/wiki/edit/names', { bodyLimit: 4 * 1024 * 1024 }, (req) => {
    const t = target((req.query ?? {}) as Q);
    const b = z
      .object({
        document: z.string().regex(/^d_[0-9a-z]{16}$/),
        blocks: z.array(z.object({ uid: z.string().min(1).max(40), content: z.unknown() })).max(400),
      })
      .safeParse(req.body);
    if (!b.success) throw new AdminHttpError(400, 'INVALID', 'Send the document and the blocks to look at.');
    return run(() => ({ names: namesToOffer(t.svc, t.slug, b.data.document, b.data.blocks) }));
  });

  api.get('/wiki/edit/mentions', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    return run(() => ({
      choices: mentionChoices(t.svc, t.slug, (q.q ?? '').slice(0, 120), { type: q.type }),
    }));
  });

  api.get('/wiki/edit/facts', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const ref = q.entity?.trim();
    if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name an entity.');
    return run(() => {
      const w = t.svc.wiki(t.slug);
      // By uid, address or any name it has had (a name shared by several is refused naming them).
      const e = t.svc.store.entity(t.svc.resolveMention(t.slug, ref));
      const def = t.svc.store.typeDef(w.id, e.type_key);
      const label = (p: string) => def?.fields.find((f) => f.key === p)?.label ?? p.replace(/_/g, ' ');
      const rows = t.svc.db
        .prepare<[number], { uid: string; property: string }>(
          'SELECT uid, property FROM facts WHERE subject_id = ? AND deleted = 0 ORDER BY property, start_lo, id',
        )
        .all(e.id);
      return {
        entity: { uid: e.uid, name: e.display_name, type: e.type_key },
        facts: rows.slice(0, 300).map((f) => {
          const r = factRef(t.svc, w.id, f.uid);
          return { ...r, property: f.property, label: label(f.property) };
        }),
      };
    });
  });

  api.post('/wiki/edit/refs', (req) => {
    const t = target((req.query ?? {}) as Q);
    const b = z.object({ entities: uidList('e'), facts: uidList('f') }).safeParse(req.body);
    if (!b.success) throw new AdminHttpError(400, 'INVALID', 'Send entity and fact uids.');
    return run(() =>
      editorRefs(t.svc, t.svc.wiki(t.slug).id, {
        entities: b.data.entities ?? [],
        facts: b.data.facts ?? [],
      }),
    );
  });
};
