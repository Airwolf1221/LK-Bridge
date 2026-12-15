/**
 * W5a.2 (ADR 0134): the gallery's endpoints, `…/api/admin/wiki/gallery/…`, behind the owner session like every admin
 * route. Each takes `wiki=live` (the default) or `wiki=trial`; the reads take `asOf` (a date in the world's calendar;
 * the world's present when absent, every image when the wiki has none). No route here makes a LegendKeeper request.
 *
 * Reads (src/wiki/gallery-page.ts):
 *
 * - `GET gallery/entity?ref=&retired=1`: an entity's Gallery tab.
 * - `GET gallery/image?ref=`: an image's own page.
 * - `GET gallery/list?authority=&depicts=&outfit=&period=&batch=&unidentified=1&after=&limit=`: the Gallery page
 *   (default: the Unreviewed queue), with the Unreviewed count and the batches.
 *
 * Changes, each one owner revision (revertible on Wiki review; refused with 409 `WIKI_SHADOW` while the live wiki is a
 * shadow):
 *
 * - `POST gallery/note` `{image, note?, region?, text?, canon?, delete?}`: a note added, moved, reworded or deleted.
 * - `POST gallery/link` `{from, rel, to, position?, remove?}`: two images linked or unlinked.
 * - `POST gallery/main-portrait` `{image, entity, start?, end?}`: an entity's main portrait.
 * - `POST gallery/bulk` `{images, authority?, depicts?, outfit?, period?}`: one change to many images, one revision.
 *
 * The art import (src/wiki/images/art-import.ts):
 *
 * - `POST gallery/import/file?upload=&name=` with one file as the body (`application/x-wiki-art`), streamed to disk:
 *   the first starts an upload and returns its id; the limits are the image pipeline's.
 * - `POST gallery/import/discard` `{upload}`: the received files removed.
 * - `POST gallery/import/start` `{upload, choices, name?}`: the batch imported in the background; returns its uid.
 * - `GET gallery/import/batch?uid=`: a batch's state, progress and report.
 */
import type { Readable } from 'node:stream';
import * as z from 'zod';
import {
  bulkChange,
  bulkChangeSchema,
  changeImageLink,
  entityGallery,
  galleryFilterSchema,
  galleryList,
  imageLinkEditSchema,
  imageNoteEditSchema,
  imagePage,
  mainPortraitSchema,
  makeMainPortrait,
  saveImageNote,
} from '../../wiki/gallery-page.js';
import type { Moment } from '../../wiki/gallery.js';
import { ArtImportError, artChoicesSchema, UPLOAD_ID } from '../../wiki/images/art-import.js';
import { FactConflictError } from '../../wiki/owner-facts.js';
import { readDate } from '../../wiki/reader.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import { trialSlug } from '../../wiki/trial.js';
import { AdminHttpError } from '../http.js';
import { editorWritable } from './wiki-edit.js';
import type { Register } from './util.js';

type Q = Record<string, string | undefined>;

/** The content type of one file of an art import (the body is streamed, never parsed or buffered). */
export const ART_CONTENT_TYPE = 'application/x-wiki-art';

