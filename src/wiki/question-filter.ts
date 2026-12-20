import * as z from 'zod';
import { WikiError } from './store.js';

export const questionFilters = z.object({
  state: z.enum(['open', 'answered', 'all', 'to_carry_out']).optional(),
  carryOut: z.enum(['to_carry_out', 'carried_out', 'nothing_to_change']).optional(),
  connection: z.string().min(1).max(300).optional(),
  workstream: z.string().min(1).max(100).optional(),
  includeLives: z.boolean().optional().describe('With entity, include questions about its lives.'),
  entity: z.string().min(1).max(100).optional(),
  text: z.string().min(1).max(500).optional(),
  answeredFrom: z.string().min(4).max(40).optional().describe('Inclusive start, ISO 8601.'),
  answeredBefore: z.string().min(4).max(40).optional().describe('Exclusive end, ISO 8601.'),
  sort: z.enum(['asked', 'answered']).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
});

export function questionOptions({
  answeredFrom,
  answeredBefore,
  ...filters
}: z.infer<typeof questionFilters>) {
  const time = (value: string) => {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) throw new WikiError('INVALID', 'Use ISO 8601 dates for the answer range.');
    return ms;
  };
  return {
    ...filters,
    ...(answeredFrom ? { answeredFrom: time(answeredFrom) } : {}),
    ...(answeredBefore ? { answeredBefore: time(answeredBefore) } : {}),
  };
}

export type QuestionOptions = ReturnType<typeof questionOptions> & {
  uid?: string;
  offset?: number;
  limit?: number;
};
