/**
 * W5c.2 (ADR 0143): the owner's map editor (decision 2: the owner draws). Each save is one owner revision, on Review with
 * Revert; a change made on an older version of a feature or map is refused (CONFLICT), never merged. Dates come as the
 * owner writes them and are read by the world's calendar here, never worked out in the page.
 *
 * - `saveMap`: the editor's changes, drawn and moved features, their style, group, link, period, meaning, hiding and
 *   deletion, and the map's places: one revision.
 * - `newMoment`: a political layer copied to a new date. The copies are certain at the new moment and "possibly" until
 *   the next one (decision 1); the layer before the new moment now runs to it.
 * - `newMap`: a map of an image the wiki holds (chosen in the Gallery, or uploaded there first), with its places; its
 *   tiles are cut in the background (`tilingOf` says how far).
 * - `addPainted`: a painted political image of the same area, with its period (by default until the next moment).
 */
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as z from 'zod';
import type { Db } from '../../db/open.js';
import { rangeOf, type DateSpec, type Range } from '../dates.js';
import { writtenDateSpec } from '../written-dates.js';
import { applyOwner } from '../owner-facts.js';
import type { WikiService } from '../service.js';
import { WikiError } from '../store.js';
import {
  CERTAINTIES,
  FEATURE_TYPES,
  featureStateOf,
  geometrySchema,
  MAP_TYPE,
  mapRow,
  mapStateOf,
  MEANINGS,
  styleSchema,
  type FeatureRow,
  type Painted,
} from './model.js';
import { mapEntity } from './read.js';
import { tileDirOf, tileInfo } from './tiles.js';

const uid = (p: string) => z.string().regex(new RegExp(`^${p}_[0-9a-z]{16}$`));
const dateText = z.string().trim().min(1).max(100).nullable();
const POLITICAL = new Set(['control', 'sovereignty', 'claim']);

const featureFields = {
  name: z.string().max(500).optional(),
  style: styleSchema.optional(),
  group: z.string().max(300).optional(),
  entity: uid('e').nullable().optional(),
  meaning: z.enum(MEANINGS).nullable().optional(),
  start: dateText.optional(),
  end: dateText.optional(),
  certainty: z.enum(CERTAINTIES).optional(),
  hidden: z.boolean().optional(),
};

export const mapSaveSchema = z
  .object({
    map: z.string().min(1),
    summary: z.string().trim().min(1).max(300).optional(),
    changes: z
      .array(
        z.discriminatedUnion('op', [
          z
            .object({
              op: z.literal('add'),
              type: z.enum(FEATURE_TYPES),
              geometry: geometrySchema,
              ...featureFields,
            })
            .strict(),
          z
            .object({
              op: z.literal('change'),
              feature: uid('mf'),
              version: z.number().int().positive(),
              geometry: geometrySchema.optional(),
              ...featureFields,
            })
            .strict(),
          z
            .object({ op: z.literal('delete'), feature: uid('mf'), version: z.number().int().positive() })
            .strict(),
          z
            .object({
              op: z.literal('place'),
              version: z.number().int().positive(),
              place: uid('e').nullable(),
            })
            .strict(),
          z
            .object({
              op: z.literal('places'),
              version: z.number().int().positive(),
              places: z.array(uid('e')),
            })
            .strict(),
        ]),
      )
      .min(1)
      .max(2000),
  })
  .strict();

export const newMomentSchema = z
  .object({
    map: z.string().min(1),
    /** The moment copied (as the map shows it, “4A 300”). */
    from: z.string().trim().min(1).max(100),
    /** The new moment. */
    at: z.string().trim().min(1).max(100),
  })
  .strict();

const mapBase = z
  .object({
    /** The image (an image entity of the wiki, e_…). */
    image: uid('e'),
    place: uid('e').nullable().optional(),
    places: z.array(uid('e')).optional(),
  })
  .strict();

export const newMapSchema = z.union([
  mapBase.extend({ name: z.string().trim().min(1).max(200) }),
  mapBase.extend({ map: uid('e') }),
]);

export const addPaintedSchema = z
  .object({
    map: z.string().min(1),
    version: z.number().int().positive(),
    image: uid('e'),
    name: z.string().trim().max(200),
    start: z.string().trim().min(1).max(100),
    /** Absent: until the map's next moment after the start (decision 1); null: open. */
    end: dateText.optional(),
  })
  .strict();

