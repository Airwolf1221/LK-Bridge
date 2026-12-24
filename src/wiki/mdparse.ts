/**
 * W3a (ADR 0113; design 5B): annotated Markdown back into wiki blocks. The parser is the wiki's own, not a general
 * Markdown library, so that what `markdown.ts` writes comes back exactly (escapes, mentions, fact references and the
 * anchor notes are ours) while what an agent writes by hand reads the way Markdown is usually read.
 *
 * Blocks: paragraphs, ATX headings (`#` to `######`), block quotes (`>`, also the containers a block sits in), fenced
 * code (``` or ~~~), rules (`---`), lists (`-`, `*`, `+`, `1.`, `1)`; nested by indentation; task boxes `[ ]` and
 * `[x]`), pipe tables, and an image alone on its line. A paragraph ends at a blank line or where a heading, fence,
 * quote, rule, list or table begins.
 *
 * Inlines: `**bold**`, `*italic*` (and `__`, `_`), `~~strike~~`, `` `code` ``, `<u>`, `<sub>`, `<sup>`, the HTML forms
 * `<b>`, `<strong>`, `<i>`, `<em>`, `<s>`, `<del>`, `<code>`, links `[text](address)` and `<https://…>`, hard breaks
 * (two spaces or a backslash at the end of a line, or `<br>`), backslash escapes, the character references `&#N;`,
 * `&#xH;`, `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;` and `&nbsp;`, mentions `[[target|words]]` and fact references
 * `{{f_…|value}}`. Emphasis follows CommonMark's delimiter rules, a little more lenient about punctuation: a `*` or `~`
 * run opens before a character that is not a space and closes after one; `_` does not work inside a word.
 *
 * A mention's target is kept as written here; `edit.ts` resolves it (any name the entity has ever had, an address or a
 * uid) and refuses a target that names several entities or none.
 */
import type { BlockContent, Frame, Inline, ListContent, ListItem, Mark } from './content.js';
import { MARKS } from './content.js';
import { WikiError } from './store.js';
import { laneFromParam } from './timeline-lanes.js';

// ---------------------------------------------------------------------------------------------- anchors

/** An anchor line: `<!-- b_… note {attrs} -->`, or `<!-- new {attrs} -->` for a new block with attributes. */
export interface Anchor {
  readonly uid: string | null;
  readonly note: string;
  readonly attrs: Attrs | null;
  /**
   * WRITE-1 (ADR 0164): the moment the block was read (`<!-- b_… @48213 -->`, the wiki's application sequence then),
   * which `wiki_read` writes after the uid; never part of the note, never stored.
   */
  readonly mark?: number;
}

/** What a block's Markdown cannot say, carried in its anchor (as JSON). */
export interface Attrs {
  readonly frames?: Frame[];
  readonly img?: {
    state?: 'awaiting_download' | 'local';
    file?: string;
    image?: string;
    source?: string;
    asset?: string;
    width?: number;
  };
  readonly collection?: { title?: string | undefined };
  /** An empty paragraph (nothing is written for it). */
  readonly empty?: true;
  /** The block's whole shape (shapeOf), where the Markdown alone would read it differently. */
  readonly shape?: string;
}

/** Markdown whitespace is ASCII only: a non-breaking space is text, never syntax. */
const WS_EDGES = /^[ \t\r\n]+|[ \t\r\n]+$/g;
const OPENER_LINE_RE = /^[ \t]*(?:\[![A-Za-z]+\]|\*\*▸(?:[^*\\]|\\.)*\*\*|\*\*Secret\*\*)[ \t]*$/;
const ANCHOR_RE = /^\s*<!--\s+(b_[0-9a-hjkmnp-tv-z]{16}|new)\b(.*?)\s*-->\s*$/;
const MARK_AFTER_UID = /^[ \t]*@(\d{1,15})(?=[ \t]|$)/;

/** Reads an anchor line, or null. */
export function readAnchor(line: string): Anchor | null {
  const m = ANCHOR_RE.exec(line);
  if (!m) return null;
  let rest = m[2] ?? '';
  // WRITE-1 (ADR 0164): the read's mark, right after the uid (`<!-- b_… @48213 … -->`).
  const marked = m[1] === 'new' ? null : MARK_AFTER_UID.exec(rest);
  if (marked) rest = rest.slice(marked[0].length);
  let note = rest.replace(WS_EDGES, '');
  let attrs: Attrs | null = null;
  for (let i = rest.indexOf('{'); i >= 0; i = rest.indexOf('{', i + 1)) {
    try {
      const v = JSON.parse(rest.slice(i)) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        attrs = v;
        note = rest.slice(0, i).replace(WS_EDGES, '');
        break;
      }
    } catch {
      // not JSON from here: try the next brace
    }
  }
  return { uid: m[1] === 'new' ? null : m[1]!, note, attrs, ...(marked ? { mark: Number(marked[1]) } : {}) };
}

/** JSON for an anchor: nothing in it can end the comment. */
export function attrsJson(a: Attrs): string {
  return JSON.stringify(a).replace(/[<>&]/g, (c) => `\\u00${c.charCodeAt(0).toString(16)}`);
}

// ---------------------------------------------------------------------------------------------- block nodes

export type Node =
  | { readonly k: 'para'; readonly text: string }
  | { readonly k: 'heading'; readonly level: number; readonly text: string }
  | { readonly k: 'code'; readonly lang: string; readonly text: string }
  | { readonly k: 'rule' }
  | { readonly k: 'table'; readonly rows: string[][]; readonly blankHead: boolean }
  | { readonly k: 'list'; readonly list: RawList }
  | { readonly k: 'quote'; readonly children: Node[] }
  | { readonly k: 'image'; readonly alt: string; readonly url: string; readonly title: string | undefined }
  | { readonly k: 'json'; readonly block: Extract<BlockContent, { type: 'timeline' | 'map' }> }
  | { readonly k: 'attrs'; readonly anchor: Anchor };

