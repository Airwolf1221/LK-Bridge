/**
 * W5c.1 (ADR 0142): the owner's changes to a map from the reader, each one owner revision (on Review, with Revert). A
 * change made on an older version of the map is refused (CONFLICT), never merged.
 *
 * - The scale: by two points on the base image and the known distance between them, or as a value (units per pixel);
 *   the unit is the map's own (kilometres by default). No scale, no measuring.
 * - The named speeds travel times are worked out with (units in one of the world's days).
 */
import * as z from 'zod';
import { applyOwner } from '../owner-facts.js';
import type { WikiService } from '../service.js';
import { WikiError } from '../store.js';
import {
  DEFAULT_UNIT,
  featureStateOf,
  mapRow,
  mapStateOf,
  pixelSchema,
  roundGeometry,
  roundPixel,
  speedSchema,
  type FeatureRow,
  type Geometry,
  type Pixel,
  type Scale,
} from './model.js';
import { mapEntity } from './read.js';

export const setScaleSchema = z
  .object({
    map: z.string().min(1),
    version: z.number().int().positive(),
    /** The scale: two points and their distance, or a value; null takes it away. */
    scale: z
      .union([
        z
          .object({
            a: pixelSchema,
            b: pixelSchema,
            distance: z.number().finite().positive(),
            unit: z.string().trim().min(1).max(30).optional(),
          })
          .strict(),
        z
          .object({
            perPixel: z.number().finite().positive(),
            unit: z.string().trim().min(1).max(30).optional(),
          })
          .strict(),
      ])
      .nullable()
      .optional(),
    speeds: z.array(speedSchema).max(20).optional(),
  })
  .strict();

/** The scale a form gives: from two points (units per pixel = distance ÷ their distance in pixels) or as a value. */
export function scaleFrom(input: NonNullable<z.infer<typeof setScaleSchema>['scale']>, unit: string): Scale {
  if ('perPixel' in input) return { perPixel: input.perPixel, unit: input.unit ?? unit };
  const px = Math.hypot(input.b[0] - input.a[0], input.b[1] - input.a[1]);
  if (!(px > 0)) throw new WikiError('INVALID', 'The two points are the same: choose two points apart.');
  return {
    perPixel: input.distance / px,
    unit: input.unit ?? unit,
    from: { a: input.a, b: input.b, distance: input.distance },
  };
}

/** Sets (or takes away) a map's scale and its speeds, as one owner revision. */
export function setMapScale(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof setScaleSchema>,
): { revision: string; message: string } {
  const e = mapEntity(svc, slug, input.map);
  const row = mapRow(svc.store, e.id);
  if (!row || row.deleted) throw new WikiError('NOT_FOUND', `${e.display_name} has no map.`);
  const was = mapStateOf(row);
  const unit = was.scale?.unit ?? DEFAULT_UNIT;
  const scale =
    input.scale === undefined ? undefined : input.scale === null ? null : scaleFrom(input.scale, unit);
  if (scale === undefined && input.speeds === undefined)
    throw new WikiError('INVALID', 'Give a scale or speeds to change.');
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'change_map',
        map: e.uid,
        version: input.version,
        ...(scale !== undefined ? { scale } : {}),
        ...(input.speeds !== undefined ? { speeds: input.speeds } : {}),
      },
    ],
    {},
    scale === null
      ? `Took away the scale of the map “${e.display_name}”`
      : scale
        ? `Set the scale of the map “${e.display_name}”`
        : `Changed the speeds of the map “${e.display_name}”`,
  );
  return { revision: r.revision, message: 'Saved. It is on Wiki review, with Revert.' };
}

// ----------------------------------------------------------------------------- R2.1 (ADR 0152, part 5): the art

/** An image the wiki holds, with its size in pixels (its file's). */
function imageOf(svc: WikiService, slug: string, ref: string) {
  let i;
  try {
    i = svc.store.follow(svc.store.entity(svc.resolveMention(slug, ref)));
  } catch {
    throw new WikiError('NOT_FOUND', `No image ${ref}.`);
  }
  const f = svc.db
    .prepare<[number], { width: number; height: number }>(
      `SELECT f.width, f.height FROM images i JOIN image_files f ON f.sha256 = i.file_sha256 WHERE i.entity_id = ?`,
    )
    .get(i.id);
  if (i.type_key !== 'image' || i.deleted || !f)
    throw new WikiError(
      'INVALID',
      `${i.display_name} is not an image of the wiki: choose one in the Gallery.`,
    );
  return { uid: i.uid, name: i.display_name, width: f.width, height: f.height };
}

