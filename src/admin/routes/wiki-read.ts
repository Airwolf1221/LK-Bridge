/**
 * W4a (ADR 0119): the reading view's endpoints, `GET /api/admin/wiki/read/…`, behind the owner session like every admin
 * route. Read-only: they write neither wiki nor the bridge, and make no LegendKeeper request. Each takes `wiki=live`
 * (the default) or `wiki=trial`, and `asOf` (a date in the world's calendar; the world's present when absent), and
 * answers from the service's own read methods (src/wiki/reader.ts).
 *
 * - `info`: the wiki read, the date understood, whether a trial exists, the types.
 * - `entity?ref=`: an entity's page (an address, a former one, a name it has had, or a uid; a folded, merged or deleted
 *   uid lands on its target); `{ambiguous}` when a name means several.
 * - `document?uid=`: a document's HTML (cached per version, its references filled in as they stand).
 * - `relationships|timeline|questions|mentions?ref=`: the generated tabs.
 * - `search?q=&type=`, `browse?type=&species=&culture=&lifeState=&memberOf=&hideStubs=1`, `geography?parent=`,
 *   `documents` (wiki-level), `chronology?offset=&limit=`.
 * - W4b.1 (ADR 0120): `story?uid=`: a story as acts, then its chapter positions in order (plan and chapter, numbers,
 *   datelines, the Question Gate); `documents` also lists the stories, and `document` names a narrative document's
 *   story and a superseded guide's note.
 * - W4c.3 (ADR 0124): `browse` also takes `text=` (words in any name an entity has had). `collections`: the wiki's
 *   collections. `collection?uid=&offset=`: one, with a page of its entities and their headers as of the date.
 *   `collections-of?entity=`: the lists an entity is in, or could be added to.
 */
import {
  Ambiguous,
  browse,
  entityPage,
  geography,
  mentionsTab,
  questionsTab,
  readDate,
  relationshipsTab,
  search,
  timelineTab,
} from '../../wiki/reader.js';
import { collectionsOf, listCollections, readCollection } from '../../wiki/collections.js';
import { Fiction } from '../../wiki/fiction.js';
import { datelineOf, narrativeDoc } from '../../wiki/narrative.js';
import { renderDocument } from '../../wiki/render.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import { trialSlug } from '../../wiki/trial.js';
import { AdminHttpError } from '../http.js';
import { editorWritable } from './wiki-edit.js';
import type { Register } from './util.js';

type Q = Record<string, string | undefined>;

const int = (s: string | undefined, d: number) => {
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : d;
};