export interface RawList {
  ordered: boolean;
  start: number;
  items: RawItem[];
}
export interface RawItem {
  lines: string[];
  box: ' ' | 'x' | null;
  children: RawList[];
}

const FENCE_RE = /^(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const RULE_RE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const BULLET_RE = /^([ \t]*)([-*+])(?:[ \t]+(.*)|[ \t]*)$/;
const ORDERED_RE = /^([ \t]*)(\d{1,9})([.)])(?:[ \t]+(.*)|[ \t]*)$/;
const TABLE_SEP_RE = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const IMAGE_RE =
  /^!\[((?:[^\]\\]|\\.)*)\]\([ \t]*(<(?:[^>\\]|\\.)*>|[^ \t)]+)(?:[ \t]+"((?:[^"\\]|\\.)*)")?[ \t]*\)$/;

/**
 * W5b.2 (ADR 0141): a block written as a line of its own, `::<kind> {…}`, its JSON after the kind: `::timeline` (W5b.2)
 * and `::map` (W5c.2, ADR 0143). A paragraph that begins with `::` is escaped (`\::`) when written.
 */
const JSON_BLOCK_RE = /^[ \t]*::(timeline|map)(?:[ \t]+(.*?))?[ \t]*$/;

/** The block a `::<kind> {…}` line writes. */
function jsonBlock(
  kind: string,
  json: string | undefined,
): Extract<BlockContent, { type: 'timeline' | 'map' }> {
  return kind === 'map' ? mapBlock(json) : timelineBlock(json);
}

const MAP_KEYS = ['map', 'caption', 'date', 'centre', 'zoom', 'layers'];

/**
 * W5c.2 (ADR 0143): a map block's JSON, checked: the map (`map`, its entity's uid), and optionally a `caption`, the
 * `date` it is shown as of (words, read by the calendar when the document is written), its `centre` ([x, y] in pixels of
 * the base image), its `zoom` (1 shows the whole map) and the `layers` shown. Anything else is refused with the reason.
 */
