/**
 * W4f (ADR 0135): `wiki_type`, type changes for agents (src/wiki/type-changes.ts). Types are the owner's: an agent
 * changes one only when the owner asked for it in this conversation, giving `ownerWords`. Each change is an ordinary
 * revision (on Review, with Revert); a change that would take away something the wiki uses is refused with the counts.
 * A schema request in the feedback log that the change answers is settled by it (`settles`), linked to the revision.
 * FB-145: `enrichAgain` (the owner's ask only) makes every finished page of the type due again; the answer's
 * `enrichment` says whether any were made due.
 */
import * as z from 'zod';
import { Feedback, OWNER_WORDS_MAX } from '../../wiki/feedback.js';
import { typeOpSchema, typeOpWords } from '../../wiki/type-changes.js';
import { WikiError } from '../../wiki/store.js';
import { typeChangeDueWords } from '../../wiki/enrichment-changes.js';
import type { McpToolProvider } from '../server.js';
import { defineTool } from './define.js';
import { projectArg, type ToolDeps } from './shape.js';
import { stampOf } from './wiki-feedback.js';
import type { FictionKit } from './wiki-fiction.js';

export const WIKI_TYPE_DESCRIPTION =
  'Changes a type: add_type, add_field (text, entity, date, number, vocabulary or recurring; with lives, level person or life; about: a line for agents), change_field (label, about, addValues, removeValues, addTypes, lifelong, colours, order; the event categories are event.category), remove_field, change_type (checklist: its enrichment checklist, ≤1,200 chars), convert_field (a text field made entities: preview: true first lists each value’s proposed entity, the unmatched and the ambiguous; map every value). ONLY when the owner asked for it in this conversation, with ownerWords (their own words): never on your own initiative, not even for a schema request you filed. Taking away what facts use is refused with the counts (facts are never deleted). settles: the schema request (FB-…) it answers. Each is a revision with Revert. The types: wiki_guide topic types. Cost: none (the wiki only).';

/** The owner's words, shortened for a revision's summary. */
const quoted = (w: string) => `“${w.length > 120 ? `${w.slice(0, 119)}…` : w}”`;

export function wikiTypeTool(_deps: ToolDeps, kit: Pick<FictionKit, 'write' | 'run'>): McpToolProvider {
  return defineTool({
    name: 'wiki_type',
    title: 'Change a type (only when the owner asks)',
    access: 'write',
    description: WIKI_TYPE_DESCRIPTION,
    inputSchema: z.object({
      change: typeOpSchema.describe(
        'The change: op add_type, add_field, change_field, remove_field, change_type or convert_field.',
      ),
      preview: z
        .literal(true)
        .optional()
        .describe('convert_field: list the values and the entities proposed for them; nothing changes.'),
      ownerWords: z
        .string()
        .min(1)
        .max(OWNER_WORDS_MAX)
        .optional()
        .describe('The owner’s own words in this conversation asking for this change (required).'),
      settles: z
        .string()
        .min(1)
        .max(12)
        .optional()
        .describe('The schema request (FB-…) this change answers: set fixed, linked to the revision.'),
      enrichAgain: z
        .literal(true)
        .optional()
        .describe(
          'Only when the owner asks for it: every finished page of the type is enriched again for this change. Otherwise a new field, new values, a reworded label or line, or a new stage makes no page due (the checklist’s own words still do); the next handout of a page names what is new.',
        ),
      revision: z.string().min(1).optional().describe('Add to this draft revision instead of applying now.'),
      summary: z.string().min(1).max(300).optional(),
      project: projectArg,
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: (a, ctx) =>
      kit.write(a, (c) => {
        if (a.enrichAgain && a.change.op === 'add_type')
          throw new WikiError(
            'INVALID',
            'enrichAgain is for a change to a type that has pages: a new type has none.',
          );
        // FB-145: kept with the change, so a rebuilt due index gives the same answer.
        const op =
          a.enrichAgain && a.change.op !== 'add_type' ? { ...a.change, enrichAgain: true } : a.change;
        if (a.preview) {
          if (op.op !== 'convert_field') throw new WikiError('INVALID', 'preview is for convert_field.');
          const p = c.svc.previewConvertField(c.slug, op.type, op.field, op.types);
          return {
            preview: p,
            next:
              p.unmatched.length || p.ambiguous.length
                ? 'Show the owner the unmatched and ambiguous values; map each (entity, or stub: a type) before converting.'
                : 'Every value has an entity proposed: convert with map (and ownerWords) once the owner agrees.',
          };
        }
        if (!a.ownerWords?.trim())
          throw new WikiError(
            'OWNER_WORDS_REQUIRED',
            'A type change is the owner’s to decide: make it only when the owner asks for it in this conversation, giving ownerWords (the owner’s own words asking for it). Never on your own initiative. Nothing was changed.',
          );
        if (a.settles && a.revision)
          throw new WikiError(
            'INVALID',
            'settles needs the change applied now: leave out revision, or settle the entry after the draft is applied (wiki_feedback status fixed, with the owner’s words).',
          );
        const log = a.settles ? new Feedback(c.svc, c.slug) : null;
        // Checked before anything is written, so a wrong entry changes nothing.
        if (log && a.settles) {
          const e = log.read(a.settles);
          if (e.kind !== 'schema request')
            throw new WikiError(
              'INVALID',
              `${e.entry} is a ${e.kind}, not a schema request: only a schema request is settled by a type change.`,
            );
        }
        const words = typeOpWords(op);
        const out = kit.run(c, ctx, [op], {
          revision: a.revision,
          summary:
            a.summary ??
            `Type change: ${words} (the owner asked: ${quoted(a.ownerWords.trim())})`.slice(0, 300),
        });
        // FB-145: say whether the change put any finished pages back in the enrichment queue (a draft: not yet).
        const enrichment =
          typeof out.revision === 'string'
            ? typeChangeDueWords(c.svc, c.svc.revisionOf(c.slug, out.revision).id)
            : '';
        const said = enrichment ? { ...out, enrichment } : out;
        if (log && a.settles && typeof out.revision === 'string') {
          const s = log.settle(a.settles, out.revision, stampOf(ctx), a.ownerWords.trim());
          return { ...said, settled: s };
        }
        return said;
      }),
  });
}
