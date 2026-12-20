/**
 * W5c.2 (ADR 0143): what `wiki_map` reads for agents. Every answer is as of a date (the reader's by default), every date
 * in it comes from the calendar engine, and none carries geometry: agents read maps, link, date and rename their
 * features, and never draw (the owner's decision 2).
 *
 * - `mapRead`: a map's summary and its features, a page at a time (by type or group).
 * - `mapAt`: what lies at a point (or at an entity's pin): the regions containing it and the nearest pins.
 * - `mapHeld`: a polity's regions as of the date (control, sovereignty, claim), with the places pinned inside each.
 * - `mapDistance`: between two points or pins (straight), or along a path, in the map's unit, with travel times at the
 *   owner's named speeds in the world's days and hours (Arkona's day has 30).
 */
import type { ReaderDate } from '../reader.js';
import type { WikiService } from '../service.js';
import { WikiError } from '../store.js';
import { featureStateOf, type FeatureRow, type Pixel } from './model.js';
import { anchorOf, insidePolygons } from './period.js';
import { mapEntity, mapView, pinIndex, placesInside, type MapFeatureView, type MapView } from './read.js';

const PAGE = 100;

/** A feature as agents see it: no geometry. */
function brief(f: MapFeatureView) {
  return {
    uid: f.uid,
    version: f.version,
    type: f.type,
    name: f.name,
    ...(f.group ? { group: f.group } : {}),
    ...(f.entity ? { entity: { uid: f.entity.uid, name: f.entity.name } } : {}),
    ...(f.meaning ? { meaning: f.meaning } : {}),
    ...(f.period.start || f.period.end
      ? { period: { start: f.period.start, end: f.period.end, certainty: f.period.certainty } }
      : {}),
    truth: f.truth,
    ...(f.reason ? { reason: f.reason } : {}),
  };
}

const ORDER: Record<MapFeatureView['type'], number> = { pin: 0, label: 1, path: 2, region: 3 };

function mapBrief(v: MapView) {
  return { uid: v.uid, name: v.name, places: v.places.map(({ uid, name }) => ({ uid, name })) };
}

/** A map's summary and a page of its features. */
export function mapRead(
  svc: WikiService,
  slug: string,
  ref: string,
  date: ReaderDate,
  o: { type?: MapFeatureView['type']; group?: string; offset?: number } = {},
) {
  const v = mapView(svc, slug, ref, date);
  const all = v.features
    .filter((f) => (!o.type || f.type === o.type) && (o.group === undefined || f.group === o.group))
    .sort((a, b) => ORDER[a.type] - ORDER[b.type] || a.name.localeCompare(b.name));
  const summary = mapBrief(v);
  const offset = o.offset ?? 0;
  const groups = new Map<string, number>();
  for (const f of v.features) if (f.group) groups.set(f.group, (groups.get(f.group) ?? 0) + 1);
  return {
    ...summary,
    version: v.version,
    date: v.date.text,
    ...(summary.places[0] ? { place: summary.places[0] } : {}),
    ...(v.parent ? { within: v.parent } : {}),
    size: { width: v.image.width, height: v.image.height },
    scale: v.scale ? { perPixel: v.scale.perPixel, unit: v.scale.unit } : null,
    speeds: v.speeds,
    shown:
      v.shown.painted === null
        ? 'the base image'
        : `the painted image “${v.painted[v.shown.painted]!.title}”`,
    painted: v.painted.map((p) => ({ title: p.title, start: p.start, end: p.end, certainty: p.certainty })),
    moments: v.ticks.map((t) => t.text),
    groups: Object.fromEntries(groups),
    counts: v.counts,
    features: all.slice(offset, offset + PAGE).map(brief),
    total: all.length,
    ...(offset + PAGE < all.length ? { next: offset + PAGE } : {}),
    href: v.href,
  };
}

/** A point given as [x, y] in pixels of the base image, or an entity (its pin or label on this map). */
function pointOf(svc: WikiService, slug: string, v: MapView, at: string | readonly [number, number]): Pixel {
  if (typeof at !== 'string') {
    const [x, y] = at;
    if (x < 0 || y < 0 || x > v.image.width || y > v.image.height)
      throw new WikiError(
        'INVALID',
        `(${x}, ${y}) is off the map (${v.image.width} × ${v.image.height} pixels).`,
      );
    return [x, y];
  }
  const e = svc.store.follow(svc.store.entity(svc.resolveMention(slug, at)));
  const mine = v.features.filter((f) => f.entity?.uid === e.uid);
  const pin =
    mine.find((f) => f.type === 'pin' || f.type === 'label') ?? mine.find((f) => f.type === 'region');
  if (!pin)
    throw new WikiError('NOT_FOUND', `${e.display_name} has no pin, label or region on the map “${v.name}”.`);
  return anchorOf(pin.geometry);
}

