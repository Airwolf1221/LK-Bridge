/**
 * W5c.1 (ADR 0142): reading maps (the reader's map page, its list of maps, an entity's Maps section; `wiki_map` in
 * W5c.2). Every answer is as of a date, and every date in it comes from the calendar engine.
 *
 * - `mapView`: a map as of the date: its base image (or the painted political image its period chooses), its tiles, its
 *   scale and speeds, the ticks of the slider (the moments its political layers and painted images begin), and its
 *   features with their truth (hidden ones counted, not sent). Each feature also carries its period as positions
 *   (`spans`), so the slider can preview a date while it moves; the answer on release is this one, with decision 1's
 *   precedence of the facts.
 * - `mapsList`: every map, nested by the places they depict (a map inside the nearest map whose place contains its
 *   place, by `contained_in` as of the date): the world map, then the continents, then their regions.
 * - `mapsOf`: the maps that show an entity (its own maps, and those with a feature linked to it).
 */
import { describer } from '../asof.js';
import type { ReaderDate } from '../reader.js';
import { resolve } from '../reader.js';
import { readerHref } from '../render.js';
import type { WikiService } from '../service.js';
import { WikiError, type EntityRow } from '../store.js';
import { POS_MAX, POS_MIN, type DateSpec, type Range } from '../dates.js';
import {
  boundsOf,
  featureStateOf,
  mapRow,
  mapStateOf,
  MAP_TYPE,
  type Certainty,
  type FeatureRow,
  type FeatureState,
  type Geometry,
  type MapRow,
  type Meaning,
  type Scale,
  type Speed,
  type Style,
} from './model.js';
import { insidePolygons, MapJudge, type MapTruth } from './period.js';
import { tileInfo, type TileInfo } from './tiles.js';

export interface MapEntityRef {
  readonly uid: string;
  readonly name: string;
  readonly href: string;
  readonly type: string;
  /** The map of its own, when it has one (a nested map). */
  readonly map?: { readonly uid: string; readonly name: string };
}

export interface MapFeatureView {
  readonly uid: string;
  readonly version: number;
  readonly type: FeatureState['type'];
  readonly name: string;
  readonly geometry: Geometry;
  readonly style: Style;
  readonly group: string;
  readonly entity: MapEntityRef | null;
  readonly meaning: Meaning | null;
  readonly period: {
    readonly start: string | null;
    readonly end: string | null;
    readonly certainty: Certainty;
  };
  /** The period as positions, for the slider's preview: each piece and its truth (true, possibly). */
  readonly spans: readonly {
    readonly lo: number;
    readonly hi: number;
    readonly truth: 'true' | 'possibly';
  }[];
  readonly truth: MapTruth;
  readonly reason?: string;
  readonly byFacts?: true;
  readonly bounds: readonly [number, number, number, number];
  /** W5c.2: hidden (sent only to the editor). */
  readonly hidden?: true;
}

export interface MapImageView {
  readonly uid: string;
  readonly name: string;
  readonly sha: string;
  readonly width: number;
  readonly height: number;
  readonly tiles: TileInfo;
}

export interface MapView {
  readonly uid: string;
  readonly version: number;
  readonly name: string;
  readonly href: string;
  readonly date: ReaderDate;
  readonly places: MapEntityRef[];
  readonly place: MapEntityRef | null;
  /** The base image. */
  readonly image: MapImageView;
  /** The image shown as of the date: the base image, or a painted political image and its truth. */
  readonly shown: {
    readonly painted: number | null;
    readonly image: MapImageView;
    readonly truth: MapTruth;
    readonly reason?: string;
  };
  readonly painted: readonly (MapImageView & {
    readonly title: string;
    readonly start: string | null;
    readonly end: string | null;
    readonly certainty: Certainty;
    readonly spans: MapFeatureView['spans'];
  })[];
  readonly scale: Scale | null;
  readonly speeds: readonly Speed[];
  /** Hours in the world's day, from the calendar (Arkona's is 30), for travel times. */
  readonly hoursPerDay: number;
  /** The slider's marks: the moments the political layers and painted images begin. */
  readonly ticks: readonly { readonly text: string; readonly lo: number; readonly hi: number }[];
  /** The slider's ends (positions), around the ticks and the date. */
  readonly range: { readonly lo: number; readonly hi: number };
  /** The date asked about, as positions. */
  readonly at: Range;
  /** How precisely the slider names a position (1 a year, 2 a month, 3 a day), from the calendar and the range. */
  readonly sliderDetail: 1 | 2 | 3;
  readonly features: readonly MapFeatureView[];
  readonly counts: { readonly features: number; readonly hidden: number; readonly shown: number };
  /** The map that contains this one (its place's nearest mapped container), for the way back up. */
  readonly parent: { readonly uid: string; readonly name: string } | null;
}

