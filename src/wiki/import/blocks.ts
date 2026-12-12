/**
 * W2a (ADR 0105): LegendKeeper's blocks in the wiki's block schema (content v2, src/wiki/content.ts).
 *
 * - Paragraphs, headings, code, rules and images map one to one. An image keeps its LegendKeeper address and asset and
 *   is `awaiting_download` until W2b fetches it.
 * - A list (bullet, ordered or task) is one wiki block holding its items and their nested lists. An item's first
 *   paragraph is its text; a further paragraph joins it after a line break; anything else inside an item is read as its
 *   plain text and counted.
 * - A table is one wiki block of rows of cells; a cell's paragraphs join with line breaks. Merged cells keep their text
 *   in the first cell and are counted.
 * - Containers (quote, callout, expand, secret, layout columns) do not become blocks: each block inside keeps its own
 *   identity and records the containers it sat in as frames, outermost first.
 * - A key-value block becomes a two-column table, a link block a paragraph holding its mention, a collection a list of
 *   mentions. Embeds, map blocks, meters, infoboxes, text fields, `unsupported` blocks and kinds this code does not
 *   know are not imported: each is listed in the report with its reason, never dropped silently.
 * - Runs: text with its marks (bold, italic, strike, code, underline, subscript, superscript) and its link (an external
 *   link stays a link; an `lk://` link to a page is a mention); a mention resolves to the entity its page belongs to,
 *   keeping the words written; an unresolved one keeps its words as text and is listed; a line break stays one. Text
 *   colour and highlight have no wiki mark yet and are counted.
 *
 * Block identity: LegendKeeper's block id where it is usable (safe characters, unique in its document), else the
 * block's position (`#0.3.1`). The wiki block's uid is derived from the document id and that key, so the same snapshot
 * gives the same uids; the key ↔ uid map is recorded both ways for W6.
 */
import { createHash } from 'node:crypto';
import { blockIdCounts, SAFE_ID_RE } from '../../markdown/model.js';
import type { BlockContent, Frame, Inline, ListContent, ListItem, Mark } from '../content.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** A deterministic uid of a kind from a key (sha-256, Crockford base 32, 16 characters). */
export function derivedUid(kind: 'e' | 'f' | 'b' | 'd' | 'w', key: string): string {
  const h = createHash('sha256').update(key).digest();
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of h) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5 && out.length < 16) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    if (out.length >= 16) break;
  }
  return `${kind}_${out}`;
}

/** What a mention's page resolves to: the entity it belongs to (and its current name), or null. */
export type Resolver = (resourceId: string) => { entity: string; name: string } | null;

export interface ConvertedBlock {
  /** LegendKeeper's block id, or `#<path>` (its position) when the id is missing, unsafe or repeated. */
  readonly key: string;
  readonly content: BlockContent;
  /** Sub-blocks inside the wiki block (list items, table rows and cells): their keys and paths. */
  readonly parts: readonly { readonly key: string; readonly path: string }[];
}

/** What the conversion could not carry, counted; the report lists them per page. */
export interface ConvertStats {
  blocks: number;
  /** Blocks not imported, by kind, with the reason. */
  notImported: Map<string, { reason: string; count: number }>;
  /** Text marks with no wiki mark (colour, highlight). */
  droppedMarks: Map<string, number>;
  /** Content flattened into a list item or a table cell as plain text, by kind. */
  flattened: Map<string, number>;
  mergedCells: number;
  mentions: number;
  mentionsResolved: number;
  unresolved: { resourceId: string; words: string }[];
  images: number;
  links: number;
  /** `lk://` links to pages that became mentions. */
  pageLinks: number;
}

export const newStats = (): ConvertStats => ({
  blocks: 0,
  notImported: new Map(),
  droppedMarks: new Map(),
  flattened: new Map(),
  mergedCells: 0,
  mentions: 0,
  mentionsResolved: 0,
  unresolved: [],
  images: 0,
  links: 0,
  pageLinks: 0,
});

const bump = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

const NOT_IMPORTED: Readonly<Record<string, string>> = {
  embed: 'an embedded player: the wiki has no embed block yet (W4 decides)',
  map: 'a map block: maps arrive in W5',
  meter: 'a meter: the wiki has no meter block',
  infobox: 'an infobox block inside a document: the wiki holds world facts as facts, not as a block',
  textField: 'a text field block: the wiki has no form fields',
  unsupported: 'content the LegendKeeper API cannot show (kept in LegendKeeper)',
};

const CONTAINERS = new Set(['quote', 'callout', 'expand', 'secret', 'layout', 'layoutColumn']);
const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);

const MARK_KEYS: readonly Mark[] = ['bold', 'italic', 'strike', 'code', 'underline', 'sub', 'sup'];