function liveMapOf(svc: WikiService, slug: string, ref: string) {
  const e = mapEntity(svc, slug, ref);
  const row = mapRow(svc.store, e.id);
  if (!row || row.deleted) throw new WikiError('NOT_FOUND', `${e.display_name} has no map.`);
  return { e, row, state: mapStateOf(row) };
}

/** Two shapes are the same when their width-to-height ratios differ by less than one per cent. */
export const sameShape = (a: { width: number; height: number }, b: { width: number; height: number }) =>
  Math.abs(a.width / a.height / (b.width / b.height) - 1) < 0.01;

const ratio = (s: { width: number; height: number }) => {
  const r = s.width / s.height;
  return r >= 1
    ? `${(Math.round(r * 100) / 100).toString()} : 1 (wide)`
    : `1 : ${(Math.round((1 / r) * 100) / 100).toString()} (tall)`;
};

export const mapArtSchema = z
  .object({
    map: z.string().min(1),
    version: z.number().int().positive(),
    /** The new image (an image entity of the wiki, e_…). */
    image: z.string().min(1).max(300),
    /** Which painted image it replaces (its index in the map's list); absent: the base image. */
    painted: z.number().int().min(0).optional(),
  })
  .strict();

export interface MapArtPreview {
  role: 'base' | 'painted';
  from: { uid: string; name: string; width: number; height: number };
  to: { uid: string; name: string; width: number; height: number };
  sameShape: boolean;
  /** The live features the change keeps in place (moved with the base image's frame). */
  features: number;
  /** What happens, in words; with a different shape, the warning said before saving. */
  words: string;
  warning?: string;
}

/**
 * What replacing a map's base image (or one painted image) would do. A feature is placed in the base image's pixels,
 * so with a new base image every feature (and the scale's two points) is moved with the frame, by the new size over
 * the old: a feature stays over the same part of the picture when the new image is the same picture at another size,
 * and is stretched when the shape differs, which is said before saving. A painted image is drawn over the base image's
 * frame whatever its size, so replacing one moves nothing.
 */
export function mapArtPreview(
  svc: WikiService,
  slug: string,
  input: { map: string; image: string; painted?: number | undefined },
): MapArtPreview {
  const { e, row, state } = liveMapOf(svc, slug, input.map);
  const role = input.painted === undefined ? 'base' : 'painted';
  const was =
    input.painted === undefined
      ? state.image
      : (state.painted[input.painted]?.image ??
        (() => {
          throw new WikiError(
            'NOT_FOUND',
            `The map “${e.display_name}” has no painted image ${input.painted}.`,
          );
        })());
  const from = imageOf(svc, slug, was);
  const to = imageOf(svc, slug, input.image);
  if (to.uid === from.uid)
    throw new WikiError('INVALID', `The map already shows ${to.name} there: choose another image.`);
  const base = role === 'base' ? from : imageOf(svc, slug, state.image);
  const same = sameShape(to, base);
  const features =
    svc.db
      .prepare<[number], { n: number }>(
        'SELECT COUNT(*) AS n FROM map_features WHERE map_id = ? AND deleted = 0',
      )
      .get(row.entity_id)?.n ?? 0;
  const size = (s: { width: number; height: number }) =>
    `${s.width.toLocaleString('en-GB')} × ${s.height.toLocaleString('en-GB')}`;
  const words =
    role === 'base'
      ? `Replaces the base image ${from.name} (${size(from)}) with ${to.name} (${size(to)}); ${
          features === 0
            ? 'the map has no features to move'
            : `its ${features} feature${features === 1 ? '' : 's'} ${features === 1 ? 'is' : 'are'} kept over the same part of the picture`
        }. ${from.name} stays in the Gallery.`
      : `Replaces the painted image ${from.name} with ${to.name}, keeping its title and period; the features do not move. ${from.name} stays in the Gallery.`;
  const warning = same
    ? undefined
    : role === 'base'
      ? `The new image is a different shape (${ratio(to)}, the old one ${ratio(from)}): features are placed relative to the image, so they will be stretched to the new shape and may no longer sit where they should. Check them after saving; Revert undoes it.`
      : `This painted image is a different shape (${ratio(to)}) from the base image (${ratio(base)}): it will be stretched over the base image's frame.`;
  return { role, from, to, sameShape: same, features, words, ...(warning ? { warning } : {}) };
}