/** A map's entity, from its uid or address, or the first map of a place given instead. */
export function mapEntity(svc: WikiService, slug: string, ref: string): EntityRow {
  const w = svc.wiki(slug);
  const e = svc.store.follow(svc.store.entity(resolve(svc, slug, ref).uid));
  if (e.type_key === MAP_TYPE) {
    const r = mapRow(svc.store, e.id);
    if (!r || r.deleted) throw new WikiError('NOT_FOUND', `${e.display_name} has no map.`);
    return e;
  }
  const of = mapsDepicting(svc, w.id, e.id);
  if (!of.length)
    throw new WikiError('NOT_FOUND', `${e.display_name} has no map (a map or the place one depicts).`);
  return svc.store.entity(of[0]!.entity_id);
}

function mapsDepicting(svc: WikiService, wikiId: number, placeId: number): MapRow[] {
  return svc.db
    .prepare<[number, number], MapRow>(
      `SELECT m.* FROM maps m JOIN entities e ON e.id = m.entity_id
        JOIN map_places p ON p.map_id = m.entity_id
        WHERE m.wiki_id = ? AND p.place_id = ? AND m.deleted = 0 AND e.deleted = 0
        ORDER BY e.display_name COLLATE NOCASE, m.entity_id`,
    )
    .all(wikiId, placeId);
}

function imageView(svc: WikiService, uid: string): MapImageView {
  const e = svc.store.follow(svc.store.entity(uid));
  const f = svc.db
    .prepare<[number], { sha256: string; width: number; height: number }>(
      'SELECT f.sha256, f.width, f.height FROM images i JOIN image_files f ON f.sha256 = i.file_sha256 WHERE i.entity_id = ?',
    )
    .get(e.id);
  if (!f) throw new WikiError('NOT_FOUND', `${e.display_name} is not an image the wiki holds.`);
  return {
    uid: e.uid,
    name: e.display_name,
    sha: f.sha256,
    width: f.width,
    height: f.height,
    tiles: tileInfo(svc.db, f.sha256, f.width, f.height),
  };
}

/** The positions a period is true or possibly at (the slider's preview); positions are the engine's. */
function spansOf(
  judge: MapJudge,
  start: DateSpec | null,
  end: DateSpec | null,
  certainty: Certainty,
): { lo: number; hi: number; truth: 'true' | 'possibly' }[] {
  if (!start && !end) return [{ lo: POS_MIN, hi: POS_MAX, truth: 'true' }];
  const s = start ? judge.range(start) : { lo: POS_MIN, hi: POS_MIN };
  const e = end ? judge.range(end) : { lo: POS_MAX, hi: POS_MAX };
  if (!s || !e) return [{ lo: POS_MIN, hi: POS_MAX, truth: 'possibly' }];
  if (certainty === 'throughout') {
    const out: { lo: number; hi: number; truth: 'true' | 'possibly' }[] = [];
    if (s.hi > s.lo && start) out.push({ lo: s.lo, hi: s.hi, truth: 'possibly' });
    if (e.lo > s.hi) out.push({ lo: s.hi, hi: e.lo, truth: 'true' });
    if (end && e.hi > e.lo) out.push({ lo: e.lo, hi: e.hi, truth: 'possibly' });
    return out;
  }
  // A start with no known moment is never certain (MapJudge.period).
  if (start && (s.lo <= POS_MIN || s.hi >= POS_MAX))
    return [{ lo: POS_MIN, hi: end ? e.lo : POS_MAX, truth: 'possibly' }];
  return [
    ...(start ? [{ lo: s.lo, hi: s.hi, truth: 'true' as const }] : []),
    ...(e.lo > s.hi ? [{ lo: s.hi, hi: e.lo, truth: 'possibly' as const }] : []),
  ];
}

