/**
 * W4c.1 (ADR 0122): the owner's editor in the reader, `…/api/admin/wiki/edit/…`, behind the owner session like every
 * admin route. Each works on the live wiki (W4f, ADR 0135: there is no other), and writes only while it is primary
 * (as Revert on Review). No route here makes a LegendKeeper request.
 *
 * - `GET edit/document?uid=`: a document as the editor opens it (blocks with versions; what its references show).
 * - `POST edit/changes` `{document, base, section?}`: what changed under the editor since its versions (W4c.4: with
 *   `section`, only passages added inside the section are news).
 * - `POST edit/save` `{document, order, blocks, base, names?, summary?, section?}`: one revision by the owner (W4c.4:
 *   `section: {after, before}` saves one section, touching nothing outside it). 409
 *   `EDIT_CONFLICT` with `{conflicts, refs}` when a block the owner changed was changed by someone else meanwhile;
 *   400 with the store's words when a live check refuses it (the edit stays open in the editor).
 * - `POST edit/names` `{document, blocks}`: the new proper names in the owner's unsaved words, with likely entities.
 * - `GET edit/mentions?q=&type=`: entities by any name they have had, earlier names labelled, for `@` and `[[`.
 * - `GET edit/facts?entity=`: an entity's facts for the fact-reference picker, each value with its precision.
 * - `POST edit/refs` `{entities, facts}`: what mentions and fact references show now.
 *
 * W4c.2 (ADR 0123): facts in place, and new pages.
 *
 * - `GET edit/fact?uid=`: a fact's form (its level, field, value, period, canon status, note, as it stands).
 * - `GET edit/fields?entity=`: the fields an entity's facts can have, and the levels (person, lives) they sit at.
 * - `GET edit/type-fields?type=`: a type's fields, the identity facts first (a new entity's form).
 * - `GET edit/vocabulary?property=&q=`: a vocabulary's values in use, for suggestions.
 * - `POST edit/date` `{input}`: a date read and said back in words, or refused in words (400 `INVALID`).
 * - `POST edit/facts` `{changes, summary?}`: changed, new and retracted facts as one owner revision. 409
 *   `FACT_CONFLICT` with `{conflicts}` when a fact was changed by someone else since the form opened it.
 * - `POST edit/rename` `{entity, name, from}`: a new name from a date.
 * - `POST edit/link` `{entity, rel, to?, document?, remove?}`: a sidebar link added or removed.
 * - `GET edit/close-names?name=&type=`: the entities a new name is close to.
 * - `POST edit/entity` `{type, name, nameFrom?, facts?, distinct?}`: a new entity (a stub), or `{ask}` first when its name
 *   is close to an existing one's.
 * - `POST edit/document` `{entity, name, scope?}`: a new document on an entity, opened in the editor.
 *
 * W4c.3 (ADR 0124): collections, each change one owner revision (revertible, not canon).
 *
 * - `POST edit/collection` `{title, description?, list | query}`: a new collection.
 * - `POST edit/collection/change` `{collection, version, title?, description?, list? | query?}`: changed; 409
 *   `CONFLICT` when it changed since `version`.
 * - `POST edit/collection/add` `{collection, entity, note?}`: an entity added to the end of a list.
 * - `POST edit/collection/delete` `{collection, version}`: deleted (Revert puts it back).
 *
 * W5b.1 (ADR 0140): saved timelines, each change one owner revision (revertible, not canon).
 *
 * - `POST edit/timeline` `{title, description?, lanes, from?, to?}`: a new saved timeline.
 * - `POST edit/timeline/change` `{timeline, version, title?, description?, lanes?, from?, to?}`: changed; 409 when it
 *   changed since.
 * - `POST edit/timeline/add` `{timeline, entity}`: an entity's lane added at the end (“Add to timeline”).
 * - `POST edit/timeline/delete` `{timeline, version}`: deleted (Revert puts it back).
 *
 * W4e (ADR 0132): retiring a document.
 *
 * - `GET edit/retire?document=&redirect=&factsTo=`: what retiring it would do (what moves, what is re-pointed and where,
 *   what is kept, for an index what is not otherwise reached); changes nothing.
 * - `POST edit/retire` `{document, redirect?, factsTo?, summary?}`: retired, as one owner revision (Revert restores it).
 *
 * R2.1 (ADR 0152): the owner's controls for documents (src/wiki/owner-pages.ts), each one owner revision made with the
 * versions read; 409 `CONFLICT` in plain words when something changed since.
 *
 * - `POST edit/document/rename` `{document, version, name}`: renamed (another document's name refused, saying so).
 * - `POST edit/documents/order` `{entity, documents: [{uid, version}]} | {entity, automatic: true}`: arranged (manual
 *   order), or Sort A–Z (automatic). `edit/retire` also takes `version`.
 * - `GET edit/entity/delete?entity=&to=`: what deleting an entity takes with it and what refers to it, grouped, with
 *   what each choice would do in words; changes nothing.
 * - `POST edit/entity/delete` `{entity, version, references?: send|plain, to?}`: one revision deleting it with its
 *   documents, lives and (a map's) features; what refers to it sent to `to`, or left as plain words.
 *
 * W5c.1 (ADR 0142): a map's scale.
 *
 * - `POST edit/map/scale` `{map, version, scale?: {a, b, distance, unit?} | {perPixel, unit?} | null, speeds?}`: the
 *   scale (by two points and their distance, or as a value) and the named speeds, as one owner revision; 409
 *   `CONFLICT` when the map changed since `version`.
 *
 * W5c.2 (ADR 0143): the owner's map editor (src/wiki/maps/editor.ts), each change one owner revision; 409 `CONFLICT`
 * when a feature or the map changed since the version it was made on.
 *
 * - `POST edit/map/save` `{map, changes: [{op: add|change|delete|place, …}], summary?}`: drawn, moved, restyled,
 *   grouped, linked, dated, hidden or deleted features, and the map's place.
 * - `POST edit/map/moment` `{map, from, at}`: a political layer copied to a new date.
 * - `POST edit/map/new` `{name | map, image, place?}`: a map of an image the wiki holds; its tiles are cut in the background.
 * - `POST edit/map/painted` `{map, version, image, name, start, end?}`: a painted political image with its period.
 *
 * R2.1 (ADR 0152, part 5): a map's art, each change one owner revision made with the map's version.
 *
 * - `GET edit/map/art?map=&image=&painted=`: what replacing the base image (or painted image `painted`) would do, and
 *   a warning when the new image's shape differs.
 * - `POST edit/map/art` `{map, version, image, painted?}`: replaces it; with a new base image the features are moved
 *   with the frame.
 * - `POST edit/map/painted/remove` `{map, version, painted}`: takes a painted image off the map (it stays in the
 *   Gallery).
 */
