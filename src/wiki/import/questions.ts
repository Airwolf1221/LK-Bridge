/**
 * W2b (ADR 0108, amendment D): a page's "Unresolved Material" section as open-question records (design topic 3A). Each
 * item of the section (each top-level list item, or each paragraph where the section has no list) is one question on
 * the page's entity, worded exactly as written, with no fact link yet (enrichment attaches the facts it concerns).
 */
import type { BlockContent, Inline, ListItem } from '../content.js';

const runText = (run: readonly Inline[]): string =>
  run
    .map((i) =>
      i.type === 'text' ? i.text : i.type === 'mention' ? i.words : i.type === 'break' ? '\n' : '',
    )
    .join('');

/** A list item's words: its own, then its nested items' on lines of their own (as written). */
function itemText(it: ListItem): string {
  const own = runText(it.content).trim();
  const kids = (it.children ?? []).flatMap((l) => l.items.map(itemText)).filter((x) => x !== '');
  return [own, ...kids].filter((x) => x !== '').join('\n');
}

const HEADING = /^unresolved material\b/i;

/** The section's items, in order (empty when the document has no such section). */
export function unresolvedItems(blocks: readonly BlockContent[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const h = blocks[i]!;
    if (h.type !== 'heading' || !HEADING.test(runText(h.content).trim())) continue;
    const section: BlockContent[] = [];
    for (let j = i + 1; j < blocks.length; j++) {
      const b = blocks[j]!;
      if (b.type === 'heading' && b.level <= h.level) break;
      section.push(b);
    }
    const lists = section.filter((b) => b.type === 'list');
    if (lists.length)
      for (const l of lists)
        for (const it of l.type === 'list' ? l.items : []) {
          const t = itemText(it);
          if (t) out.push(t);
        }
    else
      for (const b of section)
        if (b.type === 'paragraph') {
          const t = runText(b.content).trim();
          if (t) out.push(t);
        }
  }
  return out;
}
