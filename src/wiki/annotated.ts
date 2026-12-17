/**
 * W3a (ADR 0113): annotated Markdown's block level, shared by the writer (`markdown.ts`, which checks every block it
 * writes reads back the same) and the edit planner (`edit.ts`).
 *
 * A piece of annotated Markdown is cut at its anchors (`<!-- b_… -->`): each anchor begins its block's segment, and the
 * first block written after the anchor is that block's content; anything else in the segment (and anything before the
 * first anchor) is a block without an anchor, which an edit inserts. A container's opening lines (`> [!INFO]`,
 * `> **▸ Title**`, `> **Secret**`, `<!-- column … -->`) written just before an anchor belong to the reader, not to a
 * block, and are skipped.
 */
import {
  blockContentSchema,
  fromTokens,
  normalContent,
  toTokens,
  type BlockContent,
  type Frame,
  type Inline,
} from './content.js';
import { canonical as canonicalJson } from './store.js';
import { leavesOf, parseBlocks, readAnchor, type Anchor, type Attrs, type Leaf } from './mdparse.js';

export interface Segment {
  /** The anchor that begins it; null for what comes before the first anchor. */
  readonly anchor: Anchor | null;
  readonly lines: string[];
}

const OPENER_RE =
  /^(?:(?:>[ \t]?)+(?:\[![A-Za-z]+\]|\*\*▸.*\*\*|\*\*Secret\*\*)|[ \t]*<!--\s+column\s+\d+\s+of\s+layout\b.*-->)[ \t]*$/;

/** Annotated Markdown cut into segments at its block anchors. */
export function segments(md: string): Segment[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: { anchor: Anchor | null; lines: string[] }[] = [{ anchor: null, lines: [] }];
  let fenced: string | null = null;
  for (const line of lines) {
    // Inside fenced code an anchor-like line is code.
    const f = /^[ \t]*(?:>[ \t]?)*[ \t]*(`{3,}|~{3,})/.exec(line);
    if (fenced === null && f) fenced = f[1]!;
    else if (fenced !== null && f && f[1]![0] === fenced[0] && f[1]!.length >= fenced.length) fenced = null;
    const a = fenced === null ? readAnchor(line) : null;
    if (a && a.uid !== null) {
      out.push({ anchor: a, lines: [] });
      continue;
    }
    out[out.length - 1]!.lines.push(line);
  }
  // The opening lines of a container, just before the next anchor, are dropped.
  for (let s = 0; s < out.length - 1; s++) {
    const ls = out[s]!.lines;
    let k = ls.length;
    while (k > 0 && /^[ \t]*$/.test(ls[k - 1]!)) k--;
    let j = k;
    while (j > 0 && OPENER_RE.test(ls[j - 1]!)) j--;
    if (j < k && (j === 0 || /^[ \t]*$/.test(ls[j - 1]!))) ls.splice(j);
  }
  if (out[0]!.lines.every((l) => /^[ \t]*$/.test(l)) && out.length > 1) out.shift();
  return out;
}

/** How many quote levels a block's containers put before its lines (a layout column puts none). */
export const quoteDepth = (frames: readonly Frame[] | undefined): number =>
  (frames ?? []).filter((f) => f.kind !== 'column').length;

/**
 * A block rebuilt to a shape (`shapeOf`) from what was parsed: the parsed words into the shape's runs. A table's rows
 * are matched cell by cell (padding cells must be empty). Null when the parsed block does not fit the shape.
 */
export function applyShape(c: BlockContent, shapeStr: string): BlockContent | null {
  let s: Record<string, unknown> & { type: string };
  try {
    s = JSON.parse(shapeStr) as typeof s;
  } catch {
    return null;
  }
  if (s.type === 'table' && c.type === 'table') {
    const shapeRows = s.rows as unknown[][];
    const width = Math.max(1, ...shapeRows.map((r) => r.length));
    let rows = c.rows;
    if (s.headerRow === true && c.headerRow !== true)
      rows = [Array.from({ length: width }, () => []), ...rows];
    if (s.headerRow !== true && c.headerRow === true) {
      // The head was written as a blank row only when the table had no header row.
      return null;
    }
    if (rows.length !== shapeRows.length) return null;
    const out: Inline[][][] = [];
    for (let i = 0; i < rows.length; i++) {
      const want = shapeRows[i]!.length;
      const r = rows[i]!;
      if (r.slice(want).some((cell) => cell.length > 0)) return null;
      const cells = r.slice(0, want);
      while (cells.length < want) cells.push([]);
      out.push(cells);
    }
    const built = { ...s, rows: out };
    const p = blockContentSchema.safeParse(built);
    return p.success ? p.data : null;
  }
  if (s.type === 'image' || s.type === 'rule' || s.type === 'map') {
    const p = blockContentSchema.safeParse(s);
    return p.success ? p.data : null;
  }
  return fromTokens(shapeStr, toTokens(c));
}

/**
 * The content a leaf makes as an anchored block, given the anchor's attributes and the quote depth its containers put
 * before it: a paragraph written one quote level deeper is a quote block; the anchor carries the containers, an image's
 * stored file, a collection's title and, where the Markdown alone would read differently, the block's whole shape.
 */
export function anchoredContent(leaf: Leaf | null, attrs: Attrs | null, depth: number): BlockContent {
  let c: BlockContent;
  if (!leaf) c = { type: 'paragraph', content: [] };
  else {
    c = leaf.content;
    const extra = leaf.levels.slice(depth);
    if (extra.length === 1 && extra[0]!.kind === 'quote' && c.type === 'paragraph')
      c = { type: 'quote', content: c.content };
  }
  const shapeFrames = attrs?.shape
    ? ((JSON.parse(attrs.shape) as { frames?: Frame[] }).frames ?? undefined)
    : undefined;
  const frames = attrs?.frames ?? shapeFrames;
  if (c.type === 'image' && attrs?.img) {
    const { source: _s, state: _st, ...rest } = c;
    void _s;
    void _st;
    const img = attrs.img;
    c = {
      ...rest,
      type: 'image',
      state: img.state ?? (img.file ? 'local' : 'awaiting_download'),
      ...(img.source !== undefined ? { source: img.source } : {}),
      ...(img.asset !== undefined ? { asset: img.asset } : {}),
      ...(img.file !== undefined ? { file: img.file } : {}),
      ...(img.image !== undefined ? { image: img.image } : {}),
      ...(img.width !== undefined ? { width: img.width } : {}),
    };
  }
  if (c.type === 'list' && attrs?.collection) c = { ...c, collection: attrs.collection };
  if (attrs?.shape) {
    const shaped = applyShape(c, attrs.shape);
    if (shaped) c = shaped;
  }
  const { frames: _f, ...bare } = c;
  void _f;
  return frames && frames.length ? { ...bare, frames } : bare;
}

/** Whether two blocks read the same (their normal forms are equal). */
export function sameContent(a: BlockContent, b: BlockContent): boolean {
  return canonicalJson(normalContent(a)) === canonicalJson(normalContent(b));
}

/** The leaves of a segment's lines. */
export function segmentLeaves(seg: Segment): Leaf[] {
  return leavesOf(parseBlocks(seg.lines));
}
