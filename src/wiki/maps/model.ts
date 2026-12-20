/**
 * W5c.1 (ADR 0142): maps as wiki data (design topic 7), at the store's level: the shapes of a map's record and of a
 * feature, each one's whole state, and writing it as a revision's change (`map_changes`), so a revert puts back exactly
 * what was there and refuses, naming the later revision, when it changed again since (as collections do, ADR 0124).
 *
 * - A map is an entity of type `map` (its name a fact, searched like any other). Its record holds its base image (an
 *   image entity), the places it depicts, its scale and named speeds, and its painted political images (each an image
 *   with a validity period, chosen by the date: the design record's "painted political images are also supported").
 * - A feature is a pin, label, region or path, its geometry in the base image's pixel frame (x right, y down, from the
 *   top-left corner), with its style, group, the entity it shows, what a region means, its period and a hidden flag.
 *
 * Nothing here judges truth or reads dates: see `period.ts`.
 */
import * as z from 'zod';
import { dateSpecSchema, type DateSpec } from '../dates.js';
import { canonical, WikiError, type WikiStore } from '../store.js';

export const MAP_TYPE = 'map';
export const FEATURE_TYPES = ['pin', 'label', 'region', 'path'] as const;
export type FeatureType = (typeof FEATURE_TYPES)[number];
/** What a region means (design topic 4 A): physical containment, effective control, legal sovereignty, a claim. */
export const MEANINGS = ['geography', 'control', 'sovereignty', 'claim'] as const;
export type Meaning = (typeof MEANINGS)[number];
/**
 * How a period holds: `throughout` (true from its start to its end, as a fact is), or `at_start` (the owner's decision 1
 * of 17 December 2026: certain at its start, "possibly" from then until its end; with no end, until the present).
 */
export const CERTAINTIES = ['throughout', 'at_start'] as const;
export type Certainty = (typeof CERTAINTIES)[number];

/** The most points a feature's geometry holds, and the most polygons a region has. */
export const MAX_POINTS = 20_000;
export const MAX_POLYGONS = 500;

const coord = z.number().finite().min(-1e7).max(1e7);
export const pixelSchema = z.tuple([coord, coord]);
export type Pixel = readonly [number, number];

export const geometrySchema = z.union([
  z.object({ point: pixelSchema }).strict(),
  z
    .object({
      polygons: z.array(z.array(pixelSchema).min(3).max(MAX_POINTS)).min(1).max(MAX_POLYGONS),
    })
    .strict(),
  z.object({ line: z.array(pixelSchema).min(2).max(MAX_POINTS) }).strict(),
]);
export type Geometry =
  | { readonly point: Pixel }
  | { readonly polygons: readonly (readonly Pixel[])[] }
  | { readonly line: readonly Pixel[] };

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'a colour as #RRGGBB');
const lineStyle = z.enum(['solid', 'dashed', 'dotted', 'none']);
/** A feature's style: LegendKeeper's names, so an imported map looks as it did. */
export const styleSchema = z
  .object({
    color: hex.optional(),
    iconColor: hex.optional(),
    iconShape: z
      .enum(['pin', 'diamond', 'flag', 'marker', 'shield', 'circle', 'banner', 'arch', 'none'])
      .optional(),
    iconGlyph: z.string().min(1).max(128).optional(),
    iconSize: z.enum(['medium', 'small']).optional(),
    fillOpacity: z.number().min(0).max(1).optional(),
    fillStyle: z.enum(['solid', 'striped', 'dotted', 'none']).optional(),
    borderStyle: lineStyle.optional(),
    strokeWidth: z.number().min(0).max(100).optional(),
    strokeStyle: lineStyle.optional(),
    strokeOpacity: z.number().min(0).max(1).optional(),
    textColor: hex.optional(),
    textEffect: z.enum(['outline', 'background']).optional(),
    textEffectColor: hex.optional(),
    labelSize: z.enum(['small', 'medium', 'large']).optional(),
    labelVisibility: z.enum(['always', 'hover', 'never']).optional(),
  })
  .strict();
export type Style = z.infer<typeof styleSchema>;

