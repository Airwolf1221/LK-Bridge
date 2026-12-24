/**
 * W4a (ADR 0119): the reading view's endpoints, `GET /api/admin/wiki/read/…`, behind the owner session like every admin
 * route. Read-only: they write neither wiki nor the bridge, and make no LegendKeeper request. Each reads the live wiki
 * (W4f: there is no other) and takes `asOf` (a date in the world's calendar; the world's present when absent), and
 * answers from the service's own read methods (src/wiki/reader.ts).
 *
 * - `info`: the wiki read (its name), the date understood, whether the owner may edit it, the types.
 * - `entity?ref=&life=`: an entity's page (an address, a former one, a name it has had, or a uid; a folded, merged or
 *   deleted uid lands on its target); `{ambiguous}` when a name means several. R1.1 (ADR 0151): a life's address opens
 *   its person's page on that life (`arrival.life`), and `life=` chooses a person's open life.
 * - `document?uid=`: a document's HTML (cached per version, its references filled in as they stand).
 * - `life|relationships|timeline|questions|mentions|holders?ref=`: the generated tabs (FB-135: holders takes `section`,
 *   `offset` and `limit`, a section's page).
 * - `search?q=&type=`, `browse?type=&species=&culture=&lifeState=&memberOf=&hideStubs=1`, `geography?parent=`,
 *   `documents` (wiki-level), `chronology?offset=&limit=`.
 * - W4b.1 (ADR 0120): `story?uid=`: a story as acts, then its chapter positions in order (plan and chapter, numbers,
 *   datelines, the Question Gate); `documents` also lists the stories, and `document` names a narrative document's
 *   story and a superseded guide's note.
 * - W4c.3 (ADR 0124): `browse` also takes `text=` (words in any name an entity has had). `collections`: the wiki's
 *   collections. `collection?uid=&offset=`: one, with a page of its entities and their headers as of the date.
 *   `collections-of?entity=`: the lists an entity is in, or could be added to.
 * - W5c.1 (ADR 0142): `maps`: every map, nested by the places they depict. `map?ref=`: a map (or a place's first map)
 *   as of the date: its images, features and their truth, the slider's ticks (W5c.2: `hidden=1`, hidden ones too). `maps-of?ref=`: the maps an entity is on.
 *   `map-dates?pos=a,b,…&detail=`: positions in the world's calendar, in words (the slider's labels, from the engine).
 * - W5b.1 (ADR 0140): `timeline-scale`: the calendar's definition, the Ages and the present, so the reader draws with
 *   the same scale and calendar engine. `timeline-view?lane=…&lane=…&from=&to=&lo=&hi=&width=`: the lanes' rows and marks in
 *   a range (as written, or as positions) (bins where a row has too many; R1.2: `list=1`, every row and every mark). `timeline-mark?ref=`: one mark's panel (an event's participants
 *   by side and where it is told; a fact). `timelines`: the saved timelines. `saved-timeline?ref=&lo=&hi=&width=`: one,
 *   with its lanes drawn (`view=0`: without). `timelines-of?entity=`: those an entity has a lane in, or could be added to.
 * - W5c.2 (ADR 0143): `map-tiles?ref=`: how far the cutting of a map's images has gone (the editor's progress).
 */
