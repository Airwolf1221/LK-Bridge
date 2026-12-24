/**
 * W2a, W3a (ADR 0105, ADR 0113; design 5B): wiki content as annotated Markdown, for agents to read and to send back.
 * The parser (`mdparse.ts`, `annotated.ts`, `edit.ts`) reads it back; the two are lossless both ways, and the writer
 * checks it: every block it writes is read back before it is returned, and where plain Markdown would read differently
 * it writes the marks as HTML tags, then adds the block's shape to its anchor. A block that still would not read back
 * the same is reported (`exact: false`; `npm run wiki:roundtrip` lists them).
 *
 * - Each block is preceded by a quiet anchor, an HTML comment holding its uid (`<!-- b_… -->`): invisible when rendered,
 *   and the handle an edit names. What the Markdown cannot say (the containers a block sits in, an image's stored file,
 *   a collection's title, an empty paragraph, and where needed the block's whole shape) is JSON at the anchor's end.
 * - A mention is `[[target|words written]]` (`[[target]]` when the words are the target): the target is the entity's
 *   name when that name finds it alone, else its uid; `|follow` or `|fixed` after the words is its follow switch.
 * - A fact reference is `{{f_…|value}}`: the fact and its value as it stands (the value is ignored when read back).
 * - Marks: `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `<u>`, `<sub>`, `<sup>`; a link `[text](address)`.
 *   Characters that would read as Markdown are escaped with a backslash; spaces where Markdown would drop them, and line
 *   ends inside text, are written as character references (`&#32;`, `&#10;`).
 * - Containers a block sits in are shown as a block quote prefix, with a callout's tone, an expand's title and a secret
 *   named once where the container begins; a layout column is announced by a comment.
 */
import { imageUrlOf } from './images/store.js';
import {
  MARKS,
  mapReferences,
  mapTimeline,
  normalContent,
  shapeOf,
  type BlockContent,
  type Frame,
  type Inline,
  type ListContent,
  type Mark,
} from './content.js';
import { anchoredContent, quoteDepth, sameContent, segments, segmentLeaves } from './annotated.js';
import { attrsJson, type Attrs } from './mdparse.js';
import type { DateSpec } from './dates.js';
import { laneParam, type LaneSpec } from './timeline-lanes.js';

export interface MarkdownContext {
  /** An entity's current name (for a mention's target). */
  entityName(uid: string): string;
  /** A fact's value in words (for a fact reference). */
  factText(uid: string): string;
  /**
   * W3a: what a mention's target is written as: the entity's name when that name finds it alone (the default when this
   * is absent), else its uid, so the Markdown always reads back to the same entity.
   */
  mentionTarget?(uid: string): string;
  /**
   * W5b.2 (ADR 0141): a calendar date in words (a timeline block's range), and words read back as a date (throws a
   * WikiError when they are not one). Without them a timeline block's range is written as its stored dates.
   */
  dateText?(d: DateSpec): string;
  readDate?(written: string): DateSpec;
  /**
   * WRITE-1 (ADR 0164): the moment of an agent's read (the wiki's application sequence), written after each anchor's
   * uid (`<!-- b_… @48213 -->`), so an edit sent back is compared with what was read. Only `wiki_read` (and a conflict
   * showing a passage as it now stands) sets it: never stored text, exports, search or the reader's Markdown.
   */
  readMark?: number;
}

type Mode = 'para' | 'heading' | 'cell' | 'item';

