/**
 * W4c.4 (ADR 0125): the section a clicked passage opens. Kept apart from the editor (which loads only when the owner
 * starts editing) so the reader can find a section in the page it draws, and free of React so it is tested on its own.
 */
import type { BlockContent } from '../../../src/wiki/content';

/**
 * W4c.4 (ADR 0125): the section a clicked passage opens. Its passages, its first (`start`) and its neighbours as it was
 * opened: `after`, the passage before it, and `before`, the one after it (null at the document's start or end).
 */
export interface SectionInfo {
  start: string;
  uids: string[];
  after: string | null;
  before: string | null;
}

/** A passage as the section rule sees it: its uid, and its level when it is a heading. */
export interface Passage {
  uid: string;
  level: number | null;
}

/**
 * The deepest heading section the clicked passage sits in: from its heading to the next heading of the same or a
 * higher level (so its subsections come with it). A heading clicked opens its own section. Before the first heading,
 * or in a document without headings, it is the clicked passage alone. Null when the passage is not in the document.
 */
export function sectionOf(passages: readonly Passage[], clicked: string): SectionInfo | null {
  const i = passages.findIndex((p) => p.uid === clicked);
  if (i < 0) return null;
  let h = -1;
  for (let k = i; k >= 0; k--)
    if (passages[k]!.level !== null) {
      h = k;
      break;
    }
  let from = i;
  let to = i;
  if (h >= 0) {
    const level = passages[h]!.level!;
    from = h;
    to = passages.length - 1;
    for (let k = h + 1; k < passages.length; k++)
      if (passages[k]!.level !== null && passages[k]!.level! <= level) {
        to = k - 1;
        break;
      }
  }
  return {
    start: passages[from]!.uid,
    uids: passages.slice(from, to + 1).map((p) => p.uid),
    after: from > 0 ? passages[from - 1]!.uid : null,
    before: to < passages.length - 1 ? passages[to + 1]!.uid : null,
  };
}

/** The passages of a document as the editor opens it, for `sectionOf`. */
export function passagesOf(blocks: readonly { uid: string; content: BlockContent }[]): Passage[] {
  return blocks.map((b) => ({ uid: b.uid, level: b.content.type === 'heading' ? b.content.level : null }));
}

/** The passages of a document as the reader draws it (every element with a block's id, in order), for `sectionOf`. */
export function passagesInPage(root: ParentNode): Passage[] {
  return [...root.querySelectorAll<HTMLElement>('[id^="b_"]')].map((el) => {
    const m = /^H([1-6])$/.exec(el.tagName);
    return { uid: el.id, level: m ? Number(m[1]) : null };
  });
}
