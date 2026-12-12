/**
 * W2a (ADR 0105; design 5B): wiki content as annotated Markdown, for agents to read. The parser (Markdown back into
 * wiki operations) is W3's.
 *
 * - Each block is preceded by a quiet anchor, an HTML comment holding its uid (`<!-- b_… -->`): invisible when rendered,
 *   and the handle an edit names.
 * - A mention is `[[Entity name|words written]]` (`[[Entity name]]` when the words are the name): the entity it points
 *   to and the words the author wrote, which a rename never rewrites.
 * - A fact reference is `{{f_…|value}}`: the fact and its value as it stands.
 * - Marks: `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `<u>`, `<sub>`, `<sup>`; a link `[text](address)`.
 * - Containers a block sits in (its frames) are shown as a block quote prefix, with a callout's tone, an expand's title
 *   and a secret named once where the container begins; a layout column is announced by a comment.
 * - An image awaiting download says so in its anchor.
 */
import { imageUrlOf } from './images/store.js';
import type { BlockContent, Frame, Inline, ListContent } from './content.js';

export interface MarkdownContext {
  /** An entity's current name (for a mention's target). */
  entityName(uid: string): string;
  /** A fact's value in words (for a fact reference). */
  factText(uid: string): string;
}

const esc = (s: string) => s.replace(/([\\`*_[\]<>|~])/g, '\\$1');

function inlines(run: readonly Inline[], ctx: MarkdownContext): string {
  let out = '';
  for (const i of run) {
    if (i.type === 'break') out += '  \n';
    else if (i.type === 'mention') {
      const name = ctx.entityName(i.entity);
      out += i.words === name ? `[[${name}]]` : `[[${name}|${i.words}]]`;
    } else if (i.type === 'fact') out += `{{${i.fact}|${ctx.factText(i.fact)}}}`;
    else {
      const marks = new Set(i.marks ?? []);
      let t = marks.has('code') ? `\`${i.text.replace(/`/g, 'ˋ')}\`` : esc(i.text);
      if (marks.has('sub')) t = `<sub>${t}</sub>`;
      if (marks.has('sup')) t = `<sup>${t}</sup>`;
      if (marks.has('underline')) t = `<u>${t}</u>`;
      if (marks.has('strike')) t = `~~${t}~~`;
      if (marks.has('italic')) t = `*${t}*`;
      if (marks.has('bold')) t = `**${t}**`;
      if (i.href) t = `[${t}](${i.href})`;
      out += t;
    }
  }
  return out;
}

function list(l: ListContent, depth: number, ctx: MarkdownContext): string[] {
  const lines: string[] = [];
  const pad = '   '.repeat(depth);
  l.items.forEach((it, n) => {
    const bullet = l.ordered ? `${(l.start ?? 1) + n}.` : '-';
    const box = l.task ? (it.checked ? '[x] ' : '[ ] ') : '';
    const text = inlines(it.content, ctx).replace(/ {2}\n/g, `  \n${pad}   `);
    lines.push(`${pad}${bullet} ${box}${text}`);
    for (const c of it.children ?? []) lines.push(...list(c, depth + 1, ctx));
  });
  return lines;
}

type TableContent = Extract<BlockContent, { type: 'table' }>;

/**
 * A table's Markdown lines: its head (the header row, or an empty one), the separator, and each body row. W2a.1: so a
 * large table can be served by ranges of rows, each range under the same head.
 */
export function tableLines(
  c: TableContent,
  ctx: MarkdownContext,
): { head: string; sep: string; rows: string[] } {
  const width = Math.max(1, ...c.rows.map((r) => r.length));
  const cell = (r: readonly Inline[]) => inlines(r, ctx).replace(/ {2}\n/g, '<br>');
  const row = (r: readonly (readonly Inline[])[]) =>
    `| ${Array.from({ length: width }, (_, i) => (r[i] ? cell(r[i]) : '')).join(' | ')} |`;
  const sep = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`;
  if (c.headerRow) return { head: row(c.rows[0] ?? []), sep, rows: c.rows.slice(1).map(row) };
  return { head: `| ${Array.from({ length: width }, () => ' ').join(' | ')} |`, sep, rows: c.rows.map(row) };
}

/** One block's Markdown body (no anchor, no frames). */
export function blockBody(c: BlockContent, ctx: MarkdownContext): string {
  switch (c.type) {
    case 'paragraph':
      return inlines(c.content, ctx);
    case 'heading':
      return `${'#'.repeat(c.level)} ${inlines(c.content, ctx)}`;
    case 'quote':
      return `> ${inlines(c.content, ctx)}`;
    case 'list':
      return list(c, 0, ctx).join('\n');
    case 'table': {
      const t = tableLines(c, ctx);
      return [t.head, t.sep, ...t.rows].join('\n');
    }
    case 'code': {
      const fence = c.text.includes('```') ? '~~~~' : '```';
      return `${fence}${c.language ?? ''}\n${c.text}\n${fence}`;
    }
    case 'rule':
      return '---';
    case 'image':
      return `![${esc(c.alt ?? '')}](${c.file ? imageUrlOf(c.file) : (c.source ?? '')}${c.title ? ` "${c.title.replace(/"/g, '\\"')}"` : ''})`;
  }
}

const frameOpen = (f: Frame): string | null => {
  switch (f.kind) {
    case 'callout':
      return `[!${(f.tone ?? 'note').toUpperCase()}]`;
    case 'expand':
      return `**▸ ${esc(f.title ?? '')}**`;
    case 'secret':
      return '**Secret**';
    default:
      return null;
  }
};

/**
 * Blocks as annotated Markdown: each block's anchor, its containers opened where they begin, its body. `previous` is
 * the frames of the block before (so a container continued across a page boundary is not announced twice).
 */
export function blocksToMarkdown(
  blocks: readonly { uid: string; content: BlockContent }[],
  ctx: MarkdownContext,
  previous: readonly Frame[] = [],
): string {
  const out: string[] = [];
  let prev = previous;
  for (const b of blocks) {
    const frames = b.content.frames ?? [];
    let shared = 0;
    while (shared < frames.length && shared < prev.length && frames[shared]!.key === prev[shared]!.key)
      shared++;
    const quoteDepth = frames.filter((f) => f.kind !== 'column').length;
    const prefix = '> '.repeat(quoteDepth);
    const opened: string[] = [];
    let depth = 0;
    frames.forEach((f, i) => {
      if (f.kind !== 'column') depth++;
      if (i < shared) return;
      if (f.kind === 'column')
        opened.push(`<!-- column ${(f.column ?? 0) + 1} of layout ${f.layout ?? f.key} -->`);
      else {
        const head = frameOpen(f);
        if (head) opened.push(`${'> '.repeat(depth)}${head}`);
      }
    });
    const state =
      b.content.type === 'image' && b.content.state === 'awaiting_download'
        ? ' image awaiting download'
        : b.content.type === 'list' && b.content.collection
          ? ` converted from a collection${b.content.collection.title ? ` “${b.content.collection.title.replace(/--/g, '—')}”` : ''}`
          : '';
    const body = blockBody(b.content, ctx)
      .split('\n')
      .map((l) => `${prefix}${l}`)
      .join('\n');
    out.push([...opened, `<!-- ${b.uid}${state} -->`, body].join('\n'));
    prev = frames;
  }
  return out.join('\n\n');
}