function mapBlock(json: string | undefined): Extract<BlockContent, { type: 'map' }> {
  const bad = (why: string): never => {
    throw new WikiError(
      'INVALID',
      `A map block is “::map” and its JSON on a line of its own: {"map":"e_…", "caption":"…", "date":"<date>", "centre":[x, y], "zoom":2, "layers":["Political"]}, all but map optional. ${why}`,
    );
  };
  let o: unknown;
  try {
    o = JSON.parse(json ?? '');
  } catch {
    return bad('Its JSON could not be read.');
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return bad('Its JSON is not an object.');
  const r = o as Record<string, unknown>;
  const extra = Object.keys(r).filter((k) => !MAP_KEYS.includes(k));
  if (extra.length) bad(`It has ${extra.map((k) => `“${k}”`).join(', ')}, which a map block does not.`);
  if (typeof r.map !== 'string' || !/^e_[0-9a-z]{16}$/.test(r.map.trim()))
    bad('“map” is the map’s uid (e_…): wiki_map where or read gives it.');
  const out: Record<string, unknown> = { type: 'map', map: (r.map as string).trim() };
  if (r.caption !== undefined) {
    if (typeof r.caption !== 'string') bad('“caption” is words.');
    if ((r.caption as string) !== '') out.caption = r.caption;
  }
  if (r.date !== undefined) {
    if (typeof r.date !== 'string' || !r.date.trim()) bad('“date” is a date in words.');
    out.date = (r.date as string).trim();
  }
  if (r.centre !== undefined) {
    const c = r.centre;
    if (!Array.isArray(c) || c.length !== 2 || !c.every((v) => typeof v === 'number' && Number.isFinite(v)))
      bad('“centre” is [x, y], in pixels of the base image.');
    out.centre = c;
  }
  if (r.zoom !== undefined) {
    if (typeof r.zoom !== 'number' || !Number.isFinite(r.zoom))
      bad('“zoom” is a number (1 shows the whole map).');
    out.zoom = r.zoom;
  }
  if (r.layers !== undefined) {
    if (!Array.isArray(r.layers) || !r.layers.every((l) => typeof l === 'string'))
      bad('“layers” is a list of layer names.');
    out.layers = r.layers;
  }
  return out as Extract<BlockContent, { type: 'map' }>;
}

/**
 * A timeline block's JSON, checked: a saved timeline (`timeline`) or its own `lanes` (each as a page address writes it)
 * with `from` and `to` (dates in words, or as stored), and a `caption`. Anything else is refused with the reason.
 */
function timelineBlock(json: string | undefined): Extract<BlockContent, { type: 'timeline' }> {
  const bad = (why: string): never => {
    throw new WikiError(
      'INVALID',
      `A timeline block is “::timeline” and its JSON on a line of its own: {"timeline":"tl_…"} for a saved timeline, or {"lanes":["e:Name", "all:type=person"], "from":"<date>", "to":"<date>"}, each with an optional "caption". ${why}`,
    );
  };
  let o: unknown;
  try {
    o = JSON.parse(json ?? '');
  } catch {
    return bad('Its JSON could not be read.');
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return bad('Its JSON is not an object.');
  const r = o as Record<string, unknown>;
  const extra = Object.keys(r).filter((k) => !['timeline', 'lanes', 'from', 'to', 'caption'].includes(k));
  if (extra.length) bad(`It has ${extra.map((k) => `“${k}”`).join(', ')}, which a timeline block does not.`);
  if ((r.timeline === undefined) === (r.lanes === undefined))
    bad('It names a saved timeline or gives its own lanes: one of the two.');
  const out: Record<string, unknown> = { type: 'timeline' };
  if (r.timeline !== undefined) {
    if (typeof r.timeline !== 'string' || !r.timeline.trim()) bad('“timeline” is a saved timeline’s uid.');
    out.timeline = (r.timeline as string).trim();
  }
  if (r.lanes !== undefined) {
    if (!Array.isArray(r.lanes) || r.lanes.length === 0) bad('“lanes” is a list of lanes.');
    out.lanes = (r.lanes as unknown[]).map((l) => {
      const lane = typeof l === 'string' ? laneFromParam(l) : null;
      if (!lane)
        return bad(
          `${JSON.stringify(l)} is not a lane: write e:<entity>, c:<collection>, q:<filters> or all (all:type=person).`,
        );
      return lane;
    });
  }
  for (const k of ['from', 'to'] as const) {
    const v = r[k];
    if (v === undefined) continue;
    if ((typeof v !== 'string' || !v.trim()) && (!v || typeof v !== 'object'))
      bad(`“${k}” is a date in words.`);
    out[k] = typeof v === 'string' ? v.trim() : v;
  }
  if (r.caption !== undefined) {
    if (typeof r.caption !== 'string') bad('“caption” is words.');
    if ((r.caption as string) !== '') out.caption = r.caption;
  }
  return out as Extract<BlockContent, { type: 'timeline' }>;
}

const indentOf = (s: string) => {
  let n = 0;
  for (const c of s) {
    if (c === ' ') n++;
    else if (c === '\t') n += 4 - (n % 4);
    else break;
  }
  return n;
};
const isBlank = (s: string) => /^[ \t]*$/.test(s);

function listMarker(line: string) {
  const b = BULLET_RE.exec(line);
  if (b && !RULE_RE.test(line.replace(WS_EDGES, '')))
    return { indent: indentOf(b[1]!), ordered: false, start: 1, rest: b[3] ?? '', delim: b[2]! };
  const o = ORDERED_RE.exec(line);
  if (o)
    return { indent: indentOf(o[1]!), ordered: true, start: Number(o[2]), rest: o[4] ?? '', delim: o[3]! };
  return null;
}

/** Strips one level of `>` (and one space after it); null when the line is not quoted. */
function unquote(line: string): string | null {
  const m = /^[ \t]{0,3}>/.exec(line);
  if (!m) return null;
  const rest = line.slice(m[0].length);
  return rest.startsWith(' ') ? rest.slice(1) : rest.startsWith('\t') ? rest.slice(1) : rest;
}

function isTableStart(lines: readonly string[], i: number): boolean {
  const l = lines[i]!;
  const n = lines[i + 1];
  return n !== undefined && l.includes('|') && TABLE_SEP_RE.test(n.replace(WS_EDGES, '')) && n.includes('-');
}

/** Whether a line begins a block other than a paragraph (so it ends a paragraph). */
function startsBlock(lines: readonly string[], i: number): boolean {
  const t = lines[i]!.replace(/^[ \t]+/, '');
  return (
    t.startsWith('>') ||
    FENCE_RE.test(t) ||
    HEADING_RE.test(t) ||
    RULE_RE.test(t) ||
    listMarker(lines[i]!) !== null ||
    isTableStart(lines, i) ||
    readAnchor(lines[i]!) !== null ||
    JSON_BLOCK_RE.test(t)
  );
}

/**
 * Splits a table row into raw cells at its unescaped pipes; a pipe inside a mention, a fact reference or a code span
 * does not split. Escapes are kept for the inlines.
 */
export function splitRow(line: string): string[] {
  let s = line.replace(WS_EDGES, '');
  if (s.startsWith('|')) s = s.slice(1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < s.length) {
      cur += c + s[i + 1]!;
      i++;
      continue;
    }
    if ((c === '[' && s[i + 1] === '[') || (c === '{' && s[i + 1] === '{')) {
      const close = c === '[' ? ']]' : '}}';
      let j = i + 2;
      while (j < s.length && s.slice(j, j + 2) !== close) j += s[j] === '\\' ? 2 : 1;
      if (j < s.length) {
        cur += s.slice(i, j + 2);
        i = j + 1;
        continue;
      }
    }
    if (c === '<' && /^<code>/i.test(s.slice(i, i + 6))) {
      const end = s.toLowerCase().indexOf('</code>', i + 6);
      if (end > 0) {
        cur += s.slice(i, end + 7);
        i = end + 6;
        continue;
      }
    }
    if (c === '`') {
      const run = /^`+/.exec(s.slice(i))![0];
      const end = s.indexOf(run, i + run.length);
      if (end > 0 && s[end + run.length] !== '`') {
        cur += s.slice(i, end + run.length);
        i = end + run.length - 1;
        continue;
      }
      cur += run;
      i += run.length - 1;
      continue;
    }
    if (c === '|') {
      cells.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.replace(WS_EDGES, '') !== '' || !line.replace(WS_EDGES, '').endsWith('|')) cells.push(cur);
  return cells.map((x) => x.replace(WS_EDGES, ''));
}

/** Lines into block nodes. */
export function parseBlocks(lines: readonly string[]): Node[] {
  const out: Node[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }
    const anchor = readAnchor(line);
    if (anchor) {
      out.push({ k: 'attrs', anchor });
      i++;
      continue;
    }
    // Any other comment alone on its line (a layout column's, a page's note) is for the reader.
    if (/^[ \t]*<!--.*-->[ \t]*$/.test(line)) {
      i++;
      continue;
    }
    const t = line.replace(/^[ \t]+/, '');
    if (/^[ \t]{0,3}>/.test(line)) {
      const inner: string[] = [];
      while (i < lines.length) {
        const u = unquote(lines[i]!);
        if (u === null) break;
        inner.push(u);
        i++;
      }
      out.push({ k: 'quote', children: parseBlocks(inner) });
      continue;
    }
    const fence = FENCE_RE.exec(t);
    if (fence && !(fence[1]![0] === '`' && fence[2]!.includes('`'))) {
      const ch = fence[1]![0]!;
      const len = fence[1]!.length;
      const body: string[] = [];
      i++;
      const closer = new RegExp(`^[ \\t]{0,3}\\${ch}{${len},}[ \\t]*$`);
      while (i < lines.length && !closer.test(lines[i]!)) body.push(lines[i++]!);
      i++; // the closing fence (or the end)
      out.push({ k: 'code', lang: fence[2]!.replace(WS_EDGES, ''), text: body.join('\n') });
      continue;
    }
    const h = HEADING_RE.exec(t);
    if (h) {
      out.push({ k: 'heading', level: h[1]!.length, text: h[2] ?? '' });
      i++;
      continue;
    }
    if (RULE_RE.test(t)) {
      out.push({ k: 'rule' });
      i++;
      continue;
    }
    if (listMarker(line)) {
      const r = parseList(lines, i);
      out.push({ k: 'list', list: r.list });
      i = r.next;
      continue;
    }
    if (isTableStart(lines, i)) {
      const head = splitRow(line);
      const rows: string[][] = [head];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]!) && lines[i]!.includes('|') && !readAnchor(lines[i]!))
        rows.push(splitRow(lines[i++]!));
      out.push({ k: 'table', rows, blankHead: head.every((c) => c === '') });
      continue;
    }
    const jb = JSON_BLOCK_RE.exec(line);
    if (jb) {
      out.push({ k: 'json', block: jsonBlock(jb[1]!, jb[2]) });
      i++;
      continue;
    }
    // A paragraph: its lines, up to a blank line or a line that begins another block.
    const para: string[] = [line];
    i++;
    // A container's opener (`[!NOTE]`, `**▸ Title**`, `**Secret**`) is a line of its own: text under it begins the
    // container's first block.
    if (!OPENER_LINE_RE.test(line))
      while (i < lines.length && !isBlank(lines[i]!) && !startsBlock(lines, i)) para.push(lines[i++]!);
    const text = para.map((l) => l.replace(/^[ \t]+/, '')).join('\n');
    const img = para.length === 1 ? IMAGE_RE.exec(text.replace(WS_EDGES, '')) : null;
    if (img) {
      const url = img[2]!.startsWith('<') ? unescapeAll(img[2]!.slice(1, -1)) : unescapeAll(img[2]!);
      out.push({
        k: 'image',
        alt: decodeEntities(unescapeAll(img[1]!)),
        url,
        title: img[3] !== undefined ? decodeEntities(unescapeAll(img[3])) : undefined,
      });
    } else out.push({ k: 'para', text });
  }
  return out;
}