const ENTITY_LIKE = /^&(?:#|[a-zA-Z]+;)/;

/** Escapes inside `[[…]]` and `{{…}}`. */
const escInner = (s: string) =>
  s
    .replace(/[\\|[\]{}]/g, '\\$&')
    .replace(/&(?=#|[a-zA-Z]+;)/g, '&amp;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;');

const wsEntity = (c: string) => `&#${c.codePointAt(0)};`;

/** Plain text, escaped. `lead`/`trail`: its spaces at that end are written as references; `lineStart`: it begins a line. */
function escText(s: string, o: { lead: boolean; trail: boolean; lineStart: boolean }): string {
  let head = '';
  let body = s;
  let tail = '';
  if (o.lead) {
    const m = /^[ \t]+/.exec(body);
    if (m) {
      head = [...m[0]].map(wsEntity).join('');
      body = body.slice(m[0].length);
    }
  }
  if (o.trail) {
    const m = /[ \t]+$/.exec(body);
    if (m) {
      tail = [...m[0]].map(wsEntity).join('');
      body = body.slice(0, body.length - m[0].length);
    }
  }
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if ('\\`*_[]<>|~'.includes(c)) out += `\\${c}`;
    else if (c === '{' && body[i + 1] === '{') out += '\\{';
    else if (c === '&' && ENTITY_LIKE.test(body.slice(i))) out += '\\&';
    else if (c === '\n') out += '&#10;';
    else if (c === '\r') out += '&#13;';
    else out += c;
  }
  if (o.lineStart && head === '' && out !== '') {
    // What would begin another block at the start of a line.
    if (/^[#+\-=]/.test(out) || out.startsWith('::')) out = `\\${out}`;
    else {
      const d = /^(\d{1,9})([.)])/.exec(out);
      if (d) out = `${d[1]}\\${d[2]}${out.slice(d[0].length)}`;
    }
  }
  return head + out + tail;
}

/** A code span (or `<code>` where a span cannot say it). */
function codeSpan(s: string, o: { cell: boolean; lineStart: boolean; html: boolean }): string {
  const enc = (x: string) =>
    x
      .replace(/&(?=#|[a-zA-Z]+;)/g, '&amp;')
      .replace(/\n/g, '&#10;')
      .replace(/\r/g, '&#13;')
      .replace(/\|/g, o.cell ? '&#124;' : '|');
  const longest = Math.max(0, ...(s.match(/`+/g) ?? []).map((r) => r.length));
  if (o.html || (o.lineStart && longest + 1 >= 3))
    return `<code>${enc(s)
      .replace(/&(?!amp;|#10;|#13;|#124;)/g, '&amp;')
      .replace(/</g, '&lt;')}</code>`;
  const fence = '`'.repeat(longest + 1);
  const pad = /^[ `]|[ `]$/.test(s) && s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '') !== '' ? ' ' : '';
  return `${fence}${pad}${enc(s)}${pad}${fence}`;
}

const DELIM: Partial<Record<Mark, string>> = { bold: '**', italic: '*', strike: '~~' };
const TAG: Record<Exclude<Mark, 'code'>, string> = {
  bold: 'b',
  italic: 'i',
  strike: 's',
  underline: 'u',
  sub: 'sub',
  sup: 'sup',
};

type Opened = { m: Exclude<Mark, 'code'> } | { m: 'link'; href: string };
type Piece =
  | { k: 'open' | 'close'; o: Opened }
  | { k: 'text'; s: string; code: boolean }
  | { k: 'raw'; s: string; br?: boolean; next?: Inline | undefined };

/** A link's destination. */
function dest(href: string): string {
  const enc = href.replace(/&(?=#|[a-zA-Z]+;)/g, '&amp;').replace(/\n/g, '&#10;');
  if (href === '' || /[ \t\r\n()<>]/.test(href)) return `<${enc.replace(/[\\<>]/g, '\\$&')}>`;
  return enc.replace(/\\/g, '\\\\');
}

/** A run of inlines as Markdown. `brk`: what a line break becomes; `html`: marks as HTML tags. */
function runMd(run: readonly Inline[], ctx: MarkdownContext, mode: Mode, brk: string, html: boolean): string {
  const pieces: Piece[] = [];
  const stack: Opened[] = [];
  const same = (a: Opened, b: Opened) =>
    a.m === b.m && (a.m !== 'link' || (b.m === 'link' && a.href === b.href));
  const closeTo = (n: number) => {
    while (stack.length > n) pieces.push({ k: 'close', o: stack.pop()! });
  };
  const closeLink = () => {
    const i = stack.findIndex((o) => o.m === 'link');
    if (i >= 0) closeTo(i);
  };
  /** The marks an inline carries (a mention's too: W4h, ADR 0147). */
  const marksOf = (x: Inline): readonly Mark[] =>
    x.type === 'text' ? (x.marks ?? []) : x.type === 'mention' ? (x.marks ?? []) : [];
  /** Opens and closes marks so that exactly `want` stand open (a link outermost). */
  const openMarks = (idx: number, marks: readonly Mark[], href: string | undefined) => {
    const plain = marks.filter((m): m is Exclude<Mark, 'code'> => m !== 'code');
    // How long each mark lasts from here (marks that last longer open first, so fewer are closed and reopened).
    const lasts = (m: Mark) => {
      let n = 0;
      for (let j = idx; j < run.length; j++) {
        const x = run[j]!;
        if (x.type === 'fact') continue;
        if (!marksOf(x).includes(m)) break;
        n++;
      }
      return n;
    };
    const want: Opened[] = [
      ...(href ? [{ m: 'link' as const, href }] : []),
      ...[...new Set(plain)]
        .sort((a, b) => lasts(b) - lasts(a) || MARKS.indexOf(a) - MARKS.indexOf(b))
        .map((m) => ({ m })),
    ];
    let keep = 0;
    while (keep < stack.length && want.some((w) => same(w, stack[keep]!))) keep++;
    // A link always sits outermost: a mark kept open outside a new link is closed first.
    if (href && keep > 0 && stack[0]!.m !== 'link') keep = 0;
    closeTo(keep);
    for (const w of want)
      if (!stack.some((s) => same(s, w))) {
        pieces.push({ k: 'open', o: w });
        stack.push(w);
      }
  };
  run.forEach((i, idx) => {
    if (i.type === 'text') {
      openMarks(idx, i.marks ?? [], i.href);
      pieces.push({ k: 'text', s: i.text, code: (i.marks ?? []).includes('code') });
      return;
    }
    // A break closes every mark (a closer at the start of the next line would not close); a mention closes a link
    // and stands inside the marks it carries (W4h, ADR 0147: “**[[Mehrana al-Azraq]]**”).
    if (i.type === 'break') closeTo(0);
    else if (i.type === 'mention') openMarks(idx, i.marks ?? [], undefined);
    else closeLink();
    if (i.type === 'break') pieces.push({ k: 'raw', s: brk, br: true, next: run[idx + 1] });
    else if (i.type === 'mention') {
      const target = ctx.mentionTarget ? ctx.mentionTarget(i.entity) : ctx.entityName(i.entity);
      const flag = i.follow === true ? '|follow' : i.follow === false ? '|fixed' : '';
      pieces.push({
        k: 'raw',
        s:
          i.words === target && flag === ''
            ? `[[${escInner(target)}]]`
            : `[[${escInner(target)}|${escInner(i.words)}${flag}]]`,
      });
    } else pieces.push({ k: 'raw', s: `{{${i.fact}|${escInner(ctx.factText(i.fact))}}}` });
  });
  closeTo(0);
  let out = '';
  let lineStart = true;
  pieces.forEach((p, n) => {
    if (p.k === 'raw') {
      // A line break written as a line end only between words on both sides; else `<br>`, which cannot be lost.
      const asBr = p.br === true && (lineStart || p.next === undefined || p.next.type === 'break');
      out += asBr ? '<br>' : p.s;
      lineStart = p.br === true && !asBr && mode !== 'cell' && mode !== 'heading';
      return;
    }
    if (p.k === 'open' || p.k === 'close') {
      if (p.o.m === 'link') out += p.k === 'open' ? '[' : `](${dest(p.o.href)})`;
      else if (!html && DELIM[p.o.m]) out += DELIM[p.o.m]!;
      else out += p.k === 'open' ? `<${TAG[p.o.m]}>` : `</${TAG[p.o.m]}>`;
      lineStart = false;
      return;
    }
    const t = p as Extract<Piece, { k: 'text' }>;
    const prev = pieces[n - 1];
    const next = pieces[n + 1];
    const endsLine = next === undefined || (next.k === 'raw' && next.br === true);
    if (t.code) out += codeSpan(t.s, { cell: mode === 'cell', lineStart, html });
    else
      out += escText(t.s, {
        lead: lineStart || prev?.k === 'open' || prev?.k === 'close',
        trail: endsLine || next?.k === 'close' || next?.k === 'open',
        lineStart,
      });
    lineStart = false;
  });
  return out;
}

function listLines(l: ListContent, pad: string, ctx: MarkdownContext, html: boolean): string[] {
  const lines: string[] = [];
  l.items.forEach((it, n) => {
    const bullet = l.ordered ? `${(l.start ?? 1) + n}.` : '-';
    const box = l.task ? (it.checked ? '[x] ' : '[ ] ') : '';
    const text = runMd(it.content, ctx, 'item', `  \n${pad}   `, html);
    lines.push(`${pad}${bullet} ${box}${text}`.replace(/[ \t]+$/, ''));
    for (const c of it.children ?? []) lines.push(...listLines(c, `${pad}   `, ctx, html));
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
  html = false,
): { head: string; sep: string; rows: string[] } {
  const width = Math.max(1, ...c.rows.map((r) => r.length));
  const cell = (r: readonly Inline[]) => runMd(r, ctx, 'cell', '<br>', html);
  const row = (r: readonly (readonly Inline[])[]) =>
    `|${Array.from({ length: width }, (_, i) => {
      const t = r[i] ? cell(r[i]) : '';
      return t === '' ? ' ' : ` ${t} `;
    }).join('|')}|`;
  const sep = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`;
  if (c.headerRow) return { head: row(c.rows[0] ?? []), sep, rows: c.rows.slice(1).map(row) };
  return { head: `|${' |'.repeat(width)}`, sep, rows: c.rows.map(row) };
}

/** One block's Markdown body (no anchor, no frames). */
export function blockBody(c: BlockContent, ctx: MarkdownContext, html = false): string {
  switch (c.type) {
    case 'paragraph':
      return runMd(c.content, ctx, 'para', '  \n', html);
    case 'heading': {
      const t = runMd(c.content, ctx, 'heading', '<br>', html);
      return t === '' ? '#'.repeat(c.level) : `${'#'.repeat(c.level)} ${t}`;
    }
    case 'quote':
      if (c.content.length === 0) return '';
      return runMd(c.content, ctx, 'para', '  \n', html)
        .split('\n')
        .map((l) => (l === '' ? '>' : `> ${l}`))
        .join('\n');
    case 'list':
      return listLines(c, '', ctx, html).join('\n');
    case 'table': {
      const t = tableLines(c, ctx, html);
      return [t.head, t.sep, ...t.rows].join('\n');
    }
    case 'code': {
      const lang = c.language ?? '';
      const ch = lang.includes('`') ? '~' : '`';
      const longest = Math.max(0, ...(c.text.match(ch === '`' ? /`+/g : /~+/g) ?? []).map((r) => r.length));
      const fence = ch.repeat(Math.max(3, longest + 1));
      return `${fence}${lang}\n${c.text}\n${fence}`;
    }
    case 'rule':
      return '---';
    case 'image': {
      const url = c.file ? imageUrlOf(c.file) : (c.source ?? '');
      const alt = (c.alt ?? '')
        .replace(/[\\[\]]/g, '\\$&')
        .replace(/&(?=#|[a-zA-Z]+;)/g, '&amp;')
        .replace(/\n/g, '&#10;');
      const title =
        c.title !== undefined
          ? ` "${c.title
              .replace(/["\\]/g, '\\$&')
              .replace(/&(?=#|[a-zA-Z]+;)/g, '&amp;')
              .replace(/\n/g, '&#10;')}"`
          : '';
      return `![${alt}](${dest(url)}${title})`;
    }
    case 'timeline':
      return timelineLine(c, ctx);
    case 'map':
      return mapLine(c);
  }
}

/**
 * W5b.2 (ADR 0141): a timeline block, on a line of its own: `::timeline` and its JSON (`timeline`, a saved timeline's
 * uid; or `lanes`, each as a page address writes it, an entity by its name when that finds it alone, with `from` and
 * `to` as dates in words; and `caption`).
 */
function timelineLine(c: Extract<BlockContent, { type: 'timeline' }>, ctx: MarkdownContext): string {
  const o: Record<string, unknown> = {};
  if (c.timeline !== undefined) o.timeline = c.timeline;
  if (c.lanes) {
    const target = (uid: string) => {
      if (uid.startsWith('$')) return uid;
      const t = ctx.mentionTarget ? ctx.mentionTarget(uid) : ctx.entityName(uid);
      return /[~\n]/.test(t) || t.trim() !== t || t === '' ? uid : t;
    };
    o.lanes = c.lanes.map((l) =>
      laneParam(l.kind === 'entity' ? { ...l, entity: target(l.entity) } : (l as LaneSpec)),
    );
  }
  const date = (d: DateSpec | string) => (typeof d === 'string' || !ctx.dateText ? d : ctx.dateText(d));
  if (c.from !== undefined) o.from = date(c.from);
  if (c.to !== undefined) o.to = date(c.to);
  if (c.caption !== undefined) o.caption = c.caption;
  return `::timeline ${JSON.stringify(o)}`;
}

/**
 * W5c.2 (ADR 0143): a map block, on a line of its own, as the timeline block is written: `::map` and its JSON (`map`, the
 * map's uid; optionally `caption`, `date` in words, `centre` [x, y], `zoom` and `layers`). Read back by `mdparse.ts`.
 */
export function mapLine(c: Extract<BlockContent, { type: 'map' }>): string {
  const o: Record<string, unknown> = { map: c.map };
  if (c.caption !== undefined) o.caption = c.caption;
  if (c.date !== undefined) o.date = c.date;
  if (c.centre !== undefined) o.centre = c.centre;
  if (c.zoom !== undefined) o.zoom = c.zoom;
  if (c.layers !== undefined) o.layers = c.layers;
  return `::map ${JSON.stringify(o)}`;
}

const frameOpen = (f: Frame): string | null => {
  switch (f.kind) {
    case 'callout':
      return `[!${(f.tone ?? 'note').toUpperCase()}]`;
    case 'expand':
      return `**▸ ${escText(f.title ?? '', { lead: true, trail: true, lineStart: false })}**`;
    case 'secret':
      return '**Secret**';
    default:
      return null;
  }
};

/** What the anchor must carry beyond the Markdown, before any shape. */
function baseAttrs(c: BlockContent): Attrs {
  const a: { -readonly [K in keyof Attrs]: Attrs[K] } = {};
  if (c.frames?.length) a.frames = c.frames;
  if (c.type === 'image') {
    const img: NonNullable<Attrs['img']> = { state: c.state };
    if (c.file !== undefined) img.file = c.file;
    if (c.image !== undefined) img.image = c.image;
    if (c.source !== undefined) img.source = c.source;
    if (c.asset !== undefined) img.asset = c.asset;
    if (c.width !== undefined) img.width = c.width;
    a.img = img;
  }
  if (c.type === 'list' && c.collection) a.collection = c.collection;
  return a;
}

const prefixed = (body: string, depth: number) =>
  depth === 0
    ? body
    : body
        .split('\n')
        .map((l) => `${'> '.repeat(depth)}${l}`)
        .join('\n');

/** Reads a written block back, as the parser does (its mentions resolved by the targets the writer used). */
function readBack(
  md: string,
  targets: Map<string, string>,
  dates: Map<string, DateSpec> = new Map(),
): BlockContent | null {
  try {
    const segs = segments(md);
    const seg = segs.find((s) => s.anchor !== null);
    if (!seg) return null;
    const leaves = segmentLeaves(seg);
    const attrs = seg.anchor!.attrs;
    const frames =
      attrs?.frames ?? (attrs?.shape ? (JSON.parse(attrs.shape) as { frames?: Frame[] }).frames : undefined);
    const depth = quoteDepth(frames);
    if (attrs?.empty ? leaves.length !== 0 : leaves.length !== 1) return null;
    const c = anchoredContent(attrs?.empty ? null : leaves[0]!, attrs, depth);
    return mapTimeline(
      mapReferences(
        c,
        (t) => targets.get(t) ?? t,
        (f) => f,
      ),
      (t) => targets.get(t) ?? t,
      (d) => dates.get(d) ?? d,
    );
  } catch {
    return null;
  }
}

/** One block as annotated Markdown, checked: `exact` is false when even the fallbacks would not read back the same. */
export function blockMarkdown(
  b: { uid: string; content: BlockContent },
  ctx: MarkdownContext,
  prev: readonly Frame[] = [],
  note = '',
): { markdown: string; exact: boolean } {
  const content = b.content;
  const frames = content.frames ?? [];
  let shared = 0;
  while (shared < frames.length && shared < prev.length && frames[shared]!.key === prev[shared]!.key)
    shared++;
  const depth = quoteDepth(frames);
  const opened: string[] = [];
  let d = 0;
  frames.forEach((f, i) => {
    if (f.kind !== 'column') d++;
    if (i < shared) return;
    if (f.kind === 'column')
      opened.push(`<!-- column ${(f.column ?? 0) + 1} of layout ${f.layout ?? f.key} -->`);
    else {
      const head = frameOpen(f);
      if (head) opened.push(`${'> '.repeat(d)}${head}`.trimEnd());
    }
  });
  const autoNote =
    content.type === 'image' && content.state === 'awaiting_download'
      ? 'image awaiting download'
      : content.type === 'list' && content.collection
        ? `converted from a collection${content.collection.title ? ` “${content.collection.title.replace(/--/g, '—').replace(/[{}]/g, '')}”` : ''}`
        : '';
  const words = [note, autoNote].filter((x) => x !== '').join('; ');
  // The targets the mentions are written as, so the check reads them back to the same entities.
  const targets = new Map<string, string>();
  const tctx: MarkdownContext = {
    ...ctx,
    mentionTarget: (uid) => {
      const t = ctx.mentionTarget ? ctx.mentionTarget(uid) : ctx.entityName(uid);
      targets.set(t, uid);
      return t;
    },
  };
  // The dates a timeline block's range is written as, read back to the same dates.
  const dates = new Map<string, DateSpec>();
  if (ctx.dateText) {
    const text = ctx.dateText.bind(ctx);
    tctx.dateText = (d) => {
      const t = text(d);
      dates.set(t, d);
      return t;
    };
  }
  const render = (attrs: Attrs, html: boolean) => {
    const body = blockBody(content, tctx, html);
    const all: Attrs = body === '' ? { ...attrs, empty: true } : attrs;
    const json = Object.keys(all).length ? ` ${attrsJson(all)}` : '';
    const mark = ctx.readMark !== undefined ? ` @${ctx.readMark}` : '';
    const anchor = `<!-- ${b.uid}${mark}${words ? ` ${words}` : ''}${json} -->`;
    return [...opened, anchor, ...(body === '' ? [] : [prefixed(body, depth)])].join('\n');
  };
  const want = normalContent(content);
  const base = baseAttrs(content);
  const shaped: Attrs = { shape: shapeOf(content) };
  let first: string | null = null;
  for (const [attrs, html] of [
    [base, false],
    [base, true],
    [shaped, false],
    [shaped, true],
  ] as const) {
    const md = render(attrs, html);
    first ??= md;
    const back = readBack(md, targets, dates);
    if (back && sameContent(back, want)) return { markdown: md, exact: true };
  }
  return { markdown: first!, exact: false };
}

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
    out.push(blockMarkdown(b, ctx, prev).markdown);
    prev = b.content.frames ?? [];
  }
  return out.join('\n\n');
}