export const registerWikiGallery: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;

  api.addContentTypeParser(ART_CONTENT_TYPE, (_req, payload, done) => done(null, payload));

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
        'The live wiki is a shadow of LegendKeeper: only the import changes it. Change the gallery in the trial wiki instead.',
      );
  };
  const fail = (e: unknown): never => {
    if (e instanceof ArtImportError) throw new AdminHttpError(e.status, e.code, e.message);
    if (e instanceof FactConflictError)
      throw new AdminHttpError(409, 'FACT_CONFLICT', e.message, { conflicts: e.conflicts });
    if (e instanceof WikiError)
      throw new AdminHttpError(
        e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
        e.code,
        e.message,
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
  const runAsync = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      return fail(e);
    }
  };
  /** The reader's date as a moment; null (every image) when no date is asked and the wiki has no present. */
  const momentOf = (svc: WikiService, slug: string, q: Q): Moment | null => {
    if (!q.asOf?.trim() && !svc.present(slug)) return null;
    try {
      return svc.asOfRange(slug, readDate(svc, slug, q.asOf).spec);
    } catch (e) {
      if (e instanceof WikiError) throw new AdminHttpError(400, 'WIKI_DATE', e.message);
      throw e;
    }
  };
  const body = <T>(schema: z.ZodType<T>, data: unknown): T => {
    const r = schema.safeParse(data ?? {});
    if (!r.success)
      throw new AdminHttpError(
        400,
        'INVALID',
        `Not understood: ${r.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
          .join('; ')}.`,
      );
    return r.data;
  };
  const art = () => {
    const a = rt.wiki?.art ?? null;
    if (!a) throw new AdminHttpError(503, 'IMAGES_UNAVAILABLE', 'The wiki has no image directory.');
    return a;
  };

  // ------------------------------------------------------------------------------------------- reads

  api.get('/wiki/gallery/entity', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const ref = q.ref?.trim();
    if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name an entity (ref).');
    return run(() => ({
      wiki: t.which,
      writable: editorWritable(rt.wiki?.mode, t.which),
      ...entityGallery(t.svc, t.slug, ref, momentOf(t.svc, t.slug, q), { retired: q.retired === '1' }),
    }));
  });

  api.get('/wiki/gallery/image', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const ref = q.ref?.trim();
    if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name an image (ref).');
    return run(() => ({
      wiki: t.which,
      writable: editorWritable(rt.wiki?.mode, t.which),
      ...imagePage(t.svc, t.slug, ref, momentOf(t.svc, t.slug, q)),
    }));
  });

  api.get('/wiki/gallery/list', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const filter = body(galleryFilterSchema, {
      ...(q.authority ? { authority: q.authority } : {}),
      ...(q.depicts ? { depicts: q.depicts } : {}),
      ...(q.outfit ? { outfit: q.outfit } : {}),
      ...(q.period ? { period: q.period } : {}),
      ...(q.batch ? { batch: q.batch } : {}),
      ...(q.unidentified === '1' ? { unidentified: true } : {}),
    });
    const after = /^\d{1,9}$/.test(q.after ?? '') ? Number(q.after) : 0;
    const limit = Math.min(200, Math.max(1, /^\d{1,3}$/.test(q.limit ?? '') ? Number(q.limit) : 100));
    return run(() => {
      const w = t.svc.wiki(t.slug);
      rt.wiki?.art?.settleOrphans(t.svc, w.id);
      return {
        wiki: t.which,
        writable: editorWritable(rt.wiki?.mode, t.which),
        filter,
        ...galleryList(t.svc, t.slug, filter, { after, limit }, momentOf(t.svc, t.slug, q)),
      };
    });
  });

  // ------------------------------------------------------------------------------------------- changes

  api.post('/wiki/gallery/note', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable(t.which);
    const b = body(imageNoteEditSchema, req.body);
    return run(() => saveImageNote(t.svc, t.slug, b));
  });

  api.post('/wiki/gallery/link', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable(t.which);
    const b = body(imageLinkEditSchema, req.body);
    return run(() => changeImageLink(t.svc, t.slug, b));
  });

  api.post('/wiki/gallery/main-portrait', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable(t.which);
    const b = body(mainPortraitSchema, req.body);
    return run(() => makeMainPortrait(t.svc, t.slug, b));
  });

  api.post('/wiki/gallery/bulk', { bodyLimit: 1024 * 1024 }, (req) => {
    const t = target((req.query ?? {}) as Q);
    writable(t.which);
    const b = body(bulkChangeSchema, req.body);
    return run(() => bulkChange(t.svc, t.slug, b));
  });

  // ------------------------------------------------------------------------------------------- the art import

  api.post('/wiki/gallery/import/file', async (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    writable(t.which);
    const name = (q.name ?? '').trim();
    if (!name || name.length > 300) throw new AdminHttpError(400, 'INVALID', 'Give the file’s name (name).');
    if (q.upload !== undefined && !UPLOAD_ID.test(q.upload))
      throw new AdminHttpError(400, 'INVALID', 'Not an upload.');
    const stream = req.body as Readable | undefined;
    if (!stream || typeof (stream as { pipe?: unknown }).pipe !== 'function')
      throw new AdminHttpError(400, 'INVALID', `Send the file as the body (${ART_CONTENT_TYPE}).`);
    const declared = Number(req.headers['content-length']);
    return runAsync(() =>
      art().receive(q.upload, name, stream, Number.isFinite(declared) ? declared : undefined),
    );
  });

  api.post('/wiki/gallery/import/discard', async (req) => {
    const t = target((req.query ?? {}) as Q);
    writable(t.which);
    const b = body(z.object({ upload: z.string().regex(UPLOAD_ID) }).strict(), req.body);
    await runAsync(() => art().discard(b.upload));
    return { discarded: true };
  });

  api.post('/wiki/gallery/import/start', async (req) => {
    const t = target((req.query ?? {}) as Q);
    writable(t.which);
    const b = body(
      z
        .object({
          upload: z.string().regex(UPLOAD_ID),
          choices: artChoicesSchema,
          name: z.string().trim().min(1).max(200).optional(),
        })
        .strict(),
      req.body,
    );
    return runAsync(() => art().start(t.svc, t.slug, b.upload, b.choices, b.name));
  });

  api.get('/wiki/gallery/import/batch', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const uid = q.uid?.trim() ?? '';
    if (!/^ib_[0-9a-z]{16}$/.test(uid)) throw new AdminHttpError(400, 'INVALID', 'Name a batch (uid).');
    return run(() => art().status(t.svc, t.slug, uid));
  });
};