function parseList(lines: readonly string[], from: number): { list: RawList; next: number } {
  const first = listMarker(lines[from]!)!;
  const root: RawList = { ordered: first.ordered, start: first.start, items: [] };
  // The open lists, outermost first, each with the indent of its markers.
  const stack: { list: RawList; indent: number; delim: string }[] = [
    { list: root, indent: first.indent, delim: first.delim },
  ];
  let i = from;
  let blank = false;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      blank = true;
      i++;
      continue;
    }
    if (readAnchor(line)) break;
    const m = listMarker(line);
    if (m) {
      while (stack.length > 1 && stack[stack.length - 1]!.indent > m.indent) stack.pop();
      let top = stack[stack.length - 1]!;
      if (m.indent > top.indent && top.list.items.length > 0) {
        // A list inside the last item.
        const parent = top.list.items[top.list.items.length - 1]!;
        const child: RawList = { ordered: m.ordered, start: m.start, items: [] };
        parent.children.push(child);
        stack.push({ list: child, indent: m.indent, delim: m.delim });
        top = stack[stack.length - 1]!;
      } else if (m.indent < top.indent && stack.length === 1) {
        if (top.list.items.length > 0 && m.indent < first.indent) break;
      } else if (top.list.ordered !== m.ordered || top.delim !== m.delim) {
        if (stack.length === 1) break; // another list begins
        stack.pop();
        const parentList = stack[stack.length - 1]!.list;
        const parent = parentList.items[parentList.items.length - 1]!;
        const sib: RawList = { ordered: m.ordered, start: m.start, items: [] };
        parent.children.push(sib);
        stack.push({ list: sib, indent: m.indent, delim: m.delim });
        top = stack[stack.length - 1]!;
      }
      let rest = m.rest;
      let box: RawItem['box'] = null;
      const b = /^\[([ xX])\](?:[ \t]+|$)/.exec(rest);
      if (b) {
        box = b[1] === ' ' ? ' ' : 'x';
        rest = rest.slice(b[0].length);
      }
      top.list.items.push({ lines: [rest], box, children: [] });
      blank = false;
      i++;
      continue;
    }
    const ind = indentOf(line);
    if (ind > stack[0]!.indent) {
      // A continuation line: of the deepest item whose marker sits left of it.
      let s = stack.length - 1;
      while (s > 0 && stack[s]!.indent >= ind) s--;
      const list = stack[s]!.list;
      const item = list.items[list.items.length - 1];
      if (!item) break;
      if (blank) item.lines.push('\\'); // a blank line inside an item: kept as a line break
      item.lines.push(line.replace(/^[ \t]+/, ''));
      blank = false;
      i++;
      continue;
    }
    break;
  }
  return { list: root, next: i };
}

// ---------------------------------------------------------------------------------------------- inlines

/** A mention as parsed: its target as written (resolved later). */
export interface RawMention {
  readonly type: 'mention';
  readonly entity: string;
  readonly words: string;
  readonly follow?: boolean;
  /** W4h (ADR 0147, FB-064): the marks it was written inside (“**[[X]]**”). */
  readonly marks?: Exclude<Mark, 'code'>[];
}