/** `lk://` links that name a page: `lk://resources/<id>`, `lk://<id>`, with an optional document after. */
function pageOfLink(href: string): string | null {
  const m = /^lk:\/\/(?:resources?\/)?([A-Za-z0-9_-]+)/i.exec(href);
  return m ? m[1]! : null;
}

/** LegendKeeper runs as wiki inlines (marks, links, mentions and breaks; neighbours with the same marks merged). */
export function convertRuns(runs: unknown, resolve: Resolver, stats: ConvertStats): Inline[] {
  const out: Inline[] = [];
  const push = (i: Inline) => {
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
  const mention = (resourceId: string, words: string) => {
    stats.mentions++;
    const r = resolve(resourceId);
    if (r) {
      stats.mentionsResolved++;
      push({ type: 'mention', entity: r.entity, words: words !== '' ? words : r.name });
    } else {
      stats.unresolved.push({ resourceId, words });
      if (words !== '') push({ type: 'text', text: words });
    }
  };
  if (!Array.isArray(runs)) return out;
  for (const r of runs) {
    if (!isObj(r)) continue;
    if (isObj(r.mention)) {
      const m = r.mention;
      const words = str(m.text) ?? str(m.name) ?? '';
      if (typeof m.resourceId === 'string') mention(m.resourceId, words);
      else if (words !== '') push({ type: 'text', text: words });
      continue;
    }
    if (r.break === true) {
      out.push({ type: 'break' });
      continue;
    }
    const text = str(r.text);
    if (text === null || text === '') continue;
    const link = str(r.link);
    if (link !== null && /^lk:/i.test(link)) {
      const page = pageOfLink(link);
      if (page) {
        stats.pageLinks++;
        mention(page, text);
        continue;
      }
    }
    const marks = MARK_KEYS.filter((k) => r[k] === true);
    if (typeof r.color === 'string') bump(stats.droppedMarks, 'colour');
    if (typeof r.highlight === 'string') bump(stats.droppedMarks, 'highlight');
    if (link !== null && link !== '') stats.links++;
    push({
      type: 'text',
      text,
      ...(marks.length ? { marks } : {}),
      ...(link !== null && link !== '' ? { href: link } : {}),
    });
  }
  return out;
}

/** The plain text of any block tree (for content flattened into an item or a cell). */
function deepText(b: unknown): string {
  if (!isObj(b)) return '';
  const own = Array.isArray(b.content)
    ? (b.content as unknown[])
        .map((r) =>
          isObj(r)
            ? typeof r.text === 'string'
              ? r.text
              : isObj(r.mention)
                ? (str(r.mention.text) ?? str(r.mention.name) ?? '')
                : ''
            : '',
        )
        .join('')
    : typeof b.text === 'string'
      ? b.text
      : '';
  const kids = Array.isArray(b.children)
    ? (b.children as unknown[]).map(deepText).filter((t) => t !== '')
    : [];
  return [own, ...kids].filter((t) => t !== '').join(' ');
}

interface Ctx {
  readonly resolve: Resolver;
  readonly stats: ConvertStats;
  readonly ids: ReadonlyMap<string, number>;
  readonly assetOf: (url: string) => string | null;
  readonly out: ConvertedBlock[];
}

const keyOf = (b: Obj, path: string, ids: ReadonlyMap<string, number>): string => {
  const id = str(b.id);
  return id !== null && SAFE_ID_RE.test(id) && ids.get(id) === 1 ? id : `#${path}`;
};

/** Paragraph runs joined by line breaks (a cell's or an item's further paragraphs). */
function joinRuns(parts: Inline[][]): Inline[] {
  const out: Inline[] = [];
  for (const p of parts) {
    if (p.length === 0) continue;
    if (out.length) out.push({ type: 'break' });
    out.push(...p);
  }
  return out;
}

/** The inline content of a container's children (an item's or a cell's), with what does not fit counted. */
function flatRuns(
  children: unknown[],
  ctx: Ctx,
  where: string,
  nest?: { lists: ListContent[]; lkPath: string; wikiPath: string; parts: { key: string; path: string }[] },
): Inline[] {
  const parts: Inline[][] = [];
  children.forEach((c, i) => {
    if (!isObj(c)) return;
    const kind = str(c.kind) ?? 'unknown';
    if (kind === 'paragraph' || kind === 'heading' || kind === 'taskItem') {
      parts.push(convertRuns(c.content, ctx.resolve, ctx.stats));
      if (kind === 'heading') bump(ctx.stats.flattened, `heading in ${where}`);
    } else if (nest && LISTS.has(kind)) {
      nest.lists.push(
        listOf(c, ctx, `${nest.lkPath}/${i}`, `${nest.wikiPath}.children.${nest.lists.length}`, nest.parts),
      );
    } else {
      const t = deepText(c);
      bump(ctx.stats.flattened, `${kind} in ${where}`);
      if (t !== '') parts.push([{ type: 'text', text: t }]);
    }
  });
  return joinRuns(parts);
}

function listOf(
  b: Obj,
  ctx: Ctx,
  lkPath: string,
  wikiPath: string,
  parts: { key: string; path: string }[],
): ListContent {
  const kind = str(b.kind)!;
  const task = kind === 'taskList';
  const items: ListItem[] = [];
  const kids = Array.isArray(b.children) ? (b.children as unknown[]) : [];
  kids.forEach((c, i) => {
    if (!isObj(c)) return;
    const itemPath = `${wikiPath}${wikiPath ? '.' : ''}items.${items.length}`;
    parts.push({ key: keyOf(c, `${lkPath}/${i}`, ctx.ids), path: itemPath });
    const nest = { lists: [] as ListContent[], lkPath: `${lkPath}/${i}`, wikiPath: itemPath, parts };
    const children = nest.lists;
    let content: Inline[];
    if (task || str(c.kind) === 'taskItem') {
      content = convertRuns(c.content, ctx.resolve, ctx.stats);
      if (Array.isArray(c.children)) {
        const more = flatRuns(c.children as unknown[], ctx, 'a task', nest);
        if (more.length) content = joinRuns([content, more]);
      }
    } else {
      content = flatRuns(
        Array.isArray(c.children) ? (c.children as unknown[]) : [],
        ctx,
        'a list item',
        nest,
      );
    }
    items.push({
      content,
      ...(task ? { checked: c.checked === true } : {}),
      ...(children.length ? { children } : {}),
    });
  });
  const start =
    typeof b.start === 'number' && Number.isInteger(b.start) && b.start >= 0 ? b.start : undefined;
  return {
    ordered: kind === 'orderedList',
    ...(kind === 'orderedList' && start !== undefined && start !== 1 ? { start } : {}),
    ...(task ? { task: true } : {}),
    items: items.length ? items : [{ content: [] }],
  };
}

function emit(
  ctx: Ctx,
  key: string,
  content: BlockContent,
  frames: Frame[],
  parts: { key: string; path: string }[] = [],
) {
  ctx.stats.blocks++;
  ctx.out.push({ key, content: frames.length ? { ...content, frames } : content, parts });
}

function notImported(ctx: Ctx, kind: string, reason: string) {
  const had = ctx.stats.notImported.get(kind);
  ctx.stats.notImported.set(kind, { reason, count: (had?.count ?? 0) + 1 });
}

function block(b: unknown, path: string, frames: Frame[], ctx: Ctx): void {
  if (!isObj(b)) return;
  const kind = str(b.kind) ?? 'unknown';
  const key = keyOf(b, path, ctx.ids);
  const kids = Array.isArray(b.children) ? (b.children as unknown[]) : [];
  switch (kind) {
    case 'paragraph':
      emit(ctx, key, { type: 'paragraph', content: convertRuns(b.content, ctx.resolve, ctx.stats) }, frames);
      return;
    case 'heading': {
      const level = typeof b.level === 'number' ? Math.min(6, Math.max(1, Math.round(b.level))) : 2;
      emit(
        ctx,
        key,
        { type: 'heading', level, content: convertRuns(b.content, ctx.resolve, ctx.stats) },
        frames,
      );
      return;
    }
    case 'code':
      emit(
        ctx,
        key,
        {
          type: 'code',
          text: str(b.text) ?? '',
          ...(str(b.language) ? { language: str(b.language)! } : {}),
        },
        frames,
      );
      return;
    case 'rule':
      emit(ctx, key, { type: 'rule' }, frames);
      return;
    case 'image': {
      const url = str(b.url) ?? str(b.src);
      if (!url) {
        notImported(ctx, 'image', 'an image with no address');
        return;
      }
      ctx.stats.images++;
      const asset = ctx.assetOf(url);
      emit(
        ctx,
        key,
        {
          type: 'image',
          source: url,
          state: 'awaiting_download',
          ...(asset ? { asset } : {}),
          ...(str(b.alt) ? { alt: str(b.alt)! } : {}),
          ...(str(b.title) ? { title: str(b.title)! } : {}),
          ...(typeof b.width === 'number' ? { width: b.width } : {}),
        },
        frames,
      );
      return;
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      const parts: { key: string; path: string }[] = [];
      const l = listOf(b, ctx, path, '', parts);
      emit(ctx, key, { type: 'list', ...l }, frames, parts);
      return;
    }
    case 'table': {
      const parts: { key: string; path: string }[] = [];
      const rows: Inline[][][] = [];
      let headerRow = true;
      kids.forEach((r, ri) => {
        if (!isObj(r)) return;
        const cells: Inline[][] = [];
        parts.push({ key: keyOf(r, `${path}/${ri}`, ctx.ids), path: `rows.${rows.length}` });
        const cellKids = Array.isArray(r.children) ? (r.children as unknown[]) : [];
        cellKids.forEach((c, ci) => {
          if (!isObj(c)) return;
          parts.push({
            key: keyOf(c, `${path}/${ri}/${ci}`, ctx.ids),
            path: `rows.${rows.length}.${cells.length}`,
          });
          if (
            (typeof c.colspan === 'number' && c.colspan > 1) ||
            (typeof c.rowspan === 'number' && c.rowspan > 1)
          )
            ctx.stats.mergedCells++;
          if (rows.length === 0 && c.header !== true) headerRow = false;
          cells.push(
            flatRuns(Array.isArray(c.children) ? (c.children as unknown[]) : [], ctx, 'a table cell'),
          );
        });
        if (cells.length === 0) cells.push([]);
        rows.push(cells);
      });
      if (rows.length === 0) {
        notImported(ctx, 'table', 'a table with no rows');
        return;
      }
      emit(ctx, key, { type: 'table', rows, ...(headerRow ? { headerRow: true } : {}) }, frames, parts);
      return;
    }
    case 'keyValue': {
      const rows = (Array.isArray(b.rows) ? (b.rows as unknown[]) : [])
        .filter(isObj)
        .map((r) => [
          [{ type: 'text', text: str(r.key) ?? '' }].filter((x) => x.text !== '') as Inline[],
          convertRuns(r.content, ctx.resolve, ctx.stats),
        ]);
      if (rows.length === 0) {
        notImported(ctx, 'keyValue', 'a key-value block with no rows');
        return;
      }
      emit(ctx, key, { type: 'table', rows }, frames);
      return;
    }
    case 'resourceLink':
    case 'resourceCollection': {
      const ids =
        kind === 'resourceLink'
          ? [str(b.resourceId)].filter((x): x is string => x !== null)
          : (Array.isArray(b.items) ? (b.items as unknown[]) : [])
              .filter(isObj)
              .map((i) => str(i.resourceId))
              .filter((x): x is string => x !== null);
      const runs = ids.map((id) => convertRuns([{ mention: { resourceId: id } }], ctx.resolve, ctx.stats));
      const nonEmpty = runs.filter((r) => r.length > 0);
      if (nonEmpty.length === 0) {
        notImported(
          ctx,
          kind,
          kind === 'resourceLink'
            ? 'a link block to a page not imported'
            : 'a collection of pages not imported',
        );
        return;
      }
      if (kind === 'resourceLink') emit(ctx, key, { type: 'paragraph', content: nonEmpty[0]! }, frames);
      else
        emit(
          ctx,
          key,
          { type: 'list', ordered: false, items: nonEmpty.map((content) => ({ content })) },
          frames,
        );
      return;
    }
    default:
      break;
  }
  if (CONTAINERS.has(kind)) {
    if (kind === 'layout') {
      kids.forEach((col, i) => {
        if (!isObj(col)) return;
        const frame: Frame = {
          kind: 'column',
          key: keyOf(col, `${path}/${i}`, ctx.ids),
          column: i,
          layout: key,
        };
        const inner = Array.isArray(col.children) ? (col.children as unknown[]) : [];
        inner.forEach((c, j) => block(c, `${path}/${i}/${j}`, [...frames, frame], ctx));
      });
      return;
    }
    const frame: Frame = {
      kind: kind === 'layoutColumn' ? 'column' : (kind as Frame['kind']),
      key,
      ...(kind === 'callout' && str(b.tone) ? { tone: str(b.tone)! } : {}),
      ...(kind === 'expand' ? { title: str(b.title) ?? '' } : {}),
    };
    kids.forEach((c, i) => block(c, `${path}/${i}`, [...frames, frame], ctx));
    // A quote LegendKeeper holds with inline content of its own (older pages).
    if (kids.length === 0 && Array.isArray(b.content))
      emit(
        ctx,
        `${key}#text`,
        { type: 'paragraph', content: convertRuns(b.content, ctx.resolve, ctx.stats) },
        [...frames, frame],
      );
    return;
  }
  notImported(ctx, kind, NOT_IMPORTED[kind] ?? `a “${kind}” block, a kind the import does not know`);
}

/**
 * A LegendKeeper document's blocks as wiki blocks, in order. `assetOf` gives an image address's asset id (from the
 * manifest's image list) where known.
 */
export function convertBlocks(
  blocks: readonly unknown[],
  resolve: Resolver,
  stats: ConvertStats,
  assetOf: (url: string) => string | null = () => null,
): ConvertedBlock[] {
  const ctx: Ctx = { resolve, stats, ids: blockIdCounts(blocks), assetOf, out: [] };
  blocks.forEach((b, i) => block(b, String(i), [], ctx));
  return ctx.out;
}