function entityRef(svc: WikiService, wikiId: number, uid: string | null): MapEntityRef | null {
  if (!uid) return null;
  let e: EntityRow;
  try {
    e = svc.store.follow(svc.store.entity(uid));
  } catch {
    return null;
  }
  if (e.deleted) return null;
  const own = e.type_key === MAP_TYPE ? [] : mapsDepicting(svc, wikiId, e.id);
  return {
    uid: e.uid,
    name: e.display_name,
    href: readerHref(e.slug),
    type: e.type_key,
    ...(own.length
      ? {
          map: {
            uid: svc.store.entity(own[0]!.entity_id).uid,
            name: svc.store.entity(own[0]!.entity_id).display_name,
          },
        }
      : {}),
  };
}

/** A map's pins and labels linked to an entity, at their points (a pin's or label's row holds its point as its bounds). */
export interface PinIndex {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly entity: Int32Array;
}

export function pinIndex(rows: readonly FeatureRow[]): PinIndex {
  const pins = rows.filter(
    (r) => !r.deleted && r.entity_id !== null && (r.type === 'pin' || r.type === 'label'),
  );
  return {
    x: Float64Array.from(pins, (r) => r.min_x),
    y: Float64Array.from(pins, (r) => r.min_y),
    entity: Int32Array.from(pins, (r) => r.entity_id!),
  };
}

/** The places pinned (a pin or label linked to an entity) inside a region, on the same map. */
export function placesInside(rows: readonly FeatureRow[] | PinIndex, region: FeatureState): number[] {
  if (!('polygons' in region.geometry)) return [];
  const pins = Array.isArray(rows) ? pinIndex(rows as readonly FeatureRow[]) : (rows as PinIndex);
  const polys = region.geometry.polygons;
  const b = boundsOf(region.geometry);
  const out: number[] = [];
  for (let i = 0; i < pins.x.length; i++) {
    const x = pins.x[i]!;
    const y = pins.y[i]!;
    if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue;
    if (insidePolygons([x, y], polys)) out.push(pins.entity[i]!);
  }
  return out;
}