const ASCII_PUNCT = /[!-/:-@[-`{-~]/;
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const ENTITY_RE = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/;

function entityAt(s: string, i: number): { ch: string; len: number } | null {
  const m = ENTITY_RE.exec(s.slice(i, i + 12));
  if (!m) return null;
  if (m[1] !== undefined || m[2] !== undefined) {
    const n = m[1] !== undefined ? Number(m[1]) : parseInt(m[2]!, 16);
    if (n > 0x10ffff || n === 0) return null;
    return { ch: String.fromCodePoint(n), len: m[0].length };
  }
  const v = NAMED[m[3]!];
  return v === undefined ? null : { ch: v, len: m[0].length };
}

export function decodeEntities(s: string): string {
  let out = '';
  for (let i = 0; i < s.length;) {
    if (s[i] === '&') {
      const e = entityAt(s, i);
      if (e) {
        out += e.ch;
        i += e.len;
        continue;
      }
    }
    out += s[i++];
  }
  return out;
}

/** Backslash escapes of ASCII punctuation, decoded. */
function unescapeAll(s: string): string {
  return s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

type Tok =
  | { t: 'text'; s: string }
  | { t: 'delim'; ch: '*' | '_' | '~'; n: number; open: boolean; close: boolean; orig: number }
  | { t: 'open' | 'close'; mark: Mark }
  | { t: 'tag'; mark: Mark; close: boolean; raw: string }
  | { t: 'break' }
  | { t: 'inline'; inline: Inline | RawMention }
  | { t: 'link'; href: string; inner: (Inline | RawMention)[] };

const TAGS: Record<string, Mark> = {
  u: 'underline',
  sub: 'sub',
  sup: 'sup',
  b: 'bold',
  strong: 'bold',
  i: 'italic',
  em: 'italic',
  s: 'strike',
  del: 'strike',
  strike: 'strike',
};

const isSpace = (c: string | undefined) => c === undefined || /[ \t\r\n]/.test(c);
const isAlnum = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** Finds the `]` closing a `[` at `i`, skipping escapes and nested brackets; -1 when none. */
function closingBracket(s: string, i: number): number {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') {
      j++;
      continue;
    }
    if (c === '`') {
      const run = /^`+/.exec(s.slice(j))![0];
      const end = s.indexOf(run, j + run.length);
      if (end > 0) j = end + run.length - 1;
      continue;
    }
    if (c === '<' && /^<code>/i.test(s.slice(j, j + 6))) {
      const end = s.toLowerCase().indexOf('</code>', j + 6);
      if (end > 0) j = end + 6;
      continue;
    }
    if (c === '[') depth++;
    else if (c === ']') {
      depth--;
      if (depth === 0) return j;
    }
  }
  return -1;
}

/** A link destination at `i` (after `(`): its address and where the `)` is; null when it is not one. */
function linkDest(s: string, i: number): { href: string; end: number } | null {
  let j = i;
  while (s[j] === ' ' || s[j] === '\t') j++;
  let href = '';
  if (s[j] === '<') {
    j++;
    while (j < s.length && s[j] !== '>') {
      if (s[j] === '\\' && j + 1 < s.length) {
        href += s[j + 1];
        j += 2;
        continue;
      }
      if (s[j] === '\n') return null;
      href += s[j++];
    }
    if (s[j] !== '>') return null;
    j++;
  } else {
    let depth = 0;
    while (j < s.length && !/[ \t\r\n]/.test(s[j]!)) {
      const c = s[j]!;
      if (c === '\\' && j + 1 < s.length && ASCII_PUNCT.test(s[j + 1]!)) {
        href += s[j + 1];
        j += 2;
        continue;
      }
      if (c === '(') depth++;
      if (c === ')') {
        if (depth === 0) break;
        depth--;
      }
      href += c;
      j++;
    }
  }
  while (s[j] === ' ' || s[j] === '\t' || s[j] === '\n') j++;
  // An optional title ("…"), not kept: the wiki's links have none.
  if (s[j] === '"') {
    j++;
    while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
    j++;
    while (s[j] === ' ' || s[j] === '\t') j++;
  }
  if (s[j] !== ')') return null;
  return { href: decodeEntities(href), end: j };
}

/** Reads `[[target|words|flag]]` from `i` (at `[[`); null when it is not one. */
function mentionAt(s: string, i: number): { m: RawMention; end: number } | null {
  const parts: string[] = [''];
  for (let j = i + 2; j < s.length; j++) {
    const c = s[j]!;
    if (c === '\\' && j + 1 < s.length) {
      parts[parts.length - 1] = parts[parts.length - 1]! + s[j + 1]!;
      j++;
      continue;
    }
    if (c === '\n') return null;
    if (c === ']' && s[j + 1] === ']') {
      const target = decodeEntities(parts[0]!).replace(WS_EDGES, '');
      if (target === '' || parts.length > 3) return null;
      const words = parts.length >= 2 ? decodeEntities(parts[1]!) : target;
      const flag = parts[2]?.replace(WS_EDGES, '');
      if (flag !== undefined && flag !== 'follow' && flag !== 'fixed') return null;
      return {
        m: {
          type: 'mention',
          entity: target,
          words: words === '' ? target : words,
          ...(flag === 'follow' ? { follow: true } : flag === 'fixed' ? { follow: false } : {}),
        },
        end: j + 2,
      };
    }
    if (c === '|') {
      parts.push('');
      continue;
    }
    parts[parts.length - 1] = parts[parts.length - 1]! + c;
  }
  return null;
}

/** An unescaped `[[` or `]]` at `k` (an even run of backslashes before it). */
function unescapedAt(s: string, k: number, pair: '[[' | ']]'): boolean {
  if (s[k] !== pair[0] || s[k + 1] !== pair[1]) return false;
  let n = 0;
  for (let j = k - 1; j >= 0 && s[j] === '\\'; j--) n++;
  return n % 2 === 0;
}

/**
 * W4g (ADR 0136, FB-047): a mention opened at `i` (ending at `end`, or null when it did not parse) that holds another
 * `[[` in its words, or that fails to parse while an unescaped `]]` follows on its line (`[[A|one [[B|two]] three]]`):
 * refused, saying where. Stored, it would be a mention inside a mention's words or two that overlap; escaped, the words
 * would silently become `\[\[` text. Write the inner name as plain words, or end the first mention before the second.
 */
function nestedMention(s: string, i: number, end: number | null): void {
  const lineEnd = ((k) => (k < 0 ? s.length : k))(s.indexOf('\n', i));
  const stop = end === null ? lineEnd : end - 2;
  let inner = -1;
  for (let k = i + 2; k < stop; k++)
    if (unescapedAt(s, k, '[[')) {
      inner = k;
      break;
    }
  let closes = false;
  if (end === null) for (let k = i + 2; k < lineEnd; k++) if (unescapedAt(s, k, ']]')) closes = true;
  if (inner < 0 && !(end === null && closes)) return;
  const from = Math.max(0, i - 30);
  const to = Math.min(lineEnd, (end ?? lineEnd) + 30);
  const where = `${from > 0 ? '…' : ''}${s.slice(from, to)}${to < lineEnd ? '…' : ''}`;
  throw new WikiError(
    'MENTION_NESTED',
    `Not stored: a mention inside another mention’s words, or two mentions that overlap, at “${where}”. A mention’s words are plain text: write the inner name as words (or link it outside), and close each [[…]] before the next opens.`,
    { at: where },
  );
}

/** Inline Markdown into inlines (mentions with their targets as written). */
export function parseInlines(src: string): (Inline | RawMention)[] {
  return flatten(tokenize(src.replace(/^[ \t]+|[ \t]+$/g, '')), []);
}

function tokenize(src: string): Tok[] {
  // Line ends: two spaces or a backslash make a hard break; any other line end is a space.
  const s = src.replace(/\r\n?/g, '\n');
  const toks: Tok[] = [];
  let text = '';
  const flush = () => {
    if (text !== '') toks.push({ t: 'text', s: text });
    text = '';
  };
  for (let i = 0; i < s.length;) {
    const c = s[i]!;
    if (c === '\n') {
      // A hard break when the line ended in two or more spaces; trailing spaces never count as text.
      const trail = /[ \t]*$/.exec(text)![0];
      text = text.slice(0, text.length - trail.length);
      flush();
      toks.push(trail.replace(/\t/g, '  ').length >= 2 ? { t: 'break' } : { t: 'text', s: ' ' });
      i++;
      while (s[i] === ' ' || s[i] === '\t') i++;
      continue;
    }
    if (c === '\\') {
      const n = s[i + 1];
      if (n === '\n') {
        flush();
        toks.push({ t: 'break' });
        i += 2;
        while (s[i] === ' ' || s[i] === '\t') i++;
        continue;
      }
      if (n !== undefined && ASCII_PUNCT.test(n)) {
        flush();
        toks.push({ t: 'text', s: n }); // its own token: never a delimiter
        i += 2;
        continue;
      }
      text += c;
      i++;
      continue;
    }
    if (c === '&') {
      const e = entityAt(s, i);
      if (e) {
        flush();
        toks.push({ t: 'text', s: e.ch });
        i += e.len;
        continue;
      }
    }
    if (c === '`') {
      const run = /^`+/.exec(s.slice(i))![0];
      let j = i + run.length;
      let end = -1;
      while (j < s.length) {
        const k = s.indexOf('`', j);
        if (k < 0) break;
        const r = /^`+/.exec(s.slice(k))![0];
        if (r.length === run.length) {
          end = k;
          break;
        }
        j = k + r.length;
      }
      if (end < 0) {
        text += run;
        i += run.length;
        continue;
      }
      let code = s.slice(i + run.length, end).replace(/\n/g, ' ');
      if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.replace(WS_EDGES, '') !== '')
        code = code.slice(1, -1);
      flush();
      const decoded = decodeEntities(code);
      if (decoded !== '')
        toks.push({ t: 'inline', inline: { type: 'text', text: decoded, marks: ['code'] } });
      i = end + run.length;
      continue;
    }
    if (c === '[' && s[i + 1] === '[') {
      const m = mentionAt(s, i);
      // W4g (ADR 0136, FB-047): never a mention inside a mention's words, nor two that overlap; refused, never escaped.
      nestedMention(s, i, m?.end ?? null);
      if (m) {
        flush();
        toks.push({ t: 'inline', inline: m.m });
        i = m.end;
        continue;
      }
    }
    if (c === '{' && s[i + 1] === '{') {
      const m = /^\{\{(f_[0-9a-hjkmnp-tv-z]{16})(?:\|(?:[^}\\]|\\.|\}(?!\}))*)?\}\}/.exec(s.slice(i));
      if (m) {
        flush();
        toks.push({ t: 'inline', inline: { type: 'fact', fact: m[1]! } });
        i += m[0].length;
        continue;
      }
    }
    if (c === '[') {
      const close = closingBracket(s, i);
      if (close > 0 && s[close + 1] === '(') {
        const d = linkDest(s, close + 2);
        if (d) {
          flush();
          toks.push({ t: 'link', href: d.href, inner: parseInlines(s.slice(i + 1, close)) });
          i = d.end + 1;
          continue;
        }
      }
    }
    if (c === '<') {
      const auto = /^<(https?:\/\/[^\s<>]+)>/.exec(s.slice(i));
      if (auto) {
        flush();
        toks.push({ t: 'link', href: auto[1]!, inner: [{ type: 'text', text: auto[1]! }] });
        i += auto[0].length;
        continue;
      }
      const br = /^<br\s*\/?>/i.exec(s.slice(i));
      if (br) {
        flush();
        toks.push({ t: 'break' });
        i += br[0].length;
        continue;
      }
      const code = /^<code>([\s\S]*?)<\/code>/i.exec(s.slice(i));
      if (code) {
        flush();
        const decoded = decodeEntities(code[1]!);
        if (decoded !== '')
          toks.push({ t: 'inline', inline: { type: 'text', text: decoded, marks: ['code'] } });
        i += code[0].length;
        continue;
      }
      const tag = /^<(\/?)([a-zA-Z]+)>/.exec(s.slice(i));
      const mark = tag ? TAGS[tag[2]!.toLowerCase()] : undefined;
      if (tag && mark) {
        flush();
        toks.push({ t: 'tag', mark, close: tag[1] === '/', raw: tag[0] });
        i += tag[0].length;
        continue;
      }
    }
    if (c === '*' || c === '_' || c === '~') {
      const run = new RegExp(`^\\${c}+`).exec(s.slice(i))![0];
      const prev = i > 0 ? s[i - 1] : undefined;
      const next = s[i + run.length];
      let open: boolean;
      let close: boolean;
      if (c === '_') {
        open = !isSpace(next) && !isAlnum(prev);
        close = !isSpace(prev) && !isAlnum(next);
      } else {
        open = !isSpace(next);
        close = !isSpace(prev);
      }
      if (c === '~' && run.length !== 2) {
        text += run;
        i += run.length;
        continue;
      }
      flush();
      toks.push({ t: 'delim', ch: c, n: run.length, open, close, orig: run.length });
      i += run.length;
      continue;
    }
    text += c;
    i++;
  }
  flush();
  processEmphasis(toks);
  return toks;
}

/** CommonMark's "process emphasis": matched delimiters become open and close tokens; the rest stay text. */
function processEmphasis(toks: Tok[]): void {
  const delims = () => toks.map((t, i) => (t.t === 'delim' ? i : -1)).filter((i) => i >= 0);
  let ci = 0;
  for (;;) {
    const ds = delims();
    const closerAt = ds.find((i, n) => n >= ci && (toks[i] as Extract<Tok, { t: 'delim' }>).close);
    if (closerAt === undefined) break;
    const closer = toks[closerAt] as Extract<Tok, { t: 'delim' }>;
    let found = -1;
    for (let k = closerAt - 1; k >= 0; k--) {
      const o = toks[k]!;
      if (o.t !== 'delim' || o.ch !== closer.ch || !o.open) continue;
      if (closer.ch !== '~' && (o.close || closer.open)) {
        if ((o.orig + closer.orig) % 3 === 0 && !(o.orig % 3 === 0 && closer.orig % 3 === 0)) continue;
      }
      if (closer.ch === '~' && o.n !== closer.n) continue;
      found = k;
      break;
    }
    if (found < 0) {
      ci = ds.indexOf(closerAt) + 1;
      if (!closer.open) {
        // Never an opener: it stays text.
        toks[closerAt] = { t: 'text', s: closer.ch.repeat(closer.n) };
      }
      continue;
    }
    const opener = toks[found] as Extract<Tok, { t: 'delim' }>;
    const use = closer.ch === '~' ? 2 : closer.n >= 2 && opener.n >= 2 ? 2 : 1;
    const mark: Mark = closer.ch === '~' ? 'strike' : use === 2 ? 'bold' : 'italic';
    // Delimiters between the two can no longer match: text.
    for (let k = found + 1; k < closerAt; k++) {
      const t = toks[k]!;
      if (t.t === 'delim') toks[k] = { t: 'text', s: t.ch.repeat(t.n) };
    }
    opener.n -= use;
    closer.n -= use;
    toks.splice(closerAt, 0, { t: 'close', mark });
    toks.splice(found + 1, 0, { t: 'open', mark });
    // Indexes moved by the two insertions.
    const oIdx = found;
    const cIdx = closerAt + 2;
    if (closer.n === 0) toks.splice(cIdx, 1);
    if (opener.n === 0) toks.splice(oIdx, 1);
    ci = 0;
  }
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!;
    if (t.t === 'delim') toks[k] = { t: 'text', s: t.ch.repeat(t.n) };
  }
}

const markOrder = (ms: Iterable<Mark>): Mark[] => MARKS.filter((m) => [...ms].includes(m));

/** Tokens into inlines: marks by counting opens and closes (emphasis and HTML tags), neighbours merged. */
function flatten(toks: readonly Tok[], outer: readonly Mark[], href?: string): (Inline | RawMention)[] {
  const out: (Inline | RawMention)[] = [];
  const count = new Map<Mark, number>();
  // HTML tags: a close with no open is text; an open never closed is text too (found by a first pass).
  const tagOpen = new Map<number, boolean>();
  const st: { mark: Mark; at: number }[] = [];
  toks.forEach((t, i) => {
    if (t.t !== 'tag') return;
    if (!t.close) st.push({ mark: t.mark, at: i });
    else {
      const k = st.map((x) => x.mark).lastIndexOf(t.mark);
      if (k >= 0) {
        tagOpen.set(st[k]!.at, true);
        tagOpen.set(i, true);
        st.splice(k, 1);
      }
    }
  });
  const active = (): Mark[] => markOrder([...outer, ...[...count].filter(([, n]) => n > 0).map(([m]) => m)]);
  const push = (i: Inline | RawMention) => {
    const prev = out[out.length - 1];
    if (
      i.type === 'text' &&
      prev?.type === 'text' &&
      (prev.href ?? '') === (i.href ?? '') &&
      (prev.marks ?? []).join() === (i.marks ?? []).join()
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + i.text };
      return;
    }
    out.push(i);
  };
  const text = (s: string, extra: readonly Mark[] = []) => {
    if (s === '') return;
    const marks = markOrder([...active(), ...extra]);
    push({ type: 'text', text: s, ...(marks.length ? { marks } : {}), ...(href ? { href } : {}) });
  };
  toks.forEach((t, i) => {
    switch (t.t) {
      case 'text':
        text(t.s);
        return;
      case 'open':
        count.set(t.mark, (count.get(t.mark) ?? 0) + 1);
        return;
      case 'close':
        count.set(t.mark, (count.get(t.mark) ?? 0) - 1);
        return;
      case 'tag':
        if (!tagOpen.get(i)) {
          text(t.raw);
          return;
        }
        count.set(t.mark, (count.get(t.mark) ?? 0) + (t.close ? -1 : 1));
        return;
      case 'break':
        push({ type: 'break' });
        return;
      case 'inline':
        if (t.inline.type === 'text') text(t.inline.text, t.inline.marks ?? []);
        else if (t.inline.type === 'mention') {
          // W4h (ADR 0147, FB-064): a mention inside bold or italic carries those marks.
          const marks = active().filter((m): m is Exclude<Mark, 'code'> => m !== 'code');
          push(marks.length ? { ...t.inline, marks } : t.inline);
        } else push(t.inline);
        return;
      case 'link':
        for (const x of t.inner) {
          if (x.type === 'text') {
            const marks = markOrder([...active(), ...(x.marks ?? [])]);
            push({ type: 'text', text: x.text, ...(marks.length ? { marks } : {}), href: t.href });
          } else push(x);
        }
        return;
      case 'delim':
        text(t.ch.repeat(t.n));
        return;
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------------- nodes into blocks

/** A parsed block before its mentions are resolved (their `entity` is the target as written). */
export type RawBlock = BlockContent;

const listOf = (l: RawList): ListContent => {
  const task = l.items.some((it) => it.box !== null);
  return {
    ordered: l.ordered,
    ...(l.ordered && l.start !== 1 ? { start: l.start } : {}),
    ...(task ? { task: true } : {}),
    items: l.items.map((it): ListItem => ({
      content: parseInlines(it.lines.join('\n')),
      ...(task ? { checked: it.box === 'x' } : {}),
      ...(it.children.length ? { children: it.children.map(listOf) } : {}),
    })),
  };
};

/** One leaf node as block content (no frames); null for a container or an attributes line. */
export function nodeContent(n: Node): RawBlock | null {
  switch (n.k) {
    case 'para':
      return { type: 'paragraph', content: parseInlines(n.text) };
    case 'heading':
      return { type: 'heading', level: n.level, content: parseInlines(n.text) };
    case 'code':
      return { type: 'code', ...(n.lang ? { language: n.lang } : {}), text: n.text };
    case 'rule':
      return { type: 'rule' };
    case 'table': {
      const rows = (n.blankHead ? n.rows.slice(1) : n.rows).map((r) =>
        r.map((c) => parseInlines(c) as Inline[]),
      );
      // A blank head and no rows: an empty table only its anchor's shape can complete (the schema needs a row).
      if (rows.length === 0) return { type: 'table', rows } as unknown as BlockContent;
      return { type: 'table', rows, ...(n.blankHead ? {} : { headerRow: true }) };
    }
    case 'list': {
      const l = listOf(n.list);
      return { type: 'list', ...l };
    }
    case 'image':
      return {
        type: 'image',
        state: 'awaiting_download',
        source: n.url,
        ...(n.alt !== '' ? { alt: n.alt } : {}),
        ...(n.title !== undefined ? { title: n.title } : {}),
      };
    case 'json':
      return n.block;
    case 'quote':
    case 'attrs':
      return null;
  }
}

/** A leaf with the containers it was written in: each `>` level, and what opened it (a callout, expand, secret). */
export interface Leaf {
  readonly content: RawBlock;
  /** The quote levels around it, outermost first: each with its opener when one was written. */
  readonly levels: readonly LevelOpener[];
  /** An attributes line (`<!-- new {…} -->`) written just before it. */
  readonly attrs: Attrs | null;
}
export type LevelOpener =
  | { kind: 'callout'; tone: string }
  | { kind: 'expand'; title: string }
  | { kind: 'secret' }
  | { kind: 'quote' };

/** An opener paragraph at the head of a quote level (`[!NOTE]`, `**▸ Title**`, `**Secret**`), or null. */
function openerOf(n: Node | undefined): LevelOpener | null {
  if (!n || n.k !== 'para') return null;
  const t = n.text.replace(WS_EDGES, '');
  const c = /^\[!([A-Za-z]+)\]$/.exec(t);
  if (c) return { kind: 'callout', tone: c[1]!.toLowerCase() };
  const e = /^\*\*▸ ?((?:[^*\\]|\\.)*)\*\*$/.exec(t);
  if (e) return { kind: 'expand', title: decodeEntities(unescapeAll(e[1]!)) };
  if (t === '**Secret**') return { kind: 'secret' };
  return null;
}

/** Nodes into leaves, in reading order. */
export function leavesOf(nodes: readonly Node[], levels: readonly LevelOpener[] = []): Leaf[] {
  const out: Leaf[] = [];
  let pending: Attrs | null = null;
  for (const n of nodes) {
    if (n.k === 'attrs') {
      pending = n.anchor.attrs ?? {};
      continue;
    }
    if (n.k === 'quote') {
      const op = openerOf(n.children[0]);
      const kids = op ? n.children.slice(1) : n.children;
      const inner = leavesOf(kids, [...levels, op ?? { kind: 'quote' }]);
      if (pending && inner[0]) inner[0] = { ...inner[0], attrs: pending };
      pending = null;
      out.push(...inner);
      continue;
    }
    const content = nodeContent(n);
    if (content) out.push({ content, levels, attrs: pending });
    pending = null;
  }
  return out;
}
