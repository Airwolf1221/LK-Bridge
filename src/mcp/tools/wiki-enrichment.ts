import * as z from 'zod';
import { Enrichment } from '../../wiki/enrichment.js';
import { WikiError } from '../../wiki/store.js';
import { defineTool } from './define.js';
import { projectArg } from './shape.js';
import type { FictionKit } from './wiki-fiction.js';
import { authorOf } from './wiki-write.js';

const ref = z.string().trim().min(1).max(300);
export function wikiEnrichmentTool(kit: Pick<FictionKit, 'write' | 'read'>) {
  return defineTool({
    name: 'wiki_enrichment',
    title: 'Enrichment queue and history',
    access: 'write',
    description:
      'Start enrichment here (wiki_guide topic enrichment). next reserves due pages of a type for six hours. Give a workstream alone for pages its revisions touched, or with type to attribute the type run. For checkOnly compare the supplied changes with the passages, without a full reread. Continue partly completed work from its note. record each handout once with outcome and your own applied revisions. Give a note for partly (what remains) or skipped (why). Use release with handout and reason to return an untouched page without an outcome. Only enriched closes covered reasons. Later changes stay due. status counts pages by state and reason for one type. Cost: none.',
    inputSchema: z.object({
      action: z.enum(['next', 'record', 'release', 'status']),
      type: ref.optional(),
      workstream: ref.optional(),
      limit: z.number().int().min(1).max(20).optional(),
      handout: ref.optional(),
      reason: z.string().trim().min(1).max(600).optional(),
      outcome: z.enum(['enriched', 'partly', 'skipped']).optional(),
      revisions: z.array(ref).max(100).optional(),
      note: z.string().trim().min(1).max(600).optional(),
      project: projectArg,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (a, ctx) =>
      (a.action === 'status' ? kit.read : kit.write)(a, (c) => {
        const queue = new Enrichment(
          c.svc,
          c.slug,
          authorOf(ctx),
          ctx?.principal?.principalId ?? ctx?.caller?.principalId,
          ctx?.log,
        );
        if (a.action === 'next') return queue.next(a);
        if (a.action === 'status') {
          if (!a.type) throw new WikiError('INVALID', 'Give a type for status.');
          return queue.status(a.type);
        }
        if (a.action === 'release') {
          if (!a.handout || !a.reason)
            throw new WikiError('INVALID', 'Give the handout from next and a reason for releasing it.');
          return queue.release(a.handout, a.reason);
        }
        if (!a.handout || !a.outcome)
          throw new WikiError('INVALID', 'Give the handout from next and its outcome.');
        return queue.record({ ...a, handout: a.handout, outcome: a.outcome });
      }),
  });
}
