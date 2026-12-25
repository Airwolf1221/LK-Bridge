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
import { authorOf, authorshipOf } from './wiki-write.js';
import { defineTool } from './define.js';
import { projectArg, type ToolDeps } from './shape.js';
import type { FictionKit } from './wiki-fiction.js';

const ref = (what: string) => z.string().min(1).max(300).describe(what);

export function wikiSweepTool(
  _deps: ToolDeps,
  kit: Pick<FictionKit, 'write'>,
  cap: () => number,
): McpToolProvider {
  return defineTool({
    name: 'wiki_sweep',
    title: 'The nightly sweep: the next entities to review, each review, the night’s summary',
    access: 'write',
    description:
      'Nightly review (wiki_guide topic nightly). Omit run to start, then keep its uid. next hands out pages up to the nightly cap, changed first, with description (null if absent), facts and documents including lives. Continue with wiki_read using document, nextBlock as from and any nextChar as fromChar or nextRow as fromRow. record one page as clean, fixed (your applied revisions), asked (questions raised with wiki_ask for canon conflicts) or left (a finding after one retry). Credit stays at handout unless your cited fixes cover every intervening edit. Unseen edits keep priority. If you lose a handout, handed lists it again: what the run handed out and has not recorded, as next gave it, handing out nothing new; without run, your open runs. A run is its connection’s. summary closes the run and returns its report. Read it again to retry.',
    inputSchema: z.object({
      action: z.enum(['next', 'handed', 'record', 'summary']),
      run: ref(
        'The night’s run (sw_…), as next returned it. next without it starts a new run; record and summary need it; handed without it lists your open runs.',
      ).optional(),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe('next: how many entities (default 5). handed: list at most this many (default all).'),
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
      sameAs: ref(
        'record, left: the page already has this sweep note (its finding, fi_…, from the handout’s sweepNotes), in other words.',
      ).optional(),
      different: z
        .boolean()
        .optional()
        .describe('record, left: true when this is not one of the page’s sweep notes.'),
      project: projectArg,
    }),
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      takes: {
        next: ['run', 'limit'],
        handed: ['run', 'limit'],
        record: ['run', 'entity', 'outcome', 'revisions', 'questions', 'left', 'note', 'sameAs', 'different'],
        summary: ['run'],
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (a, ctx) =>
      kit.write(a, (c) => {
        const s = new Sweeps(c.svc, c.slug, authorOf(ctx), authorshipOf(ctx).principalId);
        if (a.action === 'next')
          return s.next({
            ...(a.run ? { run: a.run } : {}),
            ...(a.limit ? { limit: a.limit } : {}),
            cap: cap(),
          });
        // TOOL-9 (brief #342): a run id lost when the chat was shortened is found again here.
        if (a.action === 'handed' && !a.run)
          return { ...s.openRuns(), next: 'handed with one of these runs lists what it handed out' };
        if (!a.run) throw new WikiError('INVALID', `${a.action} needs the run (sw_…) next returned.`);
        if (a.action === 'summary') return s.summary(a.run);
        if (a.action === 'handed') return s.handed({ run: a.run, ...(a.limit ? { limit: a.limit } : {}) });
        if (!a.entity || !a.outcome) throw new WikiError('INVALID', 'record needs entity and outcome.');
        return s.record({
          run: a.run,
          entity: a.entity,
          outcome: a.outcome,
          ...(a.revisions ? { revisions: a.revisions } : {}),
          ...(a.questions ? { questions: a.questions } : {}),
          ...(a.left ? { left: a.left } : {}),
          ...(a.note ? { note: a.note } : {}),
          ...(a.sameAs ? { sameAs: a.sameAs } : {}),
          ...(a.different ? { different: true } : {}),
        });
      }),
  });
}