/** Replaces a map's base image or one painted image, as one owner revision made with the map's version. */
export function replaceMapArt(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof mapArtSchema>,
): { revision: string; message: string } {
  const p = mapArtPreview(svc, slug, input);
  const { e, row, state } = liveMapOf(svc, slug, input.map);
  const ops: unknown[] = [];
  if (p.role === 'painted') {
    const painted = state.painted.map((x, i) => (i === input.painted ? { ...x, image: p.to.uid } : x));
    ops.push({ op: 'change_map', map: e.uid, version: input.version, painted });
  } else {
    const kx = p.to.width / p.from.width;
    const ky = p.to.height / p.from.height;
    const at = (q: Pixel): [number, number] => [q[0] * kx, q[1] * ky];
    const scale: Scale | null = state.scale
      ? {
          // a distance along the picture: the same in the world, over more (or fewer) pixels
          perPixel: state.scale.perPixel / Math.sqrt(kx * ky),
          unit: state.scale.unit,
          ...(state.scale.from
            ? {
                from: {
                  a: roundPixels(at(state.scale.from.a)),
                  b: roundPixels(at(state.scale.from.b)),
                  distance: state.scale.from.distance,
                },
              }
            : {}),
        }
      : null;
    if (scale?.from) {
      const px = Math.hypot(scale.from.b[0] - scale.from.a[0], scale.from.b[1] - scale.from.a[1]);
      if (px > 0) scale.perPixel = scale.from.distance / px;
    }
    ops.push({
      op: 'change_map',
      map: e.uid,
      version: input.version,
      image: p.to.uid,
      ...(state.scale ? { scale } : {}),
    });
    if (kx !== 1 || ky !== 1)
      for (const f of svc.db
        .prepare<[number], FeatureRow>(
          'SELECT * FROM map_features WHERE map_id = ? AND deleted = 0 ORDER BY id',
        )
        .all(row.entity_id)) {
        const g = featureStateOf(f).geometry;
        const moved: Geometry =
          'point' in g
            ? { point: at(g.point) }
            : 'line' in g
              ? { line: g.line.map(at) }
              : { polygons: g.polygons.map((poly) => poly.map(at)) };
        ops.push({
          op: 'change_feature',
          feature: f.uid,
          version: f.version,
          geometry: roundGeometry(moved),
        });
      }
  }
  const r = applyOwner(
    svc,
    slug,
    ops,
    {},
    p.role === 'base'
      ? `Replaced the base image of the map “${e.display_name}” with ${p.to.name}`
      : `Replaced the painted image “${state.painted[input.painted!]!.name}” of the map “${e.display_name}” with ${p.to.name}`,
  );
  return { revision: r.revision, message: 'Saved. It is on Wiki review, with Revert.' };
}

const roundPixels = (q: Pixel): [number, number] => [roundPixel(q[0]), roundPixel(q[1])];

export const removePaintedSchema = z
  .object({
    map: z.string().min(1),
    version: z.number().int().positive(),
    painted: z.number().int().min(0),
  })
  .strict();

/** Takes a painted image off a map (it stays in the Gallery), as one owner revision made with the map's version. */
export function removePainted(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof removePaintedSchema>,
): { revision: string; message: string } {
  const { e, state } = liveMapOf(svc, slug, input.map);
  const gone = state.painted[input.painted];
  if (!gone)
    throw new WikiError('NOT_FOUND', `The map “${e.display_name}” has no painted image ${input.painted}.`);
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'change_map',
        map: e.uid,
        version: input.version,
        painted: state.painted.filter((_, i) => i !== input.painted),
      },
    ],
    {},
    `Took the painted image “${gone.name}” off the map “${e.display_name}” (it stays in the Gallery)`,
  );
  return { revision: r.revision, message: 'Saved. It is on Wiki review, with Revert.' };
}