/** What lies at a point as of the date: the regions containing it, and the nearest pins. */
export function mapAt(
  svc: WikiService,
  slug: string,
  ref: string,
  date: ReaderDate,
  at: string | readonly [number, number],
) {
  const v = mapView(svc, slug, ref, date);
  const p = pointOf(svc, slug, v, at);
  const regions = v.features.filter(
    (f) =>
      f.type === 'region' &&
      f.truth !== 'false' &&
      'polygons' in f.geometry &&
      p[0] >= f.bounds[0] &&
      p[0] <= f.bounds[2] &&
      p[1] >= f.bounds[1] &&
      p[1] <= f.bounds[3] &&
      insidePolygons(p, f.geometry.polygons),
  );
  const near = v.features
    .filter((f) => (f.type === 'pin' || f.type === 'label') && f.truth !== 'false')
    .map((f) => {
      const [x, y] = anchorOf(f.geometry);
      return { f, d: Math.hypot(x - p[0], y - p[1]) };
    })
    .sort((a, b) => a.d - b.d)
    .slice(0, 5);
  const per = v.scale;
  return {
    map: mapBrief(v),
    date: v.date.text,
    point: p,
    regions: regions.map(brief),
    nearest: near.map(({ f, d }) => ({
      ...brief(f),
      away: per ? `${round(d * per.perPixel)} ${per.unit}` : `${Math.round(d)} pixels`,
    })),
  };
}

/** A polity's regions on a map as of the date, with the places pinned inside each. */
export function mapHeld(svc: WikiService, slug: string, ref: string, date: ReaderDate, polity: string) {
  const v = mapView(svc, slug, ref, date);
  const e = svc.store.follow(svc.store.entity(svc.resolveMention(slug, polity)));
  const m = mapEntity(svc, slug, ref);
  const rows = svc.db
    .prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE map_id = ? AND deleted = 0')
    .all(m.id)
    .filter((r) => !featureStateOf(r).hidden);
  const pins = pinIndex(rows);
  const byUid = new Map(rows.map((r) => [r.uid, r]));
  const regions = v.features.filter(
    (f) => f.type === 'region' && f.entity?.uid === e.uid && f.meaning && f.truth !== 'false',
  );
  return {
    map: mapBrief(v),
    date: v.date.text,
    polity: { uid: e.uid, name: e.display_name },
    regions: regions.map((f) => {
      const places = [...new Set(placesInside(pins, featureStateOf(byUid.get(f.uid)!)))]
        .map((id) => svc.store.entity(id))
        .filter((x) => x.id !== e.id)
        .map((x) => ({ uid: x.uid, name: x.display_name }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { ...brief(f), places };
    }),
  };
}

const round = (n: number) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);

/** Days and hours in the world's day (“3 days and 12 hours”). */
export function travelText(days: number, hoursPerDay: number): string {
  let d = Math.floor(days);
  let h = Math.round((days - d) * hoursPerDay);
  if (h === hoursPerDay) {
    d++;
    h = 0;
  }
  const dt = d ? `${d} day${d === 1 ? '' : 's'}` : '';
  const ht = h ? `${h} hour${h === 1 ? '' : 's'}` : '';
  return dt && ht ? `${dt} and ${ht}` : dt || ht || 'under an hour';
}

/** The distance between two points or pins (straight), or along a path; with travel times at the owner's speeds. */
export function mapDistance(
  svc: WikiService,
  slug: string,
  ref: string,
  date: ReaderDate,
  o: { from?: string | readonly [number, number]; to?: string | readonly [number, number]; path?: string },
) {
  const v = mapView(svc, slug, ref, date);
  let pixels: number;
  let how: string;
  if (o.path) {
    const want = o.path.trim();
    const f = v.features.find((x) => x.type === 'path' && (x.uid === want || x.name === want));
    if (!f || !('line' in f.geometry))
      throw new WikiError(
        'NOT_FOUND',
        `No path “${want}” on the map “${v.name}” (give its uid or exact name).`,
      );
    const line = f.geometry.line;
    pixels = 0;
    for (let i = 1; i < line.length; i++)
      pixels += Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]);
    how = `along the path “${f.name}”`;
  } else {
    if (o.from === undefined || o.to === undefined)
      throw new WikiError('INVALID', 'distance needs from and to (entities or [x, y]), or a path.');
    const a = pointOf(svc, slug, v, o.from);
    const b = pointOf(svc, slug, v, o.to);
    pixels = Math.hypot(b[0] - a[0], b[1] - a[1]);
    how = 'in a straight line';
  }
  if (!v.scale)
    return {
      map: mapBrief(v),
      pixels: Math.round(pixels),
      how,
      note: 'The map has no scale yet: the owner sets one on the map page.',
    };
  const distance = pixels * v.scale.perPixel;
  return {
    map: mapBrief(v),
    distance: `${round(distance)} ${v.scale.unit}`,
    how,
    travel: v.speeds.map((s) => ({
      speed: s.name,
      time: travelText(distance / s.perDay, v.hoursPerDay),
    })),
    ...(v.speeds.length ? {} : { note: 'The owner has named no speeds on this map.' }),
  };
}
