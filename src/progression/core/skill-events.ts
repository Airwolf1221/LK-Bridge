import { z } from 'zod';
import { graphEvents } from '../skills/events.js';
import { actionDefinition } from './skill-actions.js';
import { variantRef } from './racial-variants.js';
import { effectsInput, fixedInput, milliseconds, type EffectProvider } from './skill-resources.js';
import { name, nat, statInput } from './values.js';

// Preserve identifier bytes across validation, duplicate checks and replay.
const identifier = z
  .string()
  .min(1)
  .refine((s) => s === s.trim());
const race = { race: name, allocation: statInput.optional(), variant: variantRef.optional() };
const points = { currency: z.enum(['ordinary', 'racial', 'ascendant', 'divine']), amount: nat };
const action = { id: name };
const simple = <T extends string>(type: T) => z.strictObject({ type: z.literal(type) });
const body = z.discriminatedUnion('type', [
  ...graphEvents,
  z.strictObject({
    type: z.literal('character.create'),
    ...race,
    soul: z.boolean(),
    classId: name.optional(),
    lifeId: name.optional(),
  }),
  z.strictObject({ type: z.literal('race.replace'), ...race }),
  z.strictObject({ type: z.literal('adulthood'), allocation: statInput }),
  simple('soul.manifest'),
  simple('ascension.begin'),
  simple('ascension.complete'),
  simple('ascension.reverse'),
  z.strictObject({ type: z.literal('xp.award'), B: z.string(), C: z.string(), N: z.string() }),
  z.strictObject({ type: z.literal('currency.spend'), ...points }),
  z.strictObject({ type: z.literal('currency.refund'), ...points }),
  z.strictObject({ type: z.literal('effects.set'), effects: effectsInput }),
  z.strictObject({
    type: z.literal('environment.set'),
    environment: z.union([
      z.strictObject({ factor: fixedInput.refine((v) => v >= 0n), source: name }),
      z.strictObject({ synthetic: z.literal(true) }),
      z.null(),
    ]),
  }),
  z.strictObject({ type: z.literal('activity.set'), casting: z.boolean(), strenuous: z.boolean() }),
  z.strictObject({
    type: z.literal('resource.spend'),
    pool: z.enum(['hp', 'ap', 'sta']),
    amount: fixedInput.refine((v) => v >= 0n),
  }),
  z.strictObject({
    type: z.literal('action.initiate'),
    ...action,
    definition: actionDefinition,
    qualified: z.boolean(),
  }),
  z.strictObject({ type: z.literal('action.complete'), ...action }),
  z.strictObject({ type: z.literal('action.interrupt'), ...action }),
  z.strictObject({ type: z.literal('upkeep.due'), ...action }),
  simple('time.elapse'),
]);
export const eventSchema = z.strictObject({
  eventId: identifier,
  at: milliseconds,
  source: name,
  ruleVersion: identifier.optional(),
  expectedHead: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .optional(),
  orderUnknownWith: z.array(identifier).min(1).optional(),
  body,
});
export type SkillEvent = z.input<typeof eventSchema>;
export type ParsedEvent = z.output<typeof eventSchema> & { ruleVersion: string };
export function captureEffects(provider: EffectProvider): SkillEvent['body'] {
  return { type: 'effects.set', effects: structuredClone(provider.effects()) };
}