/** A map as of a date: see the module comment. */
export function mapView(
  svc: WikiService,
  slug: string,
  ref: string,
  date: ReaderDate,
  /** W5c.2 (ADR 0143): the editor's view sends hidden features too, marked (they are still counted). */
  o: { hidden?: boolean } = {},
): MapView {
  const w = svc.wiki(slug);
  const e = mapEntity(svc, slug, ref);
  const row = mapRow(svc.store, e.id)!;
  const st = mapStateOf(row);
  const q = svc.asOfRange(slug, date.spec);
  const judge = new MapJudge(svc.store, w.id, q);
  const say = describer(svc.store, w.id);
  const image = imageView(svc, st.image);
  const rows = svc.db
    .prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE map_id = ? AND deleted = 0 ORDER BY id')
    .all(e.id);
  const ticks = new Map<number, { text: string; lo: number; hi: number }>();
  const tick = (d: DateSpec | null) => {
    if (!d) return;
    const r = judge.range(d);
    if (!r || r.lo === POS_MIN || r.hi === POS_MAX) return;
    if (!ticks.has(r.lo)) ticks.set(r.lo, { text: say.date(d), lo: r.lo, hi: r.hi });
  };
  const refs = new Map<string, MapEntityRef | null>();
  const refOf = (uid: string | null) => {
    if (!uid) return null;
    if (!refs.has(uid)) refs.set(uid, entityRef(svc, w.id, uid));
    return refs.get(uid)!;
  };
  const places = st.places.map(refOf).filter((p) => p !== null);
  const words = new Map<string, string>();
  const dateText = (d: DateSpec) => {
    const k = JSON.stringify(d);
    let t = words.get(k);
    if (t === undefined) words.set(k, (t = say.date(d)));
    return t;
  };
  let pins: PinIndex | null = null;
  const features: MapFeatureView[] = [];
  let hidden = 0;
  for (const r of rows) {
    const s = featureStateOf(r);
    if (s.certainty === 'at_start') tick(s.start);
    if (s.hidden) {
      hidden++;
      if (!o.hidden) continue;
    }
    const j = judge.feature(s, () => placesInside((pins ??= pinIndex(rows)), s));
    features.push({
      uid: r.uid,
      version: r.version,
      type: s.type,
      name: s.name,
      geometry: s.geometry,
      style: s.style,
      group: s.group,
      entity: refOf(s.entity),
      meaning: s.meaning,
      period: {
        start: s.start ? dateText(s.start) : null,
        end: s.end ? dateText(s.end) : null,
        certainty: s.certainty,
      },
      spans: spansOf(judge, s.start, s.end, s.certainty),
      truth: j.truth,
      ...(j.reason ? { reason: j.reason } : {}),
      ...(j.byFacts ? { byFacts: true as const } : {}),
      bounds: [r.min_x, r.min_y, r.max_x, r.max_y],
      ...(s.hidden ? { hidden: true as const } : {}),
    });
  }
  const painted = st.painted.map((p) => {
    tick(p.start);
    return {
      ...imageView(svc, p.image),
      title: p.name,
      start: p.start ? say.date(p.start) : null,
      end: p.end ? say.date(p.end) : null,
      certainty: p.certainty,
      spans: spansOf(judge, p.start, p.end, p.certainty),
      judged: judge.period(p.start, p.end, p.certainty),
      lo: p.start ? (judge.range(p.start)?.lo ?? POS_MIN) : POS_MIN,
    };
  });
  // The painted image whose period holds with the latest start; else the base image.
  let shownIndex: number | null = null;
  painted.forEach((p, i) => {
    if (p.judged.truth === 'false') return;
    if (shownIndex === null || p.lo > painted[shownIndex]!.lo) shownIndex = i;
  });
  const chosen = shownIndex === null ? null : painted[shownIndex]!;
  const sorted = [...ticks.values()].sort((a, b) => a.lo - b.lo);
  const present = svc.present(slug);
  const presentRange = present ? judge.range(present.date) : null;
  const ends = [
    ...sorted.flatMap((t) => [t.lo, t.hi]),
    ...(presentRange ? [presentRange.hi] : []),
    ...(q.lo !== POS_MIN ? [q.lo] : []),
    ...(q.hi !== POS_MAX ? [q.hi] : []),
  ];
  const lo = ends.length ? Math.min(...ends) : q.lo;
  const hi = ends.length ? Math.max(...ends) : q.hi;
  const pad = Math.max(Math.round((hi - lo) * 0.05), judge.cal.perDay * 360);
  // The slider stays within the calendar's own first and last minute (a calendar may end not far past the present).
  const engine = judge.cal.calendar.engine;
  const first = Math.max(POS_MIN + 1, judge.cal.fromEngine(engine.minMinute));
  const last = Math.min(
    POS_MAX - 1,
    engine.maxMinute >= Number.MAX_SAFE_INTEGER / judge.cal.perMinute
      ? POS_MAX - 1
      : judge.cal.fromEngine(engine.maxMinute + 1) - 1,
  );
  return {
    uid: e.uid,
    version: row.version,
    name: e.display_name,
    href: `/ui/w/map/${e.uid}`,
    date,
    places,
    place: places[0] ?? null,
    image,
    shown: chosen
      ? {
          painted: shownIndex,
          image: {
            uid: chosen.uid,
            name: chosen.name,
            sha: chosen.sha,
            width: chosen.width,
            height: chosen.height,
            tiles: chosen.tiles,
          },
          truth: chosen.judged.truth,
          ...(chosen.judged.reason ? { reason: chosen.judged.reason } : {}),
        }
      : { painted: null, image, truth: 'true' },
    painted: painted.map(({ judged: _j, lo: _lo, ...p }) => p),
    scale: st.scale,
    speeds: st.speeds,
    hoursPerDay: judge.cal.definition.hoursInDay,
    ticks: sorted,
    range: { lo: Math.max(first, lo - pad), hi: Math.min(last, hi + pad) },
    at: q,
    sliderDetail:
      hi - lo + 2 * pad > judge.cal.perDay * 360 * 20
        ? 1
        : hi - lo + 2 * pad > judge.cal.perDay * 360
          ? 2
          : 3,
    features,
    counts: {
      features: rows.length,
      hidden,
      shown: features.filter((f) => f.truth !== 'false' && !f.hidden).length,
    },
    parent: parentMap(svc, w.id, places[0]?.uid ?? null, q, e.id),
  };
}