import { compareLives } from '../../wiki/life-relationships.js';
import { lifeTab } from '../../wiki/life-tab.js';
import { tilingOf } from '../../wiki/maps/editor.js';
import { categoriesOf } from '../../wiki/categories.js';
import {
  Ambiguous,
  browse,
  resultLabels,
  entityNameAsOf,
  entityPage,
  linkPreview,
  geography,
  mentionsTab,
  holdersTab,
  questionsTab,
  readDate,
  relationshipsTab,
  resolve,
  search,
  SEARCH_KINDS,
  timelineTab,
} from '../../wiki/reader.js';
import { mapComparison, comparisonEvents } from '../../wiki/maps/comparison.js';
import { mapsList, mapsOf, mapView } from '../../wiki/maps/read.js';
import { DateProblem, POS_MAX, POS_MIN } from '../../wiki/dates.js';
import { CalendarError } from '../../calendar/errors.js';
import { collectionsOf, listCollections, readCollection } from '../../wiki/collections.js';
import {
  laneFromParam,
  timelineMark,
  timelineScale,
  timelineView,
  type LaneSpec,
} from '../../wiki/timeline.js';
import { listTimelines, rangeOfTimeline, readTimeline, rowIn, timelinesOf } from '../../wiki/timelines.js';
import { Fiction } from '../../wiki/fiction.js';
import { datelineOf, narrativeDoc } from '../../wiki/narrative.js';
import { renderDocument } from '../../wiki/render.js';
import type { WikiService } from '../../wiki/service.js';
import { WikiError } from '../../wiki/store.js';
import { AdminHttpError } from '../http.js';
import { liveWiki, ownerWritable, type WikiTarget } from './wiki-target.js';
import type { Register } from './util.js';

type Q = Record<string, string | undefined>;

const int = (s: string | undefined, d: number) => {
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : d;
};

