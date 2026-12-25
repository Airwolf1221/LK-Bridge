import * as z from 'zod';
import { Enrichment } from '../../wiki/enrichment.js';
import { WikiError } from '../../wiki/store.js';
import { defineTool } from './define.js';
import { projectArg } from './shape.js';
import type { FictionKit } from './wiki-fiction.js';
import { authorOf } from './wiki-write.js';

const ref = z.string().trim().min(1).max(300);
export function wikiEnrichmentTool(kit: Pick<FictionKit, 'write' | 'read'>, cap?: () => number) {
  return defineTool({
    name: 'wiki_enrichment',
    title: 'Enrichment queue and history',
    access: 'write',
    description:
      'See wiki_guide topic enrichment. next reserves due pages for six hours. Give a workstream alone for pages its revisions touched, or with type to attribute the type run. Work next until it gives nothing (it says why; retry: true for skipped pages). checks reserves comparisons oldest first, optionally by type. Compare change.diff with change.passages. Use resolve with handout or entity (add neighbour if ambiguous), giving outcome consistent or your fixing revisions. Resume from the previous note. record each handout once with outcome and your own applied revisions. Give a note for partly (what remains) or skipped (why). recover lists your handouts and sweep runs. Both share one cap. Use release with handout and reason even after merge or deletion. Only enriched closes covered reasons. Later changes stay due. status counts a type’s pages by state and reason, or explains one. Cost: none.',
    inputSchema: z.object({
      action: z.enum(['next', 'record', 'release', 'status', 'checks', 'resolve', 'recover']),
      type: ref.optional(),
      workstream: ref.optional().describe('recover: only the handouts given in this workstream.'),
      limit: z.number().int().min(1).max(20).optional(),
      retry: z.literal(true).optional(),
      handout: ref.optional().describe('recover: this one in full, as next or checks gave it.'),
      entity: ref.optional().describe('status: whether this page is enriched, due or waiting, and why.'),
      neighbour: ref.optional(),
      reason: z.string().trim().min(1).max(600).optional(),
      outcome: z.enum(['enriched', 'partly', 'skipped', 'consistent']).optional(),
      revisions: z.array(ref).max(100).optional(),
      note: z.string().trim().min(1).max(600).optional(),
      project: projectArg,
    }),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      takes: {
        next: ['type', 'workstream', 'limit', 'retry'],
        record: ['handout', 'outcome', 'note', 'revisions', 'workstream'],
        release: ['handout', 'reason'],
        status: ['type', 'entity'],
        checks: ['type', 'limit'],
        resolve: ['handout', 'entity', 'neighbour', 'outcome', 'revisions'],
        recover: ['handout', 'workstream'],
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (a, ctx) =>
      (a.action === 'status' ? kit.read : kit.write)(a, (c) => {
        const queue = new Enrichment(
          c.svc,
          c.slug,
          authorOf(ctx),
          ctx?.principal?.principalId ?? ctx?.caller?.principalId,
          ctx?.log,
          cap?.(),
        );
        // TOOL-9 (brief #342): in brief, or of one workstream, or one handout in full.
        if (a.action === 'recover')
          return a.handout ? queue.recoverOne(a.handout) : queue.recover({ workstream: a.workstream });
        if (a.action === 'next') return queue.next(a);
        if (a.action === 'checks') return queue.checks(a);
        if (a.action === 'resolve') {
          if (a.outcome && a.outcome !== 'consistent')
            throw new WikiError('INVALID', 'Give consistent or fixing revisions.');
          return queue.resolve({ ...a, outcome: a.outcome });
        }
        if (a.action === 'status') {
          if (a.entity) return queue.pageStatus(a.entity);
          if (!a.type) throw new WikiError('INVALID', 'Give a type, or an entity, for status.');
          return queue.status(a.type);
        }
        if (a.action === 'release') {
          if (!a.handout || !a.reason)
            throw new WikiError('INVALID', 'Give the handout from next and a reason for releasing it.');
          return queue.release(a.handout, a.reason);
        }
        if (!a.handout || !a.outcome || a.outcome === 'consistent')
          throw new WikiError('INVALID', 'Give the handout from next and its outcome.');
        return queue.record({ ...a, handout: a.handout, outcome: a.outcome });
      }),
  });
}