/** What a place lies within as of the date, nearest first (its `contained_in` facts that are not false). */
function containers(svc: WikiService, wikiId: number, placeId: number, q: Range): number[] {
  const say = describer(svc.store, wikiId);
  const ctx = svc.undatedContext(wikiId);
  const stmt = svc.db.prepare<[number], { id: number }>(
    "SELECT id FROM facts WHERE subject_id = ? AND property = 'contained_in' AND deleted = 0 AND value_entity IS NOT NULL ORDER BY id",
  );
  const out: number[] = [];
  const seen = new Set([placeId]);
  let cur: number | null = placeId;
  for (let depth = 0; cur !== null && depth < 16; depth++) {
    let next: number | null = null;
    for (const { id } of stmt.all(cur)) {
      const f = svc.store.fact(id);
      if (svc.asOfFact(f, q, say, ctx).truth === 'false') continue;
      const p = svc.store.follow(svc.store.entity(f.value_entity!)).id;
      if (seen.has(p)) continue;
      next = p;
      break;
    }
    if (next !== null) {
      seen.add(next);
      out.push(next);
    }
    cur = next;
  }
  return out;
}

function parentMap(
  svc: WikiService,
  wikiId: number,
  place: string | null,
  q: Range,
  self: number,
): { uid: string; name: string } | null {
  if (!place) return null;
  let pid: number;
  try {
    pid = svc.store.follow(svc.store.entity(place)).id;
  } catch {
    return null;
  }
  for (const c of containers(svc, wikiId, pid, q)) {
    const m = mapsDepicting(svc, wikiId, c).find((r) => r.entity_id !== self);
    if (m)
      return { uid: svc.store.entity(m.entity_id).uid, name: svc.store.entity(m.entity_id).display_name };
  }
  return null;
}

export interface MapListItem {
  readonly uid: string;
  readonly name: string;
  readonly href: string;
  readonly places: Pick<MapEntityRef, 'uid' | 'name' | 'href'>[];
  readonly place: MapListItem['places'][number] | null;
  readonly features: number;
  readonly maps: MapListItem[];
}

