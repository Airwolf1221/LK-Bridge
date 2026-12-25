/**
 * FB-146: the world both parts' tests share: a coronation dated a day too early, its own account and a passage on
 * Ilsa's page that keep the date, and a passage giving that date to another event (left out). Names are invented.
 */
import { describeDate } from '../../src/wiki/dates.js';
import type { WikiService } from '../../src/wiki/service.js';
import { day, WIKI } from './helpers.js';

export const Y = 1250918; // 4A 611
export const OWNER = { author: 'owner' };
export const AGENT = { author: 'mcp:agent' };

export const para = (...content: unknown[]) => ({ type: 'paragraph', content }) as never;
export const text = (t: string) => ({ type: 'text', text: t });
export const mention = (entity: string, words: string) => ({ type: 'mention', entity, words });

/** The date as the owner writes it (“Kumikas 20th, 4A 611”). */
export const written = (w: WikiService, d: ReturnType<typeof day>, slug = WIKI) =>
  describeDate(w.calendar(slug), d, () => '');

export function world(w: WikiService, slug = WIKI) {
  const OLD = day(Y, 'jan', 20);
  const NEW = day(Y, 'jan', 25);
  const old = written(w, OLD, slug);
  const r = w.edit(slug, OWNER, [
    { op: 'create_entity', ref: '$ilsa', type: 'character', name: 'Ilsa Varrow', firstLife: '$ilsa1' },
    { op: 'create_entity', ref: '$hall', type: 'place', name: 'Hall of Tenmoor' },
    { op: 'create_entity', ref: '$cor', type: 'event', name: 'The Coronation of Ilsa' },
    { op: 'set_fact', ref: '$date', subject: '$cor', property: 'date', value: { date: OLD } },
    { op: 'link', ref: '$at', from: '$cor', property: 'place', to: '$hall', role: 'day 1: the vigil' },
    { op: 'link', from: '$cor', property: 'participant', to: '$ilsa1', role: 'crowned' },
    { op: 'create_entity', ref: '$reh', type: 'event', name: 'The Rehearsal at Tenmoor' },
    { op: 'set_fact', subject: '$reh', property: 'date', value: { date: OLD } },
    // The event's own page.
    { op: 'create_document', ref: '$cdoc', entity: '$cor', name: 'The Coronation of Ilsa - Account' },
    { op: 'insert_block', ref: '$own', document: '$cdoc', content: para(text(`It took place on ${old}.`)) },
    // A passage on her page that mentions the event and keeps the old date.
    { op: 'create_document', ref: '$idoc', entity: '$ilsa', name: 'Ilsa Varrow - Character Core' },
    {
      op: 'insert_block',
      ref: '$hers',
      document: '$idoc',
      content: para(text('She was crowned at '), mention('$cor', 'her coronation'), text(` on ${old}.`)),
    },
    // A passage giving that date to another event it mentions: left out.
    { op: 'create_document', ref: '$hdoc', entity: '$hall', name: 'Hall of Tenmoor - Notes' },
    {
      op: 'insert_block',
      ref: '$other',
      document: '$hdoc',
      content: para(
        mention('$reh', 'The rehearsal'),
        text(` was held on ${old}, before `),
        mention('$cor', 'the coronation'),
        text('.'),
      ),
    },
  ]);
  return { refs: r.refs, OLD, NEW, old, newWords: written(w, NEW, slug) };
}