import * as z from 'zod';
import {
  mapArtPreview,
  mapArtSchema,
  removePainted,
  removePaintedSchema,
  replaceMapArt,
  setMapScale,
  setScaleSchema,
} from '../../wiki/maps/owner.js';
import {
  addPainted,
  addPaintedSchema,
  mapSaveSchema,
  newMap,
  newMapSchema,
  newMoment,
  newMomentSchema,
  saveMap,
} from '../../wiki/maps/editor.js';
import {
  changesSince,
  EditConflictError,
  editorDocument,
  editorRefs,
  mentionChoices,
  namesToOffer,
  saveDocument,
} from '../../wiki/owner-edit.js';
import {
  changeLink,
  closeNames,
  dateInputSchema,
  factForm,
  FactConflictError,
  fieldsFor,
  linkChangeSchema,
  newDocument,
  newDocumentSchema,
  retireDocument,
  retireSchema,
  newEntity,
  newEntitySchema,
  readDateInput,
  renameEntity,
  renameSchema,
  saveFacts,
  typeFields,
  saveFactsSchema,
  vocabularyOf,
} from '../../wiki/owner-facts.js';
import {
  addToCollection,
  addToCollectionSchema,
  changeCollection,
  changeCollectionSchema,
  deleteCollection,
  deleteCollectionSchema,
  makeCollection,
  makeCollectionSchema,
} from '../../wiki/collections.js';
import {
  addToTimeline,
  addToTimelineSchema,
  changeTimeline,
  changeTimelineSchema,
  deleteTimeline,
  deleteTimelineSchema,
  makeTimeline,
  makeTimelineSchema,
} from '../../wiki/timelines.js';
import {
  deleteEntityOwner,
  deleteEntitySchema,
  entityDeletePreview,
  moveEvent,
  moveEventSchema,
  orderDocuments,
  orderDocumentsSchema,
  newDescription,
  newDescriptionSchema,
  passageLinksTo,
  renameDocument,
  renameDocumentSchema,
} from '../../wiki/owner-pages.js';
import { factRef } from '../../wiki/render.js';
import { WikiError } from '../../wiki/store.js';
import { AdminHttpError } from '../http.js';
import type { Register } from './util.js';
import { liveWiki, ownerWritable, requireWritable, type WikiTarget } from './wiki-target.js';

type Q = Record<string, string | undefined>;

const uidList = (prefix: string) =>
  z
    .array(z.string().regex(new RegExp(`^${prefix}_[0-9a-z]{16}$`)))
    .max(2000)
    .optional();

const BLOCK = /^b_[0-9a-z]{16}$/;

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
  // W4c.4 (ADR 0125): a section's save, placed against its neighbours.
  section: z
    .object({ after: z.string().regex(BLOCK).nullable(), before: z.string().regex(BLOCK).nullable() })
    .optional(),
});