/** Every map, nested by the places they depict (see the module comment). */
export function mapsList(
  svc: WikiService,
  slug: string,
  date: ReaderDate,
): { date: ReaderDate; maps: MapListItem[]; total: number } {
  const w = svc.wiki(slug);
  const q = svc.asOfRange(slug, date.spec);
  const rows = svc.db
    .prepare<[number], MapRow & { name: string; slug: string; uid: string; n: number }>(
      `SELECT m.*, e.display_name AS name, e.slug, e.uid,
              (SELECT COUNT(*) FROM map_features f WHERE f.map_id = m.entity_id AND f.deleted = 0) AS n
         FROM maps m JOIN entities e ON e.id = m.entity_id
        WHERE m.wiki_id = ? AND m.deleted = 0 AND e.deleted = 0 ORDER BY e.display_name COLLATE NOCASE`,
    )
    .all(w.id);
  const items = new Map<number, MapListItem>();
  const byPlace = new Map<number, number[]>();
  for (const r of rows) {
    const places: MapListItem['places'] = [];
    for (const uid of mapStateOf(r).places) {
      const p = svc.store.follow(svc.store.entity(uid));
      if (!p.deleted) {
        places.push({ uid: p.uid, name: p.display_name, href: readerHref(p.slug) });
        const maps = byPlace.get(p.id) ?? [];
        maps.push(r.entity_id);
        byPlace.set(p.id, maps);
      }
    }
    items.set(r.entity_id, {
      uid: r.uid,
      name: r.name,
      href: `/ui/w/map/${r.uid}`,
      places,
      place: places[0] ?? null,
      features: r.n,
      maps: [],
    });
  }
  // Two maps can each depict a container of the other's main place.
  // Never attach a map beneath one of its own descendants.
  const parents = new Map<number, number>();
  const wouldCycle = (child: number, parent: number) => {
    for (let id: number | undefined = parent; id !== undefined; id = parents.get(id))
      if (id === child) return true;
    return false;
  };
  const roots: MapListItem[] = [];
  for (const r of rows) {
    const item = items.get(r.entity_id)!;
    let parent: MapListItem | null = null;
    if (item.places[0]) {
      const pid = svc.store.entity(item.places[0].uid).id;
      for (const c of containers(svc, w.id, pid, q)) {
        const m = byPlace.get(c)?.find((id) => !wouldCycle(r.entity_id, id));
        if (m !== undefined) {
          parents.set(r.entity_id, m);
          parent = items.get(m)!;
          break;
        }
      }
    }
    (parent ? parent.maps : roots).push(item);
  }
  return { date, maps: roots, total: rows.length };
}

/** The maps that show an entity: those depicting it, and those with a feature linked to it (with its features). */
export function mapsOf(svc: WikiService, slug: string, ref: string, date: ReaderDate) {
  const w = svc.wiki(slug);
  const e = svc.store.follow(svc.store.entity(resolve(svc, slug, ref).uid));
  const q = svc.asOfRange(slug, date.spec);
  const judge = new MapJudge(svc.store, w.id, q);
  const own = mapsDepicting(svc, w.id, e.id).map((m) => {
    const me = svc.store.entity(m.entity_id);
    return { uid: me.uid, name: me.display_name, href: `/ui/w/map/${me.uid}` };
  });
  const rows = svc.db
    .prepare<[number], FeatureRow>(
      `SELECT f.* FROM map_features f JOIN maps m ON m.entity_id = f.map_id
        WHERE f.entity_id = ? AND f.deleted = 0 AND m.deleted = 0 ORDER BY f.map_id, f.id`,
    )
    .all(e.id);
  const byMap = new Map<
    number,
    {
      uid: string;
      name: string;
      href: string;
      features: {
        uid: string;
        name: string;
        type: string;
        meaning: Meaning | null;
        truth: MapTruth;
        hidden: boolean;
      }[];
    }
  >();
  const mapRows = new Map<number, FeatureRow[]>();
  for (const r of rows) {
    const s = featureStateOf(r);
    let m = byMap.get(r.map_id);
    if (!m) {
      const me = svc.store.entity(r.map_id);
      m = { uid: me.uid, name: me.display_name, href: `/ui/w/map/${me.uid}`, features: [] };
      byMap.set(r.map_id, m);
    }
    const siblings = () => {
      if (!mapRows.has(r.map_id))
        mapRows.set(
          r.map_id,
          svc.db
            .prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE map_id = ? AND deleted = 0')
            .all(r.map_id),
        );
      return placesInside(mapRows.get(r.map_id)!, s);
    };
    m.features.push({
      uid: r.uid,
      name: s.name,
      type: s.type,
      meaning: s.meaning,
      truth: judge.feature(s, siblings).truth,
      hidden: s.hidden,
    });
  }
  return { date, entity: { uid: e.uid, name: e.display_name }, own, shownOn: [...byMap.values()] };
}