/** A map's scale: map units per pixel of the base image, the unit (kilometres by default), and how it was set. */
export const scaleSchema = z
  .object({
    perPixel: z.number().finite().positive(),
    unit: z.string().trim().min(1).max(30),
    /** Set from two points and the known distance between them (kept, so the owner sees how). */
    from: z
      .object({ a: pixelSchema, b: pixelSchema, distance: z.number().finite().positive() })
      .strict()
      .optional(),
  })
  .strict();
export type Scale = z.infer<typeof scaleSchema>;
export const DEFAULT_UNIT = 'kilometres';

/** A named speed of the owner's (a day's march, a ship's sailing): map units in one of the world's days. */
export const speedSchema = z
  .object({ name: z.string().trim().min(1).max(80), perDay: z.number().finite().positive() })
  .strict();
export type Speed = z.infer<typeof speedSchema>;

/** A painted political image: another image of the same area, shown instead of the base image during its period. */
export const paintedSchema = z
  .object({
    image: z.string().min(1),
    name: z.string().trim().max(200),
    start: dateSpecSchema.nullable(),
    end: dateSpecSchema.nullable(),
    certainty: z.enum(CERTAINTIES),
  })
  .strict();
export type Painted = z.infer<typeof paintedSchema>;

/** A map's whole record, as each change keeps it (entities by uid). */
export interface MapState {
  readonly image: string;
  readonly places: readonly string[];
  readonly scale: Scale | null;
  readonly speeds: readonly Speed[];
  readonly painted: readonly Painted[];
  readonly deleted: boolean;
}

/** A feature's whole state, as each change keeps it (entities by uid). */
export interface FeatureState {
  readonly map: string;
  readonly type: FeatureType;
  readonly name: string;
  readonly geometry: Geometry;
  readonly style: Style;
  /** Its group (a LegendKeeper folder's path, "Cities / Ports"), or ''. */
  readonly group: string;
  readonly entity: string | null;
  readonly meaning: Meaning | null;
  readonly start: DateSpec | null;
  readonly end: DateSpec | null;
  readonly certainty: Certainty;
  readonly hidden: boolean;
  readonly deleted: boolean;
}

export interface MapRow {
  entity_id: number;
  wiki_id: number;
  image_id: number;
  state: string;
  version: number;
  deleted: number;
  created_rev: number | null;
  updated_rev: number | null;
  updated_at: number;
}

export interface FeatureRow {
  id: number;
  uid: string;
  wiki_id: number;
  map_id: number;
  type: FeatureType;
  name: string;
  entity_id: number | null;
  meaning: Meaning | null;
  hidden: number;
  state: string;
  min_x: number;
  min_y: number;
  max_x: number;
  max_y: number;
  version: number;
  deleted: number;
  created_rev: number | null;
  updated_rev: number | null;
  updated_at: number;
}

export const mapStateOf = (r: MapRow): MapState => JSON.parse(r.state) as MapState;
export const featureStateOf = (r: FeatureRow): FeatureState => JSON.parse(r.state) as FeatureState;

export function mapRow(store: WikiStore, entityId: number): MapRow | null {
  return store.db.prepare<[number], MapRow>('SELECT * FROM maps WHERE entity_id = ?').get(entityId) ?? null;
}

export function featureRow(store: WikiStore, uid: string): FeatureRow {
  const r = store.db.prepare<[string], FeatureRow>('SELECT * FROM map_features WHERE uid = ?').get(uid);
  if (!r) throw new WikiError('NOT_FOUND', `No map feature ${uid}.`);
  return r;
}

// ------------------------------------------------------------------------------------------------ geometry

/** Every point of a geometry. */
export function pointsOf(g: Geometry): Pixel[] {
  if ('point' in g) return [g.point];
  if ('line' in g) return [...g.line];
  return g.polygons.flat();
}

export function boundsOf(g: Geometry): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pointsOf(g)) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** The geometry each type takes: a pin or label a point, a region polygons, a path a line. */
export function shapeFits(type: FeatureType, g: Geometry): boolean {
  if (type === 'pin' || type === 'label') return 'point' in g;
  if (type === 'region') return 'polygons' in g;
  return 'line' in g;
}

