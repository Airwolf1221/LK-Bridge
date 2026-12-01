import { z } from 'zod';
import { name, nat } from '../core/values.js';
import { fact, graphRef } from './definitions.js';

const selection = { graph: graphRef, nodeId: name };
export const graphEvents = [
  z.strictObject({ type: z.literal('life.begin'), lifeId: name }),
  z.strictObject({
    type: z.literal('qualification.set'),
    fact,
    status: z.enum(['present', 'absent', 'unknown']),
  }),
  z.strictObject({ type: z.literal('condition.gain'), conditionId: name }),
  z.strictObject({ type: z.literal('condition.lose'), conditionId: name }),
  z.strictObject({
    type: z.literal('node.purchase'),
    ...selection,
    currency: z.enum(['ordinary', 'racial', 'ascendant', 'divine']),
    price: nat,
    choice: name.optional(),
  }),
  z.strictObject({
    type: z.literal('system.grant'),
    ...selection,
    basis: z.enum(['skill-dependent', 'independent']),
  }),
  z.strictObject({ type: z.literal('reset.mortal'), classId: name }),
  z.strictObject({ type: z.literal('reset.racial'), graph: graphRef, gainEventId: name }),
  z.strictObject({
    type: z.literal('respec.divine-free'),
    remove: z.array(z.strictObject(selection)).min(1).optional(),
  }),
] as const;