export const registerWikiEdit: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;

  /** W4f (ADR 0135): the live wiki, the only one. */
  const target = (q: Q): WikiTarget => liveWiki(ctx, q.project);
  const writable = () => requireWritable(rt.wiki?.mode);

  const fail = (e: unknown): never => {
    if (e instanceof EditConflictError)
      throw new AdminHttpError(409, 'EDIT_CONFLICT', e.message, { conflicts: e.conflicts, refs: e.refs });
    if (e instanceof FactConflictError)
      throw new AdminHttpError(409, 'FACT_CONFLICT', e.message, { conflicts: e.conflicts });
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
      writable: ownerWritable(rt.wiki?.mode),
    }));
  });

  api.post('/wiki/edit/changes', (req) => {
    const t = target((req.query ?? {}) as Q);
    const b = z
      .object({
        document: z.string().regex(/^d_[0-9a-z]{16}$/),
        base: z.record(z.string(), z.number().int()),
        section: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!b.success)
      throw new AdminHttpError(400, 'INVALID', 'Send the document and the versions the editor holds.');
    return run(() =>
      changesSince(t.svc, t.slug, b.data.document, b.data.base, { section: b.data.section === true }),
    );
  });

  api.post('/wiki/edit/save', { bodyLimit: 8 * 1024 * 1024 }, (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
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
  // ------------------------------------------------------------------------------------- W4c.2: facts in place

  /** A body read with its schema, or a 400 naming the first problems. */
  const body = <T>(schema: z.ZodType<T>, raw: unknown, what: string): T => {
    const b = schema.safeParse(raw);
    if (!b.success)
      throw new AdminHttpError(
        400,
        'INVALID',
        `${what} was not understood: ${b.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
          .join('; ')}.`,
      );
    return b.data;
  };

  api.get('/wiki/edit/fact', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const uid = q.uid?.trim();
    if (!uid || !/^f_[0-9a-z]{16}$/.test(uid)) throw new AdminHttpError(400, 'INVALID', 'Name a fact (uid).');
    return run(() => factForm(t.svc, t.slug, uid));
  });

  api.get('/wiki/edit/fields', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const ref = q.entity?.trim();
    if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name an entity.');
    return run(() => fieldsFor(t.svc, t.slug, ref));
  });

  api.get('/wiki/edit/type-fields', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const type = q.type?.trim();
    if (!type) throw new AdminHttpError(400, 'INVALID', 'Name a type.');
    return run(() => typeFields(t.svc, t.slug, type));
  });

  api.get('/wiki/edit/vocabulary', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const property = q.property?.trim();
    if (!property) throw new AdminHttpError(400, 'INVALID', 'Name a field.');
    return run(() => ({ values: vocabularyOf(t.svc, t.slug, property, (q.q ?? '').slice(0, 80)) }));
  });

  api.post('/wiki/edit/date', (req) => {
    const t = target((req.query ?? {}) as Q);
    const b = body(z.object({ input: dateInputSchema }), req.body, 'The date');
    return run(() => readDateInput(t.svc, t.slug, b.input));
  });

  api.post('/wiki/edit/facts', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(saveFactsSchema, req.body, 'The save');
    return run(() => saveFacts(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/rename', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(renameSchema, req.body, 'The rename');
    return run(() => renameEntity(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/link', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(linkChangeSchema, req.body, 'The link');
    return run(() => changeLink(t.svc, t.slug, b));
  });

  api.get('/wiki/edit/close-names', (req) => {
    const q = (req.query ?? {}) as Q;
    const t = target(q);
    const name = q.name?.trim();
    const type = q.type?.trim();
    if (!name || !type) throw new AdminHttpError(400, 'INVALID', 'Give a name and a type.');
    return run(() => closeNames(t.svc, t.slug, name.slice(0, 300), type));
  });

  api.post('/wiki/edit/entity', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(newEntitySchema, req.body, 'The new entity');
    return run(() => newEntity(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/document', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(newDocumentSchema, req.body, 'The new document');
    return run(() => newDocument(t.svc, t.slug, b));
  });

  api.get('/wiki/edit/retire', (req) => {
    const q = (req.query ?? {}) as Q & { document?: string; redirect?: string; factsTo?: string };
    const t = target(q);
    const b = body(
      retireSchema.omit({ summary: true, version: true }),
      {
        document: q.document?.trim(),
        ...(q.redirect?.trim() ? { redirect: q.redirect.trim() } : {}),
        ...(q.factsTo?.trim() ? { factsTo: q.factsTo.trim() } : {}),
      },
      'The document',
    );
    // R2.1 (ADR 0152): with the passages elsewhere that link into it, listed first in the Delete dialog.
    return run(() => ({
      ...t.svc.retirePreview(t.slug, b),
      passageLinks: passageLinksTo(t.svc, t.slug, b.document),
    }));
  });

  api.post('/wiki/edit/retire', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(retireSchema, req.body, 'The retirement');
    return run(() => retireDocument(t.svc, t.slug, b));
  });

  // R2.2 (ADR 0152, part 6): the entity's description to edit (made, as a revision, when it has none).
  api.post('/wiki/edit/description', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(newDescriptionSchema, req.body, 'The entity');
    return run(() => newDescription(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/document/rename', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(renameDocumentSchema, req.body, 'The new name');
    return run(() => renameDocument(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/timeline/move', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(moveEventSchema, req.body, 'The move');
    return run(() => moveEvent(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/tag', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(
      z.object({ entity: z.string().min(1), tag: z.string().trim().min(1), remove: z.boolean() }),
      req.body,
      'The tag',
    );
    return run(() => {
      const r = t.svc.edit(t.slug, { author: 'owner', summary: b.remove ? 'Removed a tag' : 'Added a tag' }, [
        { op: b.remove ? 'remove_tag' : 'add_tag', entity: b.entity, tag: b.tag },
      ]);
      return {
        revision: r.revision,
        findings: r.findings ?? [],
        message: r.newTags?.length ? 'Added a new tag to the wiki.' : 'Saved the tags.',
      };
    });
  });
  api.post('/wiki/edit/documents/order', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(orderDocumentsSchema, req.body, 'The order');
    return run(() => orderDocuments(t.svc, t.slug, b));
  });

  api.get('/wiki/edit/entity/delete', (req) => {
    const q = (req.query ?? {}) as Q & { entity?: string; to?: string };
    const t = target(q);
    const ref = q.entity?.trim();
    if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name the entity.');
    return run(() => entityDeletePreview(t.svc, t.slug, ref.slice(0, 300), q.to?.trim() || undefined));
  });

  api.post('/wiki/edit/entity/delete', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(deleteEntitySchema, req.body, 'The deletion');
    return run(() => deleteEntityOwner(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/collection', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(makeCollectionSchema, req.body, 'The collection');
    return run(() => makeCollection(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/collection/change', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(changeCollectionSchema, req.body, 'The change');
    return run(() => changeCollection(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/collection/add', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(addToCollectionSchema, req.body, 'The addition');
    return run(() => addToCollection(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/collection/delete', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(deleteCollectionSchema, req.body, 'The deletion');
    return run(() => deleteCollection(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/timeline', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(makeTimelineSchema, req.body, 'The timeline');
    return run(() => makeTimeline(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/timeline/change', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(changeTimelineSchema, req.body, 'The change');
    return run(() => changeTimeline(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/timeline/add', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(addToTimelineSchema, req.body, 'The addition');
    return run(() => addToTimeline(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/timeline/delete', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(deleteTimelineSchema, req.body, 'The deletion');
    return run(() => deleteTimeline(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/map/scale', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(setScaleSchema, req.body, 'The scale');
    return run(() => setMapScale(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/map/save', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(mapSaveSchema, req.body, 'The changes');
    return run(() => saveMap(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/map/moment', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(newMomentSchema, req.body, 'The new moment');
    return run(() => newMoment(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/map/new', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(newMapSchema, req.body, 'The new map');
    return run(() => newMap(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/map/painted', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(addPaintedSchema, req.body, 'The painted image');
    return run(() => addPainted(t.svc, t.slug, b));
  });

  api.get('/wiki/edit/map/art', (req) => {
    const q = (req.query ?? {}) as Q & { map?: string; image?: string; painted?: string };
    const t = target(q);
    const map = q.map?.trim();
    const image = q.image?.trim();
    if (!map || !image) throw new AdminHttpError(400, 'INVALID', 'Name the map and the new image.');
    const painted = q.painted === undefined || q.painted === '' ? undefined : Number(q.painted);
    if (painted !== undefined && !(Number.isInteger(painted) && painted >= 0))
      throw new AdminHttpError(400, 'INVALID', 'painted is the index of one of the map’s painted images.');
    return run(() =>
      mapArtPreview(t.svc, t.slug, { map: map.slice(0, 300), image: image.slice(0, 300), painted }),
    );
  });

  api.post('/wiki/edit/map/art', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(mapArtSchema, req.body, 'The new image');
    return run(() => replaceMapArt(t.svc, t.slug, b));
  });

  api.post('/wiki/edit/map/painted/remove', (req) => {
    const t = target((req.query ?? {}) as Q);
    writable();
    const b = body(removePaintedSchema, req.body, 'The painted image');
    return run(() => removePainted(t.svc, t.slug, b));
  });
};
