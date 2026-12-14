/**
 * W4b.2 (ADR 0121): `wiki_sweep`, the nightly sweep's tool (src/wiki/sweep.ts). The sweeping agent asks for the next
 * entities, reviews each (its documents and facts), applies plain fixes as ordinary revisions, raises canon conflicts with
 * wiki_ask (never picking a side), records each review, and asks for the night's summary, which is the run's report.
 * wiki_guide topic `nightly` says how. No dashboard page: the findings it leaves are on the Wiki review page.
 */
import * as z from 'zod';
import type { McpToolProvider } from '../server.js';
import { Sweeps } from '../../wiki/sweep.js';
import { WikiError } from '../../wiki/store.js';
import { defineTool } from './define.js';
import { projectArg, type ToolDeps } from './shape.js';
import type { FictionKit } from './wiki-fiction.js';

const ref = (what: string) => z.string().min(1).max(300).describe(what);

export function wikiSweepTool(
  _deps: ToolDeps,
  kit: Pick<FictionKit, 'write' | 'wikiArg'>,
  cap: () => number,
): McpToolProvider {
  return defineTool({
    name: 'wiki_sweep',
    title: 'The nightly sweep: the next entities to review, each review, the night’s summary',
    access: 'write',
    description:
      'The nightly sweep (wiki_guide topic nightly). next: the next entities to review (those changed since their last review first, then the least recently reviewed), a few at a time up to the night’s cap, each with its documents (the first part of each; read on with wiki_read) and facts; leave run out to start the night, then pass the run it returns. record: one entity’s review, at the revision it now stands at: clean; fixed (the revisions you applied); asked (the questions you raised with wiki_ask: a canon conflict is always asked, never decided); or left (what you could not fix after one retry: it becomes a finding of kind sweep, never again once the owner dismissed it). summary: the night’s report (reviewed, fixed, asked, left); it ends the run. Cost: none (the wiki only).',
    inputSchema: z.object({
      action: z.enum(['next', 'record', 'summary']),
      run: ref('The night’s run (sw_…), as next returned it. next without it starts a new run.').optional(),
      limit: z.number().int().min(1).max(20).optional().describe('next: how many entities (default 5).'),
      entity: ref('record: the entity reviewed (uid, address or name).').optional(),
      outcome: z
        .enum(['clean', 'fixed', 'asked', 'left'])
        .optional()
        .describe('record: what came of the review.'),
      revisions: z.array(ref('A revision (r_…) that fixed it.')).max(20).optional(),
      questions: z.array(ref('A question (q_…) raised with wiki_ask.')).max(20).optional(),
      left: z
        .string()
        .min(1)
        .max(600)
        .optional()
        .describe('record, left: what could not be fixed after one retry, and why (the finding’s text).'),
      note: z.string().min(1).max(500).optional().describe('record: anything the owner should know.'),
      wiki: kit.wikiArg,
      project: projectArg,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (a) =>
      kit.write(a, (c) => {
        const s = new Sweeps(c.svc, c.slug);
        if (a.action === 'next')
          return s.next({
            ...(a.run ? { run: a.run } : {}),
            ...(a.limit ? { limit: a.limit } : {}),
            cap: cap(),
          });
        if (!a.run) throw new WikiError('INVALID', `${a.action} needs the run (sw_…) next returned.`);
        if (a.action === 'summary') return s.summary(a.run);
        if (!a.entity || !a.outcome) throw new WikiError('INVALID', 'record needs entity and outcome.');
        return s.record({
          run: a.run,
          entity: a.entity,
          outcome: a.outcome,
          ...(a.revisions ? { revisions: a.revisions } : {}),
          ...(a.questions ? { questions: a.questions } : {}),
          ...(a.left ? { left: a.left } : {}),
          ...(a.note ? { note: a.note } : {}),
        });
      }),
  });
}