/** A date as the owner wrote it, read by the calendar; refused in words when it does not read. */
function dateOf(svc: WikiService, slug: string, text: string): DateSpec {
  const r = writtenDateSpec(svc.calendar(slug), text, null, {
    world: svc.wiki(slug).name,
    event: (name) => {
      try {
        const e = svc.store.follow(svc.store.entity(svc.resolveMention(slug, name.trim())));
        return e.type_key === 'event' ? e.uid : null;
      } catch {
        return null;
      }
    },
  });
  if ('why' in r) throw new WikiError('INVALID', `“${text}” is not a date this calendar reads: ${r.why}.`);
  return r.date;
}
const optionalDate = (svc: WikiService, slug: string, t: string | null | undefined) =>
  t === undefined ? undefined : t === null ? null : dateOf(svc, slug, t);

function liveMap(svc: WikiService, slug: string, ref: string) {
  const e = mapEntity(svc, slug, ref);
  const row = mapRow(svc.store, e.id);
  if (!row || row.deleted) throw new WikiError('NOT_FOUND', `${e.display_name} has no map.`);
  return { e, row, state: mapStateOf(row) };
}

const done = (r: { revision: string; refs?: Record<string, string> }) => ({
  revision: r.revision,
  ...(r.refs && Object.keys(r.refs).length ? { refs: r.refs } : {}),
  message: 'Saved. It is on Wiki review, with Revert.',
});

/** The editor's changes to one map, as one owner revision. */
export function saveMap(svc: WikiService, slug: string, input: z.infer<typeof mapSaveSchema>) {
  const { e, row } = liveMap(svc, slug, input.map);
  const ops: unknown[] = [];
  let added = 0;
  let changed = 0;
  let deleted = 0;
  for (const c of input.changes) {
    if (c.op === 'place' || c.op === 'places') {
      ops.push({ ...c, op: 'change_map', map: e.uid });
      continue;
    }
    if (c.op === 'delete') {
      ops.push({ op: 'delete_feature', feature: c.feature, version: c.version });
      deleted++;
      continue;
    }
    const start = optionalDate(svc, slug, c.start);
    const end = optionalDate(svc, slug, c.end);
    const { op, start: _s, end: _e, ...rest } = c;
    void _s;
    void _e;
    const dates = { ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) };
    if (op === 'add') {
      ops.push({ op: 'add_feature', ref: `$f${added}`, map: e.uid, ...rest, ...dates });
      added++;
    } else {
      const f = svc.db
        .prepare<[string], FeatureRow>('SELECT * FROM map_features WHERE uid = ?')
        .get(c.feature);
      if (!f || f.map_id !== row.entity_id)
        throw new WikiError('NOT_FOUND', `No feature ${c.feature} on the map “${e.display_name}”.`);
      ops.push({ op: 'change_feature', ...rest, ...dates });
      changed++;
    }
  }
  const words = [
    added ? `drew ${added}` : '',
    changed ? `changed ${changed}` : '',
    deleted ? `deleted ${deleted}` : '',
  ].filter(Boolean);
  const r = applyOwner(
    svc,
    slug,
    ops,
    {},
    input.summary ??
      (words.length
        ? `Edited the map “${e.display_name}”: ${words.join(', ')} feature${added + changed + deleted === 1 ? '' : 's'}`
        : `Edited the map “${e.display_name}”`),
  );
  // DASH-1: the uid each new feature was given, in the order sent, so a change made to it meanwhile goes to it.
  return { ...done(r), added: Array.from({ length: added }, (_, i) => r.refs[`$f${i}`] ?? '') };
}

/** The moments a map's political layers and painted images begin, in order, with their ranges. */
function momentsOf(svc: WikiService, slug: string, mapId: number, painted: readonly Painted[]) {
  const cal = svc.calendar(slug);
  const range = (d: DateSpec): Range | null => {
    try {
      return rangeOf(cal, d, (u) => {
        try {
          return svc.store.eventRange(svc.store.entity(u).id);
        } catch {
          return null;
        }
      });
    } catch {
      return null;
    }
  };
  const seen = new Map<string, { spec: DateSpec; r: Range }>();
  const add = (d: DateSpec | null) => {
    if (!d || d.kind === 'unknown') return;
    const k = JSON.stringify(d);
    if (seen.has(k)) return;
    const r = range(d);
    if (r) seen.set(k, { spec: d, r });
  };
  for (const f of svc.db
    .prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE map_id = ? AND deleted = 0')
    .all(mapId)) {
    const s = featureStateOf(f);
    if (s.meaning && POLITICAL.has(s.meaning)) add(s.start);
  }
  for (const p of painted) add(p.start);
  return { all: [...seen.values()].sort((a, b) => a.r.lo - b.r.lo), range };
}