/** Coordinates to a thousandth of a pixel: far finer than anything drawn, and free of floating-point tails. */
export const roundPixel = (v: number): number => Math.round(v * 1000) / 1000;
export function roundGeometry(g: Geometry): Geometry {
  const p = (q: Pixel): [number, number] => [roundPixel(q[0]), roundPixel(q[1])];
  if ('point' in g) return { point: p(g.point) };
  if ('line' in g) return { line: g.line.map(p) };
  return { polygons: g.polygons.map((poly) => poly.map(p)) };
}

// ------------------------------------------------------------------------------------------------ writing

function seqOf(store: WikiStore, rev: number): number {
  return (
    (store.db
      .prepare<[number], { n: number | null }>('SELECT MAX(seq) AS n FROM map_changes WHERE revision_id = ?')
      .get(rev)?.n ?? 0) + 1
  );
}

function recordChange(
  store: WikiStore,
  rev: number,
  kind: 'map' | 'feature',
  id: number,
  before: unknown,
  after: unknown,
): void {
  store.db
    .prepare(
      'INSERT INTO map_changes (revision_id, seq, kind, item_id, before, after) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      rev,
      seqOf(store, rev),
      kind,
      id,
      before === null ? null : JSON.stringify(before),
      JSON.stringify(after),
    );
}

