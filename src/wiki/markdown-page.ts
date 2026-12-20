import type { BlockContent, Frame } from './content.js';
import { blockMarkdown, blocksToMarkdown, tableLines, type MarkdownContext } from './markdown.js';

type Block = { uid: string; content: BlockContent };

/** A page for wiki_read or a sweep. Count rendered anchors, escapes and separators.
 * The slice can be a section. Continuations point into the complete document. */
export function markdownPage(
  ctx: MarkdownContext,
  all: readonly Block[],
  limit: number,
  blocks: readonly Block[] = all,
  previous: readonly Frame[] = [],
  at: { row?: number; char?: number } = {},
) {
  const parts: string[] = [];
  let used = 0;
  let prev = previous;
  let n = 0;
  let part: ReturnType<typeof partOf> | null = null;
  for (; n < blocks.length; n++) {
    const b = blocks[n]!;
    const continuing = n === 0 && (at.row !== undefined || at.char !== undefined);
    const md = continuing ? undefined : blocksToMarkdown([b], ctx, prev);
    if (md === undefined || md.length > limit) {
      // W2a.1: one block longer than a page (the real data has a 203,688-character table) is never served whole:
      // a table by ranges of rows under its head, anything else by ranges of characters, each with where to read on.
      if (n > 0) break;
      part = partOf(b, ctx, prev, limit, at, md);
      parts.push(part.markdown);
      if (part.next === null) n++;
      break;
    }
    if (used + md.length + 2 > limit && n > 0) break;
    parts.push(md);
    used += md.length + 2;
    prev = b.content.frames ?? [];
  }
  // The block after the last one shown, in the whole document (a block or section read says where it continues).
  const first = blocks[0] ? all.findIndex((b) => b.uid === blocks[0]!.uid) : -1;
  const next = part?.next ? all[first] : first >= 0 ? all[first + n] : undefined;
  return {
    blocks: n,
    totalBlocks: all.length,
    markdown: parts.join('\n\n'),
    ...(part?.rows ? { rows: part.rows } : {}),
    ...(next ? { nextBlock: next.uid } : {}),
    ...(part?.next && 'row' in part.next ? { nextRow: part.next.row } : {}),
    ...(part?.next && 'char' in part.next ? { nextChar: part.next.char } : {}),
  };
}

/**
 * Part of one block: a table's rows from `at.row` (its head repeated) as many as fit, or another block's Markdown from
 * `at.char`; `next` says where the block continues (null: this part ends it).
 */
function partOf(
  b: { uid: string; content: BlockContent },
  ctx: MarkdownContext,
  prev: readonly Frame[],
  limit: number,
  at: { row?: number; char?: number },
  rendered?: string,
): {
  markdown: string;
  rows?: { from: number; to: number; total: number };
  next: { row: number } | { char: number } | null;
} {
  const c = b.content;
  if (c.type === 'table' && at.char === undefined) {
    const lines = tableLines(c, ctx);
    const total = lines.rows.length;
    const from = Math.min(Math.max(0, at.row ?? 0), total);
    const quote = (c.frames ?? []).filter((f) => f.kind !== 'column').length * 2;
    // The anchor, the head and the separator, and room for the anchor's note.
    let size = 80 + lines.head.length + lines.sep.length + 2 * (quote + 1);
    let to = from;
    while (to < total && size + lines.rows[to]!.length + quote + 1 <= limit)
      size += lines.rows[to++]!.length + quote + 1;
    if (to === from && from < total) to = from + 1; // one row longer than a page: try it alone, then page by character
    const body = c.headerRow ? [c.rows[0]!, ...c.rows.slice(1 + from, 1 + to)] : c.rows.slice(from, to);
    const markdown = blockMarkdown(
      { uid: b.uid, content: { ...c, rows: body } },
      ctx,
      prev,
      `rows ${from + 1}–${to} of ${total}`,
    ).markdown;
    if (markdown.length <= limit)
      return { markdown, rows: { from: from + 1, to, total }, next: to < total ? { row: to } : null };
    // One row (or its header/anchor) cannot fit. Switch to character offsets
    // in the original block, skipping rows already delivered on earlier pages.
    // Each data row occupies one line, even with line breaks in cells (<br>).
    if (from > 0) {
      const whole = blocksToMarkdown([b], ctx, prev);
      const rest = whole
        .split('\n')
        .slice(from - total)
        .join('\n');
      return characters(b.uid, whole, whole.length - rest.length, limit);
    }
  }
  return characters(b.uid, rendered ?? blocksToMarkdown([b], ctx, prev), at.char ?? 0, limit);
}

function characters(uid: string, whole: string, offset: number, limit: number) {
  const from = Math.min(Math.max(0, offset), whole.length);
  const head = from > 0 ? `<!-- ${uid} continued from character ${from} of ${whole.length} -->\n` : '';
  const note = (n: number) => `\n<!-- ${uid} continues at character ${n} of ${whole.length} -->`;
  let to = Math.min(whole.length, from + limit - head.length - note(whole.length).length);
  if (to < whole.length && /[\uD800-\uDBFF]/.test(whole[to - 1]!)) to--;
  const tail = to < whole.length ? note(to) : '';
  return {
    markdown: `${head}${whole.slice(from, to)}${tail}`,
    next: to < whole.length ? { char: to } : null,
  };
}
