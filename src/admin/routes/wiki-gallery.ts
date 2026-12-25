/**
 * W5a.2 (ADR 0134): the gallery's endpoints, `…/api/admin/wiki/gallery/…`, behind the owner session like every admin
 * route. Each works on the project's wiki (W4f: there is one); the reads take `asOf` (a date in the world's calendar;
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
 *
 * FB-140 (ADR 0162): deleting images for good, through the bin (src/wiki/images/bin.ts):
 *
 * - `POST gallery/bin/preview` `{images}`: each image's uses, how many are approved reference art, when they would go.
 * - `POST gallery/bin` `{images, now?, confirmNow?}`: into the bin, one owner revision (at most 200 at once); with
 *   `now` and the second confirmation `confirmNow`, deleted for good at once.
 * - `GET gallery/bin`: the Bin view: what waits, what was deleted (by name and date) and the leftovers.
 * - `POST gallery/bin/restore` `{bin}`: "Take out of the bin" (its revision reverted); `{bins}`: "Take all of these
 *   out", after several were put in the bin together (DASH-5: each one's own revision reverted, and only those).
 * - `POST gallery/bin/delete-now` `{bins, confirm}` and `POST gallery/bin/empty` `{bins, confirm}`: deleted for good
 *   now; "Empty the bin" sends the images the Bin view listed, and only those go (DASH-5).
 * - `POST gallery/bin/leftovers`: files whose image was deleted before the bin, and that nothing uses, put in it.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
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
import { dress } from '../../wiki/dress.js';
import type { Moment } from '../../wiki/gallery.js';
import { ArtImportError, artChoicesSchema, UPLOAD_ID } from '../../wiki/images/art-import.js';
import {
  binImages,
  binLeftovers,
  binPreview,
  binView,
  dueNow,
  EMPTY_BIN_MAX,
  emptyListed,
  OWNER_BIN_MAX,
  readDeletedList,
  takeAllOutOfBin,
  takeOutOfBin,
} from '../../wiki/images/bin.js';
import { relativePathOf } from '../../wiki/images/store.js';
import { OWNER_AUTHOR } from '../../wiki/revisions.js';
import { FactConflictError } from '../../wiki/owner-facts.js';
import { readDate } from '../../wiki/reader.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import { AdminHttpError } from '../http.js';
import type { Register } from './util.js';
import { liveWiki, ownerWritable, requireWritable, type WikiTarget } from './wiki-target.js';

type Q = Record<string, string | undefined>;

/** A bin row's uid. */
const BIN_UID = z.string().regex(/^bn_[0-9a-z]{16}$/);

/** The content type of one file of an art import (the body is streamed, never parsed or buffered). */
export const ART_CONTENT_TYPE = 'application/x-wiki-art';

