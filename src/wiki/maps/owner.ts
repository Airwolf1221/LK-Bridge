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
import { DEFAULT_UNIT, mapRow, mapStateOf, pixelSchema, speedSchema, type Scale } from './model.js';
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