export const registerWikiRead: Register = (api, ctx) => {
  const rt = ctx.deps.runtime;

  /** The live wiki for the request's project (W4f, ADR 0135: there is no other to choose). */
  const target = (q: Q): WikiTarget => liveWiki(ctx, q.project);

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
    read(({ svc, slug, q }) => {
      const date = dateOf(svc, slug, q);
      const w = svc.wiki(slug);
      // W4c.1 (ADR 0122): whether the owner may edit this wiki in the reader, and the types a new stub may take.
      const types = svc.store
        .typeKeys(w.id)
        .map((key) => ({ key, label: svc.store.typeDef(w.id, key)?.label ?? key }));
      return {
        slug,
        name: w.name,
        date,
        documents: svc.wikiDocuments(slug).length,
        writable: ownerWritable(rt.wiki?.mode),
        types,
      };
    }),
  );

  api.get(
    '/wiki/read/entity',
    read(({ svc, slug, q }) => {
      const date = dateOf(svc, slug, q);
      try {
        return { ...entityPage(svc, slug, needRef(q), date, { onPerson: true, life: q.life ?? null }) };
      } catch (e) {
        if (e instanceof Ambiguous) return { date, ambiguous: { ref: e.ref, choices: e.choices } };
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
      const date = dateOf(svc, slug, q);
      // W4b.1: a narrative document's place in its story (and its dateline); a guide the wiki superseded.
      const n = narrativeDoc(svc.db, uid);
      const row = svc.store.document(uid);
      const story = n?.narrative.story ? narrativeDoc(svc.db, n.narrative.story) : null;
      const dateline = n?.narrative.role === 'chapter' ? datelineOf(svc.calendar(slug), n.narrative) : null;
      return {
        ...d,
        // W4f: the entity's name as of the reader's date (the browser tab names the page by it).
        entityName: owner ? entityNameAsOf(svc, slug, owner.uid, date) : null,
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

  // R2.2 (ADR 0152, part 6): a link's preview card (name, type, span, portrait and description).
  api.get(
    '/wiki/read/preview',
    read(({ svc, slug, q }) => linkPreview(svc, slug, needRef(q), dateOf(svc, slug, q))),
  );

  api.get(
    '/wiki/read/compare-lives',
    read(({ svc, slug, q }) => compareLives(svc, slug, resolve(svc, slug, needRef(q)).uid)),
  );
  // FB-147: a person's life told in chapters.
  api.get(
    '/wiki/read/life',
    read(({ svc, slug, q }) => lifeTab(svc, slug, needRef(q), dateOf(svc, slug, q))),
  );
  api.get(
    '/wiki/read/relationships',
    read(({ svc, slug, q }) => relationshipsTab(svc, slug, needRef(q), dateOf(svc, slug, q), q.life)),
  );
  api.get(
    '/wiki/read/timeline',
    read(({ svc, slug, q }) => timelineTab(svc, slug, needRef(q))),
  );
  api.get(
    '/wiki/read/questions',
    read(({ svc, slug, q }) => questionsTab(svc, slug, needRef(q))),
  );
  // FB-135: Holders and members, the reverse of other pages' facts; `section` with `offset` for a section's next page.
  api.get(
    '/wiki/read/holders',
    read(({ svc, slug, q }) =>
      holdersTab(svc, slug, needRef(q), dateOf(svc, slug, q), {
        ...(q.section ? { section: q.section } : {}),
        offset: int(q.offset, 0),
        limit: int(q.limit, 50),
      }),
    ),
  );
  api.get(
    '/wiki/read/mentions',
    read(({ svc, slug, q }) =>
      mentionsTab(svc, slug, needRef(q), { offset: int(q.offset, 0), limit: int(q.limit, 50) }),
    ),
  );

  api.get(
    '/wiki/read/result-labels',
    read(({ svc, slug, q }) => resultLabels(svc, slug, (q.ids ?? '').split(','))),
  );

  api.get(
    '/wiki/read/search',
    read(({ svc, slug, q }) => {
      const text = q.q?.trim() ?? '';
      if (!text)
        return {
          names: [],
          passages: [],
          facts: [],
          totals: { names: 0, passages: 0, facts: 0, features: 0 },
        };
      // DASH-10: one kind at a time past the first page (“Show more”); a fact's standing at the reader's date.
      const kind = SEARCH_KINDS.find((k) => k === q.kind);
      return search(svc, slug, text, {
        ...(q.type ? { type: q.type } : {}),
        limit: int(q.limit, 20),
        ...(kind ? { kind, offset: int(q.offset, 0) } : {}),
        date: dateOf(svc, slug, q),
      });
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

  // W5b.1 (ADR 0140): timelines.
  const num = (s: string | undefined): number | undefined => {
    if (s === undefined || s.trim() === '') return undefined;
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
  };
  const range = (q: Q) => {
    const lo = num(q.lo);
    const hi = num(q.hi);
    const width = num(q.width);
    return {
      ...(lo !== undefined ? { lo } : {}),
      ...(hi !== undefined ? { hi } : {}),
      ...(width !== undefined ? { width } : {}),
    };
  };

  api.get(
    '/wiki/read/timeline-scale',
    read(({ svc, slug }) => timelineScale(svc, slug).info),
  );

  api.get(
    '/wiki/read/timeline-view',
    read(({ svc, slug, q }) => {
      // A repeated parameter arrives as a list.
      const raw = (q as Record<string, string | string[] | undefined>).lane;
      const lanes = (Array.isArray(raw) ? raw : raw ? [raw] : [])
        .map(laneFromParam)
        .filter((l): l is LaneSpec => l !== null);
      // The range as written (`from`, `to`: the page's address), else as positions (`lo`, `hi`: while panning).
      const from = q.from?.trim() ? readDate(svc, slug, q.from.trim()).spec : null;
      const to = q.to?.trim() ? readDate(svc, slug, q.to.trim()).spec : null;
      const written = rangeOfTimeline(svc, slug, from, to);
      // R1.2 (ADR 0151): `list=1`, the list's view: every row, and every mark rather than bins, with the event
      // categories (their order and colours) for its tracks.
      const stored = q.saved ? rowIn(svc, slug, q.saved) : null;
      const view = timelineView(svc, slug, {
        ...(stored
          ? { saved: { lanes: JSON.parse(stored.lanes) as LaneSpec[], legacy: !!stored.legacy_rows } }
          : {}),
        lanes,
        ...written,
        ...range(q),
        asOf: dateOf(svc, slug, q),
        ...(q.undatedAfter ? { undatedAfter: q.undatedAfter } : {}),
        ...(q.list === '1' ? { list: true } : {}),
      });
      if (q.list !== '1') return view;
      return { ...view, categories: categoriesOf(svc.store.typeDef(svc.wiki(slug).id, 'event')) };
    }),
  );

  api.get(
    '/wiki/read/timeline-mark',
    read(({ svc, slug, q }) => timelineMark(svc, slug, needRef(q), dateOf(svc, slug, q))),
  );

  api.get(
    '/wiki/read/timelines',
    read(({ svc, slug }) => listTimelines(svc, slug)),
  );

  api.get(
    '/wiki/read/saved-timeline',
    read(({ svc, slug, q }) =>
      readTimeline(svc, slug, needRef(q), dateOf(svc, slug, q), {
        ...range(q),
        ...(q.view === '0' ? { view: false } : {}),
      }),
    ),
  );

  api.get(
    '/wiki/read/timelines-of',
    read(({ svc, slug, q }) => {
      const ref = q.entity?.trim();
      if (!ref) throw new AdminHttpError(400, 'INVALID', 'Name an entity.');
      return timelinesOf(svc, slug, svc.resolveMention(slug, ref));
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

  api.get(
    '/wiki/read/maps',
    read(({ svc, slug, q }) => mapsList(svc, slug, dateOf(svc, slug, q))),
  );

  api.get(
    '/wiki/read/map',
    read(({ svc, slug, q }) =>
      mapView(svc, slug, needRef(q), dateOf(svc, slug, q), { hidden: q.hidden === '1' }),
    ),
  );

  const comparisonStart = (svc: WikiService, slug: string, q: Q) => {
    if (!q.from?.trim()) throw new AdminHttpError(400, 'INVALID', 'Pin a start date.');
    return readDate(svc, slug, q.from);
  };
  api.get(
    '/wiki/read/map-comparison',
    read(({ svc, slug, q }) => {
      if (!q.polity) throw new AdminHttpError(400, 'INVALID', 'Choose a polity.');
      return mapComparison(
        svc,
        slug,
        needRef(q),
        q.polity,
        comparisonStart(svc, slug, q),
        dateOf(svc, slug, q),
      );
    }),
  );
  api.get(
    '/wiki/read/map-events',
    read(({ svc, slug, q }) =>
      comparisonEvents(
        svc,
        slug,
        needRef(q),
        q.unlocated === '1',
        comparisonStart(svc, slug, q),
        dateOf(svc, slug, q),
      ),
    ),
  );

  api.get(
    '/wiki/read/maps-of',
    read(({ svc, slug, q }) => mapsOf(svc, slug, needRef(q), dateOf(svc, slug, q))),
  );

  // W5c.2 (ADR 0143): how far the cutting of a map's images has gone (the editor's progress).
  api.get(
    '/wiki/read/map-tiles',
    read(({ svc, slug, q }) => tilingOf(svc, slug, needRef(q), rt.wiki?.imageDir ?? null)),
  );

  api.get(
    '/wiki/read/map-dates',
    read(({ svc, slug, q }) => {
      const list = (q.pos ?? '').split(',').filter(Boolean).slice(0, 100).map(Number);
      if (!list.length || list.some((n) => !Number.isSafeInteger(n) || n <= POS_MIN || n >= POS_MAX))
        throw new AdminHttpError(400, 'INVALID', 'Give positions (pos=a,b,…) in the calendar.');
      const detail = Math.min(5, Math.max(1, int(q.detail, 3))) as 1 | 2 | 3 | 4 | 5;
      const cal = svc.calendar(slug);
      try {
        return { dates: list.map((pos) => ({ pos, text: cal.format(pos, detail) })) };
      } catch (e) {
        // A position past either end of the calendar (the engine says which minutes it has).
        if (e instanceof CalendarError || e instanceof DateProblem)
          throw new AdminHttpError(400, 'INVALID', e.message);
        throw e;
      }
    }),
  );
};