/** A political layer copied to a new date, as one owner revision. */
export function newMoment(svc: WikiService, slug: string, input: z.infer<typeof newMomentSchema>) {
  const { e, row, state } = liveMap(svc, slug, input.map);
  const from = dateOf(svc, slug, input.from);
  const at = dateOf(svc, slug, input.at);
  const { all, range } = momentsOf(svc, slug, row.entity_id, state.painted);
  const atR = range(at);
  if (!atR) throw new WikiError('INVALID', `“${input.at}” is not a moment the calendar can place.`);
  const fromKey = JSON.stringify(from);
  const layer = svc.db
    .prepare<[number], FeatureRow>('SELECT * FROM map_features WHERE map_id = ? AND deleted = 0 ORDER BY id')
    .all(row.entity_id)
    .filter((f) => {
      const s = featureStateOf(f);
      return s.meaning !== null && POLITICAL.has(s.meaning) && JSON.stringify(s.start) === fromKey;
    });
  if (!layer.length)
    throw new WikiError(
      'INVALID',
      `The map “${e.display_name}” has no political layer at ${input.from} to copy.`,
    );
  if (all.some((m) => m.r.lo === atR.lo && m.r.hi === atR.hi))
    throw new WikiError('INVALID', `The map “${e.display_name}” already has a moment at ${input.at}.`);
  const before = [...all].reverse().find((m) => m.r.hi <= atR.lo) ?? null;
  const after = all.find((m) => m.r.lo >= atR.hi) ?? null;
  const ops: unknown[] = [];
  // The layer before the new moment now runs to it (possibly until then: decision 1).
  if (before)
    for (const f of svc.db
      .prepare<[number], FeatureRow>(
        'SELECT * FROM map_features WHERE map_id = ? AND deleted = 0 ORDER BY id',
      )
      .all(row.entity_id)) {
      const s = featureStateOf(f);
      if (!s.meaning || !POLITICAL.has(s.meaning) || JSON.stringify(s.start) !== JSON.stringify(before.spec))
        continue;
      const end = s.end ? range(s.end) : null;
      if (!s.end || (end && end.lo > atR.lo))
        ops.push({ op: 'change_feature', feature: f.uid, version: f.version, end: at });
    }
  layer.forEach((f, i) => {
    const s = featureStateOf(f);
    ops.push({
      op: 'add_feature',
      ref: `$m${i}`,
      map: e.uid,
      type: s.type,
      name: s.name,
      geometry: s.geometry,
      style: s.style,
      group: s.group,
      entity: s.entity,
      meaning: s.meaning,
      start: at,
      end: after ? after.spec : null,
      certainty: 'at_start',
      hidden: s.hidden,
    });
  });
  const r = applyOwner(
    svc,
    slug,
    ops,
    {},
    `New moment on the map “${e.display_name}”: the political layer of ${input.from} copied to ${input.at}`,
  );
  return { ...done(r), copied: layer.length };
}

/** A new map of an image the wiki holds, as one owner revision; its tiles are then cut in the background. */
export function newMap(svc: WikiService, slug: string, input: z.infer<typeof newMapSchema>) {
  const img = svc.store.follow(svc.store.entity(input.image));
  if (img.type_key !== 'image' || img.deleted)
    throw new WikiError(
      'INVALID',
      `${img.display_name} is not an image of the wiki: choose one in the Gallery.`,
    );
  if ('map' in input) {
    const r = applyOwner(
      svc,
      slug,
      [{ op: 'create_map', map: input.map, image: img.uid, place: input.place, places: input.places }],
      {},
      `Started the map “${svc.store.entity(input.map).display_name}”`,
    );
    return { ...done(r), map: input.map };
  }
  const r = applyOwner(
    svc,
    slug,
    [
      { op: 'create_entity', ref: '$map', type: MAP_TYPE, name: input.name, distinct: true },
      { op: 'create_map', map: '$map', image: img.uid, place: input.place, places: input.places },
    ],
    {},
    `Made the map “${input.name}”`,
  );
  return { ...done(r), map: r.refs.$map! };
}