export const registerWikiGallery: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;

  api.addContentTypeParser(ART_CONTENT_TYPE, (_req, payload, done) => done(null, payload));

  /** W4f (ADR 0135): the live wiki, the only one. */
  const target = (q: Q): WikiTarget => liveWiki(ctx, q.project);
  const writable = () => requireWritable(rt.wiki?.mode);

  const fail = (e: unknown): never => {
    if (e instanceof ArtImportError) throw new AdminHttpError(e.status, e.code, e.message);
    if (e instanceof FactConflictError)
      throw new AdminHttpError(409, 'FACT_CONFLICT', e.message, { conflicts: e.conflicts });
    if (e instanceof WikiError)
      throw new AdminHttpError(
        e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
        e.code,
        e.message,
        // DASH-8 (#330): a refused note says what it holds now, and its version.
        e.code === 'CONFLICT' && e.details && typeof e.details === 'object' ? { details: e.details } : {},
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

  api.get('/wiki/gallery/dress', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const ref = q.ref?.trim();
    if (!ref) throw new AdminHttpError(400, 'INVALID', 'Choose a culture.');
    // The wardrobe opens across history unless the reader explicitly picked a date.
    return run(() => dress(t.svc, t.slug, ref, q.asOf?.trim() ? momentOf(t.svc, t.slug, q) : null));
  });

  api.get('/wiki/gallery/entity', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const ref = q.ref?.trim();
    if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name an entity (ref).');
    return run(() => ({
      writable: ownerWritable(rt.wiki?.mode),
      ...entityGallery(t.svc, t.slug, ref, momentOf(t.svc, t.slug, q), { retired: q.retired === '1' }),
    }));
  });

  api.get('/wiki/gallery/image', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const ref = q.ref?.trim();
    if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name an image (ref).');
    return run(() => ({
      writable: ownerWritable(rt.wiki?.mode),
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
      ...(q.artist ? { artist: q.artist } : {}),
      ...(q.noArtist === '1' ? { noArtist: true } : {}),
    });
    const after = /^\d{1,9}$/.test(q.after ?? '') ? Number(q.after) : 0;
    const limit = Math.min(200, Math.max(1, /^\d{1,3}$/.test(q.limit ?? '') ? Number(q.limit) : 100));
    return run(() => {
      const w = t.svc.wiki(t.slug);
      rt.wiki?.art?.settleOrphans(t.svc, w.id);
      return {
        writable: ownerWritable(rt.wiki?.mode),
        filter,
        ...galleryList(t.svc, t.slug, filter, { after, limit }, momentOf(t.svc, t.slug, q)),
      };
    });
  });

  // ------------------------------------------------------------------------------------------- changes

  api.post('/wiki/gallery/note', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(imageNoteEditSchema, req.body);
    return run(() => saveImageNote(t.svc, t.slug, b));
  });

  api.post('/wiki/gallery/link', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(imageLinkEditSchema, req.body);
    return run(() => changeImageLink(t.svc, t.slug, b));
  });

  api.post('/wiki/gallery/main-portrait', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(mainPortraitSchema, req.body);
    return run(() => makeMainPortrait(t.svc, t.slug, b));
  });

  api.post('/wiki/gallery/bulk', { bodyLimit: 1024 * 1024 }, (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(bulkChangeSchema, req.body);
    return run(() => bulkChange(t.svc, t.slug, b));
  });

  // ------------------------------------------------------------------------------------------- the art import

  api.post('/wiki/gallery/import/file', async (req) => {
    const q = (req.query ?? {}) as Q;
    target(q); // the project's wiki is open and imported
    writable();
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
    target((req.query ?? {}) as Q);
    writable();
    const b = body(z.object({ upload: z.string().regex(UPLOAD_ID) }).strict(), req.body);
    await runAsync(() => art().discard(b.upload));
    return { discarded: true };
  });

  api.post('/wiki/gallery/import/start', async (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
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

  // ------------------------------------------------------------------------------------------- FB-140: the bin

  const imagesBody = z
    .object({
      images: z
        .array(z.string().regex(/^e_[0-9a-z]{16}$/))
        .min(1)
        .max(OWNER_BIN_MAX),
    })
    .strict();
  const bins = () => {
    const b = rt.wiki?.bin ?? null;
    if (!b) throw new AdminHttpError(503, 'IMAGES_UNAVAILABLE', 'The wiki has no image directory.');
    return b;
  };
  const confirmed = (yes: boolean | undefined, what: string) => {
    if (yes !== true)
      throw new AdminHttpError(400, 'CONFIRM', `${what} cannot be undone: confirm it (confirm: true).`);
  };

  api.post('/wiki/gallery/bin/preview', (req) => {
    const t = target((req.query ?? {}) as Q);
    const b = body(imagesBody, req.body);
    return run(() => binPreview(t.svc, t.slug, b.images));
  });

  api.get('/wiki/gallery/bin', (req) => {
    const t = target((req.query ?? {}) as Q);
    return run(() => {
      const v = binView(t.svc, t.slug);
      // FB-140 part 2 (ADR 0162 amendment 1): what the off-site copy did with each image deleted for good. Waiting when
      // the copy is not set up (or this bridge has none), and until its runner has removed it from Drive.
      const drive = rt.offsite?.imagesOnDrive(v.deleted.map((d) => d.file)) ?? null;
      // An image whose file another image still uses keeps its file (never listed in deleted-images.json, never asked
      // of the runner), so its copy on Drive stays too: `kept`, never waiting for ever.
      const dir = rt.wiki?.imageDir ?? null;
      const listed = dir ? readDeletedList(dir) : null;
      const kept = (file: string) =>
        dir !== null && !listed!.has(file) && existsSync(join(dir, relativePathOf(file)));
      return {
        writable: ownerWritable(rt.wiki?.mode),
        ...v,
        deleted: v.deleted.map(({ file, ...d }) => ({
          ...d,
          drive: kept(file)
            ? { state: 'kept' as const, at: null, error: null }
            : (drive?.images.get(file) ?? { state: 'waiting' as const, at: null, error: null }),
        })),
        olderDriveFolders: drive?.olderFolders ?? [],
      };
    });
  });

  api.post('/wiki/gallery/bin', async (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(
      imagesBody.extend({ now: z.boolean().optional(), confirmNow: z.boolean().optional() }).strict(),
      req.body,
    );
    if (b.now) confirmed(b.confirmNow, 'Deleting now');
    // With no image directory, "Delete now" is refused before anything goes in the bin.
    const job = b.now ? bins() : null;
    const r = run(() => binImages(t.svc, t.slug, b.images, { author: OWNER_AUTHOR, agent: false }));
    if (!job) return r;
    run(() =>
      dueNow(
        t.svc,
        t.slug,
        r.images.map((i) => i.bin),
      ),
    );
    const done = await job.run();
    return { ...r, deletedNow: done.deleted };
  });

  api.post('/wiki/gallery/bin/restore', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(
      z.union([
        z.object({ bin: BIN_UID }).strict(),
        // DASH-5: "Take all of these out", after several were put in the bin together.
        z.object({ bins: z.array(BIN_UID).min(1).max(OWNER_BIN_MAX) }).strict(),
      ]),
      req.body,
    );
    if ('bins' in b) return run(() => takeAllOutOfBin(t.svc, t.slug, b.bins, OWNER_AUTHOR));
    return run(() => takeOutOfBin(t.svc, t.slug, b.bin, OWNER_AUTHOR));
  });

  api.post('/wiki/gallery/bin/delete-now', async (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(
      z
        .object({
          bins: z.array(BIN_UID).min(1).max(OWNER_BIN_MAX),
          confirm: z.boolean(),
        })
        .strict(),
      req.body,
    );
    confirmed(b.confirm, 'Deleting now');
    run(() => dueNow(t.svc, t.slug, b.bins));
    const done = await bins().run();
    return { deleted: done.deleted, returned: done.returned, failed: done.failed };
  });

  api.post('/wiki/gallery/bin/empty', async (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    // DASH-5: the images the Bin view listed, and only those (one put in the bin since stays).
    const b = body(
      z.object({ bins: z.array(BIN_UID).min(1).max(EMPTY_BIN_MAX), confirm: z.boolean() }).strict(),
      req.body,
    );
    confirmed(b.confirm, 'Emptying the bin');
    const job = bins();
    const e = run(() => emptyListed(t.svc, t.slug, b.bins));
    const done = await job.run();
    return {
      deleted: done.deleted,
      returned: done.returned,
      failed: done.failed,
      passedOver: e.passedOver,
      addedSince: e.addedSince,
    };
  });

  api.post('/wiki/gallery/bin/leftovers', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    body(z.object({}).strict(), req.body);
    return run(() => ({ binned: binLeftovers(t.svc, t.slug, OWNER_AUTHOR) }));
  });

  api.get('/wiki/gallery/import/batch', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const uid = q.uid?.trim() ?? '';
    if (!/^ib_[0-9a-z]{16}$/.test(uid)) throw new AdminHttpError(400, 'INVALID', 'Name a batch (uid).');
    return run(() => art().status(t.svc, t.slug, uid));
  });
};