/** Writes a map's record as a change of revision `rev` (made when it has none), keeping its state before and after. */
export function writeMap(store: WikiStore, wikiId: number, rev: number, entityId: number, s: MapState): void {
  const db = store.db;
  const now = store.now();
  const image = store.entity(s.image).id;
  const row = mapRow(store, entityId);
  if (!row)
    db.prepare(
      `INSERT INTO maps (entity_id, wiki_id, image_id, state, version, deleted, created_rev, updated_rev,
         updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    ).run(entityId, wikiId, image, JSON.stringify(s), s.deleted ? 1 : 0, rev, rev, now);
  else
    db.prepare(
      `UPDATE maps SET image_id = ?, state = ?, deleted = ?, version = version + 1, updated_rev = ?,
         updated_at = ? WHERE entity_id = ?`,
    ).run(image, JSON.stringify(s), s.deleted ? 1 : 0, rev, now, entityId);
  store.scope?.tryRead(() => store.scope?.add('maps', store.uidOf('entity', entityId)));
  const before = row ? mapStateOf(row) : null;
  if (!before || before.deleted !== s.deleted) store.scope?.page(store.uidOf('entity', entityId));
  db.prepare('DELETE FROM map_places WHERE map_id = ?').run(entityId);
  const add = db.prepare('INSERT INTO map_places (map_id, place_id) VALUES (?, ?)');
  for (const uid of s.places) add.run(entityId, store.entity(uid).id);
  for (const uid of new Set([...(before?.places ?? []), ...s.places])) store.scope?.page(uid);
  recordChange(store, rev, 'map', entityId, before, s);
}

/**
 * Writes a feature's state as a change of revision `rev` (a new feature when `id` is null, with `uid`), keeping its
 * state before and after, and its name in the search index. Returns its id.
 */
export function writeFeature(
  store: WikiStore,
  wikiId: number,
  rev: number,
  id: number | null,
  s: FeatureState,
  uid?: string,
): number {
  const db = store.db;
  const now = store.now();
  const map = store.entity(s.map).id;
  const entity = s.entity === null ? null : store.entity(s.entity).id;
  const b = boundsOf(s.geometry);
  let before: FeatureState | null = null;
  if (id === null) {
    uid ??= store.uid('mf');
    id = Number(
      db
        .prepare(
          `INSERT INTO map_features (uid, wiki_id, map_id, type, name, entity_id, meaning, hidden, state, min_x, min_y,
             max_x, max_y, version, deleted, created_rev, updated_rev, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(
          uid,
          wikiId,
          map,
          s.type,
          s.name,
          entity,
          s.meaning,
          s.hidden ? 1 : 0,
          JSON.stringify(s),
          b.minX,
          b.minY,
          b.maxX,
          b.maxY,
          s.deleted ? 1 : 0,
          rev,
          rev,
          now,
        ).lastInsertRowid,
    );
  } else {
    const row = db.prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE id = ?').get(id)!;
    uid = row.uid;
    before = featureStateOf(row);
    db.prepare(
      `UPDATE map_features SET map_id = ?, type = ?, name = ?, entity_id = ?, meaning = ?, hidden = ?, state = ?,
         min_x = ?, min_y = ?, max_x = ?, max_y = ?, deleted = ?, version = version + 1, updated_rev = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      map,
      s.type,
      s.name,
      entity,
      s.meaning,
      s.hidden ? 1 : 0,
      JSON.stringify(s),
      b.minX,
      b.minY,
      b.maxX,
      b.maxY,
      s.deleted ? 1 : 0,
      rev,
      now,
      id,
    );
  }
  db.prepare('DELETE FROM map_features_fts WHERE rowid = ?').run(id);
  if (!s.deleted && s.name.trim())
    db.prepare('INSERT INTO map_features_fts (rowid, name) VALUES (?, ?)').run(id, s.name);
  for (const f of [before, s])
    if (f) {
      store.scope?.add('maps', f.map);
      store.scope?.pair('features', f.map, uid);
      store.scope?.page(f.entity);
    }
  recordChange(store, rev, 'feature', id, before, s);
  return id;
}

/**
 * Undoes what revision `target` did to maps and features, as changes of revision `rev` (so a revert of the revert does
 * it again): each goes back to its state before, last change first. One changed again since is never overwritten: the
 * revert is refused, naming the later revision. Returns the uids put back (a map's entity uid, a feature's uid).
 */
export function revertMaps(store: WikiStore, rev: number, target: number): string[] {
  const db = store.db;
  const rows = db
    .prepare<[number], { kind: 'map' | 'feature'; item_id: number; before: string | null; after: string }>(
      'SELECT kind, item_id, before, after FROM map_changes WHERE revision_id = ? ORDER BY seq',
    )
    .all(target);
  const per = new Map<
    string,
    { kind: 'map' | 'feature'; id: number; before: string | null; after: string }
  >();
  for (const r of rows) {
    const k = `${r.kind}:${r.item_id}`;
    const cur = per.get(k);
    if (cur) cur.after = r.after;
    else per.set(k, { kind: r.kind, id: r.item_id, before: r.before, after: r.after });
  }
  const restored: string[] = [];
  // Features first when undoing (a map made by the revision goes after the features on it), maps first otherwise.
  const list = [...per.values()].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'feature' ? -1 : 1));
  for (const it of list) {
    const now =
      it.kind === 'map'
        ? (() => {
            const r = mapRow(store, it.id)!;
            return {
              state: canonical(mapStateOf(r)),
              name: store.entity(it.id).display_name,
              uid: store.entity(it.id).uid,
            };
          })()
        : (() => {
            const r = db.prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE id = ?').get(it.id)!;
            return { state: canonical(featureStateOf(r)), name: r.name || r.uid, uid: r.uid };
          })();
    if (now.state !== canonical(JSON.parse(it.after))) {
      const later = db
        .prepare<[string, number, number], { uid: string }>(
          `SELECT DISTINCT r.uid FROM map_changes c JOIN revisions r ON r.id = c.revision_id
            WHERE c.kind = ? AND c.item_id = ? AND r.application_seq > (SELECT application_seq FROM revisions WHERE id=?) AND r.state IN ('applied', 'verified')
            ORDER BY r.application_seq DESC LIMIT 5`,
        )
        .all(it.kind, it.id, target)
        .map((r) => r.uid);
      throw new WikiError(
        'CONFLICT',
        `The ${it.kind === 'map' ? 'map' : 'map feature'} “${now.name}” has changed since${later.length ? ` (${later.join(', ')})` : ''}: revert ${later.length === 1 ? 'that' : 'those'} first, or together with this one.`,
        { [it.kind]: now.uid, later },
      );
    }
    const after = JSON.parse(it.after) as MapState | FeatureState;
    const goal = it.before ? (JSON.parse(it.before) as MapState | FeatureState) : { ...after, deleted: true };
    if (it.kind === 'map') writeMap(store, mapRow(store, it.id)!.wiki_id, rev, it.id, goal as MapState);
    else {
      const r = db.prepare<[number], FeatureRow>('SELECT wiki_id FROM map_features WHERE id = ?').get(it.id)!;
      writeFeature(store, r.wiki_id, rev, it.id, goal as FeatureState);
    }
    restored.push(now.uid);
  }
  return restored;
}

const FEATURE_WORDS: Record<FeatureType, string> = {
  pin: 'pin',
  label: 'label',
  region: 'region',
  path: 'path',
};

/**
 * What a revision did to maps and features, in words for Review (they keep no `changes` rows): a map made, deleted,
 * given another image, place or scale, painted images; features added, deleted, moved, restyled, linked, dated, renamed.
 * Many features of one revision are counted, not listed.
 */
export function mapChangeWords(
  store: WikiStore,
  revisionId: number,
  name: (uid: string) => string,
): string[] {
  const rows = store.db
    .prepare<[number], { kind: 'map' | 'feature'; item_id: number; before: string | null; after: string }>(
      'SELECT kind, item_id, before, after FROM map_changes WHERE revision_id = ? ORDER BY seq',
    )
    .all(revisionId);
  const out: string[] = [];
  const features: string[] = [];
  const counts = new Map<string, number>();
  const count = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
  for (const r of rows) {
    if (r.kind === 'map') {
      const a = JSON.parse(r.after) as MapState;
      const b = r.before ? (JSON.parse(r.before) as MapState) : null;
      const t = `the map “${name(store.entity(r.item_id).uid)}”`;
      if (
        !b ||
        (b.deleted &&
          !a.deleted &&
          store.db.prepare('SELECT 1 FROM revisions WHERE id=? AND reverts IS NULL').get(revisionId))
      )
        out.push(`started ${t}${a.places.length ? ` of ${a.places.map(name).join(', ')}` : ''}`);
      else if (a.deleted && !b.deleted) out.push(`deletes ${t}`);
      else if (!a.deleted && b.deleted) out.push(`brings back ${t}`);
      else {
        const parts: string[] = [];
        if (a.image !== b.image) parts.push('a new base image');
        if (canonical(a.places) !== canonical(b.places))
          parts.push(a.places.length ? `now of ${a.places.map(name).join(', ')}` : 'no place');
        if (canonical(a.scale) !== canonical(b.scale))
          parts.push(a.scale ? 'its scale set' : 'its scale taken away');
        if (canonical(a.speeds) !== canonical(b.speeds)) parts.push('its speeds');
        if (canonical(a.painted) !== canonical(b.painted)) parts.push('its painted political images');
        out.push(`changes ${t}${parts.length ? `: ${parts.join('; ')}` : ''}`);
      }
      continue;
    }
    const a = JSON.parse(r.after) as FeatureState;
    const b = r.before ? (JSON.parse(r.before) as FeatureState) : null;
    const what = `the ${FEATURE_WORDS[a.type]} “${a.name || '(unnamed)'}”`;
    let words: string;
    if (!b) words = `adds ${what}`;
    else if (a.deleted && !b.deleted) words = `deletes ${what}`;
    else if (!a.deleted && b.deleted) words = `brings back ${what}`;
    else {
      const parts: string[] = [];
      if (a.name !== b.name) parts.push(`renamed from “${b.name}”`);
      if (canonical(a.geometry) !== canonical(b.geometry)) parts.push('moved or reshaped');
      if (canonical(a.style) !== canonical(b.style)) parts.push('restyled');
      if (a.group !== b.group) parts.push(a.group ? `grouped in “${a.group}”` : 'ungrouped');
      if (a.entity !== b.entity) parts.push(a.entity ? `linked to ${name(a.entity)}` : 'unlinked');
      if (a.meaning !== b.meaning) parts.push(`now ${a.meaning ?? 'no meaning'}`);
      if (canonical([a.start, a.end, a.certainty]) !== canonical([b.start, b.end, b.certainty]))
        parts.push('its period');
      if (a.hidden !== b.hidden) parts.push(a.hidden ? 'hidden' : 'shown');
      words = `changes ${what}${parts.length ? `: ${parts.join('; ')}` : ''}`;
    }
    features.push(words);
    count(words.split(' ')[0]!);
  }
  if (features.length <= 12) out.push(...features);
  else
    out.push(
      [...counts.entries()].map(([verb, n]) => `${verb} ${n} map feature${n === 1 ? '' : 's'}`).join('; '),
    );
  return out;
}