/** A painted political image added to a map, with its period, as one owner revision. */
export function addPainted(svc: WikiService, slug: string, input: z.infer<typeof addPaintedSchema>) {
  const { e, row, state } = liveMap(svc, slug, input.map);
  const img = svc.store.follow(svc.store.entity(input.image));
  if (img.type_key !== 'image' || img.deleted)
    throw new WikiError(
      'INVALID',
      `${img.display_name} is not an image of the wiki: choose one in the Gallery.`,
    );
  const start = dateOf(svc, slug, input.start);
  let end: DateSpec | null;
  if (input.end === undefined) {
    const { all, range } = momentsOf(svc, slug, row.entity_id, state.painted);
    const s = range(start);
    end = s ? (all.find((m) => m.r.lo >= s.hi)?.spec ?? null) : null;
  } else end = input.end === null ? null : dateOf(svc, slug, input.end);
  const painted: Painted[] = [
    ...state.painted,
    { image: img.uid, name: input.name || img.display_name, start, end, certainty: 'at_start' },
  ];
  const r = applyOwner(
    svc,
    slug,
    [{ op: 'change_map', map: e.uid, version: input.version, painted }],
    {},
    `Added the painted political image “${input.name || img.display_name}” to the map “${e.display_name}”`,
  );
  return done(r);
}

/** How far the cutting of a map's images has gone: each image's state, and for one being cut, its tiles so far. */
export function tilingOf(svc: WikiService, slug: string, ref: string, imageDir: string | null) {
  const { e, state } = liveMap(svc, slug, ref);
  const db: Db = svc.db;
  const fileOf = db.prepare<[string], { sha: string; width: number; height: number; name: string }>(
    `SELECT f.sha256 AS sha, f.width, f.height, e.display_name AS name FROM entities e
       JOIN images i ON i.entity_id = e.id JOIN image_files f ON f.sha256 = i.file_sha256 WHERE e.uid = ?`,
  );
  const ahead = db.prepare<[string], { n: number }>(
    `SELECT COUNT(*) AS n FROM map_tiles WHERE state IN ('waiting', 'running')
       AND (state = 'running' OR queued_at < (SELECT queued_at FROM map_tiles WHERE sha256 = ?))`,
  );
  const started = db.prepare<[string], { started_at: number | null }>(
    'SELECT started_at FROM map_tiles WHERE sha256 = ?',
  );
  const images = [
    { role: 'base' as const, uid: state.image, title: null as string | null },
    ...state.painted.map((p) => ({ role: 'painted' as const, uid: p.image, title: p.name })),
  ].flatMap((x) => {
    const f = fileOf.get(x.uid);
    if (!f) return [];
    const t = tileInfo(db, f.sha, f.width, f.height);
    return [
      {
        role: x.role,
        image: x.uid,
        name: x.title || f.name,
        width: f.width,
        height: f.height,
        state: t.state,
        ...(t.tiles !== undefined ? { tiles: t.tiles } : {}),
        ...(t.ms !== undefined ? { ms: t.ms } : {}),
        ...(t.error ? { error: t.error } : {}),
        ...(t.state === 'waiting' ? { ahead: ahead.get(f.sha)!.n } : {}),
        ...(t.state === 'running'
          ? {
              soFar: imageDir ? tilesSoFar(imageDir, f.sha) : 0,
              since: started.get(f.sha)?.started_at ?? null,
            }
          : {}),
      },
    ];
  });
  return { map: e.uid, name: e.display_name, images };
}

/** The tiles written so far by a cut still running (in its temporary directory). */
function tilesSoFar(imageDir: string, sha: string): number {
  const final = join(imageDir, tileDirOf(sha));
  const parent = dirname(final);
  if (!existsSync(parent)) return 0;
  const base = `${sha}.`;
  let n = 0;
  const walk = (d: string) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      if (f.isDirectory()) walk(join(d, f.name));
      else if (f.name.endsWith('.webp')) n++;
    }
  };
  for (const f of readdirSync(parent, { withFileTypes: true }))
    if (f.isDirectory() && f.name.startsWith(base) && f.name.endsWith('.tmp')) walk(join(parent, f.name));
  return n;
}