export const registerWikiRead: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;

  /** The wiki a request reads: live (the default) or the trial, and its slug for the project. */
  const target = (q: Q): { svc: WikiService; slug: string; which: 'live' | 'trial' } => {
    const p = ctx.project(q.project);
    const which = q.wiki === 'trial' ? 'trial' : 'live';
    let svc: WikiService | null;
    if (which === 'live') {
      svc = rt.wiki?.wiki() ?? null;
      if (!svc)
        throw new AdminHttpError(
          503,
          'WIKI_UNAVAILABLE',
          'The wiki is not open in this bridge (WIKI_ENABLED is off).',
        );
    } else {
      svc = rt.wiki?.trial?.wiki() ?? null;
      if (!svc)
        throw new AdminHttpError(
          404,
          'WIKI_NO_TRIAL',
          'There is no trial wiki yet: clone one from the live wiki.',
        );
    }
    const slug = which === 'live' ? p.name : trialSlug(p.name);
    try {
      svc.wiki(slug);
    } catch {
      throw new AdminHttpError(
        404,
        which === 'live' ? 'WIKI_NOT_IMPORTED' : 'WIKI_NO_TRIAL',
        which === 'live'
          ? `There is no wiki for ${p.name} yet: import it first.`
          : `The trial wiki has no ${slug}: clone it again from the live wiki.`,
      );
    }
    return { svc, slug, which };
  };

  const fail = (e: unknown): never => {
    if (e instanceof WikiError)
      throw new AdminHttpError(
        e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
        e.code,
        e.message,
      );
    throw e;
  };
  const dateOf = (svc: WikiService, slug: string, q: Q) => {
    try {
      return readDate(svc, slug, q.asOf);
    } catch (e) {
      if (e instanceof WikiError) throw new AdminHttpError(400, 'WIKI_DATE', e.message);
      throw e;
    }
  };
  const needRef = (q: Q): string => {
    const ref = q.ref?.trim();
    if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name an entity (ref).');
    return ref;
  };
  /** One read: the wiki and date resolved, WikiErrors in words. */
  const read = <T>(f: (t: ReturnType<typeof target> & { q: Q }) => T) =>
    ((req: { query: unknown }) => {
      const q = (req.query ?? {}) as Q;
      const t = target(q);
      try {
        return f({ ...t, q });
      } catch (e) {
        return fail(e);
      }
    }) as never;

  api.get(
    '/wiki/read/info',
    read(({ svc, slug, which, q }) => {
      const date = dateOf(svc, slug, q);
      const w = svc.wiki(slug);
      const t = rt.wiki?.trial?.wiki() ?? null;
      let trial = false;
      if (t)
        try {
          t.wiki(trialSlug(ctx.project(q.project).name));
          trial = true;
        } catch {
          trial = false;
        }
      // W4c.1 (ADR 0122): whether the owner may edit this wiki in the reader, and the types a new stub may take.
      const types = svc.db
        .prepare<[number], { key: string }>('SELECT DISTINCT key FROM types WHERE wiki_id = ? ORDER BY key')
        .all(w.id)
        .map((r) => ({ key: r.key, label: svc.store.typeDef(w.id, r.key)?.label ?? r.key }));
      return {
        wiki: which,
        slug,
        name: w.name,
        date,
        trial,
        documents: svc.wikiDocuments(slug).length,
        writable: editorWritable(rt.wiki?.mode, which),
        types,
      };
    }),
  );

  api.get(
    '/wiki/read/entity',
    read(({ svc, slug, which, q }) => {
      const date = dateOf(svc, slug, q);
      try {
        return { wiki: which, ...entityPage(svc, slug, needRef(q), date) };
      } catch (e) {
        if (e instanceof Ambiguous)
          return { wiki: which, date, ambiguous: { ref: e.ref, choices: e.choices } };
        throw e;
      }
    }),
  );

  api.get(
    '/wiki/read/document',
    read(({ svc, slug, q }) => {
      const uid = q.uid?.trim();
      if (!uid || !/^d_[0-9a-z]{16}$/.test(uid))
        throw new AdminHttpError(400, 'INVALID', 'Name a document (uid).');
      const d = renderDocument(svc, slug, uid);
      const owner = d.entity ? svc.store.entity(d.entity) : null;
      // W4b.1: a narrative document's place in its story (and its dateline); a guide the wiki superseded.
      const n = narrativeDoc(svc.db, uid);
      const row = svc.store.document(uid);
      const story = n?.narrative.story ? narrativeDoc(svc.db, n.narrative.story) : null;
      const dateline = n?.narrative.role === 'chapter' ? datelineOf(svc.calendar(slug), n.narrative) : null;
      return {
        ...d,
        entityName: owner?.display_name ?? null,
        entityAddress: owner?.slug ?? null,
        ...(n
          ? {
              narrative: {
                role: n.narrative.role,
                ...(n.narrative.number !== undefined ? { number: n.narrative.number } : {}),
                ...(n.narrative.act !== undefined ? { act: n.narrative.act } : {}),
                ...(dateline ? { dateline } : {}),
                story: story
                  ? { uid: story.uid, title: story.narrative.title ?? story.name }
                  : n.narrative.role === 'story'
                    ? { uid: n.uid, title: n.narrative.title ?? n.name }
                    : null,
              },
            }
          : {}),
        ...(row.superseded ? { superseded: JSON.parse(row.superseded) as unknown } : {}),
      };
    }),
  );

  api.get(
    '/wiki/read/relationships',
    read(({ svc, slug, q }) => relationshipsTab(svc, slug, needRef(q), dateOf(svc, slug, q))),
  );
  api.get(
    '/wiki/read/timeline',
    read(({ svc, slug, q }) => timelineTab(svc, slug, needRef(q))),
  );
  api.get(
    '/wiki/read/questions',
    read(({ svc, slug, q }) => questionsTab(svc, slug, needRef(q))),
  );
  api.get(
    '/wiki/read/mentions',
    read(({ svc, slug, q }) =>
      mentionsTab(svc, slug, needRef(q), { offset: int(q.offset, 0), limit: int(q.limit, 50) }),
    ),
  );

  api.get(
    '/wiki/read/search',
    read(({ svc, slug, q }) => {
      const text = q.q?.trim() ?? '';
      if (!text) return { names: [], passages: [], facts: [] };
      return search(svc, slug, text, { ...(q.type ? { type: q.type } : {}), limit: int(q.limit, 20) });
    }),
  );

  api.get(
    '/wiki/read/browse',
    read(({ svc, slug, q }) =>
      browse(svc, slug, dateOf(svc, slug, q), {
        ...(q.type ? { type: q.type } : {}),
        ...(q.species ? { species: q.species } : {}),
        ...(q.culture ? { culture: q.culture } : {}),
        ...(q.lifeState ? { lifeState: q.lifeState } : {}),
        ...(q.memberOf ? { memberOf: q.memberOf } : {}),
        ...(q.text?.trim() ? { text: q.text.trim().slice(0, 200) } : {}),
        hideStubs: q.hideStubs === '1' || q.hideStubs === 'true',
        offset: int(q.offset, 0),
        limit: int(q.limit, 100),
      }),
    ),
  );

  api.get(
    '/wiki/read/collections',
    read(({ svc, slug }) => listCollections(svc, slug)),
  );

  api.get(
    '/wiki/read/collection',
    read(({ svc, slug, q }) => {
      const uid = q.uid?.trim();
      if (!uid) throw new AdminHttpError(400, 'INVALID', 'Name a collection (uid).');
      return readCollection(svc, slug, uid, dateOf(svc, slug, q), {
        offset: int(q.offset, 0),
        limit: int(q.limit, 100),
      });
    }),
  );

  api.get(
    '/wiki/read/collections-of',
    read(({ svc, slug, q }) => {
      const ref = q.entity?.trim();
      if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name an entity.');
      return collectionsOf(svc, slug, svc.resolveMention(slug, ref));
    }),
  );

  api.get(
    '/wiki/read/geography',
    read(({ svc, slug, q }) => geography(svc, slug, dateOf(svc, slug, q), q.parent || undefined)),
  );

  api.get(
    '/wiki/read/documents',
    read(({ svc, slug }) => ({
      documents: svc.wikiDocuments(slug),
      stories: new Fiction(svc, slug).stories(),
    })),
  );

  api.get(
    '/wiki/read/story',
    read(({ svc, slug, q }) => {
      const uid = q.uid?.trim();
      if (!uid || !/^d_[0-9a-z]{16}$/.test(uid))
        throw new AdminHttpError(400, 'INVALID', 'Name a story (uid).');
      const f = new Fiction(svc, slug);
      return f.view(f.story(uid));
    }),
  );

  api.get(
    '/wiki/read/chronology',
    read(({ svc, slug, q }) =>
      svc.chronologyView(slug, { offset: int(q.offset, 0), limit: Math.min(200, int(q.limit, 100) || 100) }),
    ),
  );
};
