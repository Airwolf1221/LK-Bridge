/**
 * WRITE-6 (issue #304): an agent's edit that swaps a heading for a paragraph, or a paragraph for a heading, by mistake.
 *
 * An agent sometimes sends its text under the anchor one passage out: a paragraph over the heading above it (the
 * heading is lost, the paragraph meant to change still says its old words), or a heading over the paragraph below it
 * (the paragraph's words are lost). An edit that turns a heading into something else, or something else into a
 * heading, is refused when its words change too; the same words in a new style (a bold line made a heading) are not.
 * `allowTypeChange: true` lets it through. Only agents' edits are checked (the MCP write tools), when the edit is made
 * or added to a draft: never the owner's editor, a revert, a start-up pass or a chapter saved with the fiction tools.
 */
import { plainText, type BlockContent } from './content.js';

/** A passage of the document, as the draft has it so far. */
export interface Passage {
  readonly uid: string;
  readonly content: BlockContent;
}

/** The words of a passage, ignoring case, spacing, punctuation, emphasis and links (a mention's words count). */
export function plainWords(c: BlockContent): string {
  return plainText(c)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Whether replacing `was` with `now` turns a heading into something else, or something else into a heading. */
export function crossesHeading(was: BlockContent, now: BlockContent): boolean {
  return (was.type === 'heading') !== (now.type === 'heading') && plainWords(was) !== plainWords(now);
}

const KIND: Record<BlockContent['type'], string> = {
  paragraph: 'a paragraph',
  heading: 'a heading',
  quote: 'a quote',
  list: 'a list',
  table: 'a table',
  code: 'a code block',
  rule: 'a rule',
  image: 'an image',
  timeline: 'a timeline',
  map: 'a map',
};

/** A passage's opening words, in quotation marks (at most six words; “…” when there are more). */
export function openingWords(c: BlockContent): string {
  const words = plainText(c).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return '(no words)';
  return `“${words.slice(0, 6).join(' ')}${words.length > 6 ? '…' : ''}”`;
}

/**
 * The refusal's sentence for one passage: what it is, what would have replaced it, and its likely intended neighbour
 * (text sent for a heading: the passage after it; a heading sent for a passage: the heading before it, if the passage
 * directly before is one).
 */
export function typeChangeWords(
  was: Passage,
  now: BlockContent,
  before: Passage | null,
  after: Passage | null,
): string {
  if (was.content.type === 'heading') {
    const near = after
      ? ` Did you mean the passage below it, ${after.uid} (${openingWords(after.content)})? Send it under that anchor.`
      : '';
    return `${was.uid} is the heading ${openingWords(was.content)}, and this edit would replace it with ${KIND[now.type]} (${openingWords(now)}).${near}`;
  }
  const near =
    before && before.content.type === 'heading'
      ? ` Did you mean the heading above it, ${before.uid} (${openingWords(before.content)})? Send it under that anchor.`
      : '';
  return `${was.uid} is ${KIND[was.content.type]} (${openingWords(was.content)}), and this edit would replace it with the heading ${openingWords(now)}.${near}`;
}

/** The whole refusal, naming every passage at once. */
export function typeChangeRefusal(sentences: readonly string[], ending: string): string {
  return `${sentences.join(' ')} ${ending} If you do mean to change ${sentences.length === 1 ? 'it' : 'them'} between heading and passage, send the edit again with allowTypeChange: true.`;
}
