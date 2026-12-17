/**
 * W5b.1, W5b.2 (ADR 0140, ADR 0141): a timeline's lanes as the store and an operation give them, checked. Apart from the
 * store, so a document's timeline block (`content.ts`) checks its lanes by the same rules as a saved timeline.
 */
import * as z from 'zod';

const switchesSchema = z.record(
  z
    .string()
    .regex(/^[a-z][a-z0-9_:]*$/)
    .max(80),
  z.boolean(),
);

export const laneQuerySchema = z
  .object({
    type: z.string().min(1).max(60).optional(),
    species: z.string().min(1).max(200).optional(),
    culture: z.string().min(1).max(200).optional(),
    lifeState: z.string().min(1).max(200).optional(),
    memberOf: z.string().min(1).max(300).optional(),
    hideStubs: z.boolean().optional(),
    text: z.string().min(1).max(200).optional(),
  })
  .strict();

/** A lane as stored and as an operation gives it (src/wiki/timeline-lanes.ts). */
export const laneSpecSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('entity'),
      entity: z.string().min(1).max(300),
      rows: switchesSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('collection'),
      collection: z.string().min(1).max(300),
      rows: switchesSchema.optional(),
    })
    .strict(),
  z.object({ kind: z.literal('query'), query: laneQuerySchema, rows: switchesSchema.optional() }).strict(),
  z
    .object({
      kind: z.literal('all'),
      type: z.string().min(1).max(60).optional(),
      participant: z.string().min(1).max(300).optional(),
      text: z.string().min(1).max(200).optional(),
    })
    .strict(),
]);

/** The most lanes a saved timeline holds. */
export const TIMELINE_LANES_MAX = 20;
