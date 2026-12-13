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
 *   mentions marked as converted from a collection (W2a.2), unless it is LegendKeeper's automatic list of the page's
 *   children (navigation, counted with its evidence). A mention of a page imported as a wiki-level document (a guide,
 *   a narrative planning page) stays a link to that document. Embeds, map blocks, meters, infoboxes, text fields, `unsupported` blocks and kinds this code does not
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
import { imageUrlOf } from '../images/store.js';
import { viewHref, type WikiView } from '../views.js';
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

/**
 * What a mention's page resolves to: the entity it belongs to (and its current name), or (W2a.2) the wiki-level
 * document it became (a guide or a narrative planning page: a link to that document), or null. `documentId`: the
 * LegendKeeper document the reference named, where it named one.
 */
export type Resolver = (
  resourceId: string,
  documentId?: string | null,
) =>
  | { entity: string; name: string }
  | { document: string; name: string }
  /** W2b (ADR 0108): a generated view of the wiki (the chronology), linked by its address with the words kept. */
  | { view: WikiView; name: string }
  | null;

/** W2a.2: the address a link to a wiki-level document takes (`wiki_read` reads it by the uid). */
export const documentHref = (uid: string): string => `wiki:document/${uid}`;

/**
 * W2a.2 (ADR 0107): what a body collection (a block listing pages) is. `navigation`: LegendKeeper's automatic list of
 * the page's children, dropped as navigation, with the evidence; null: a set of pages, converted to a list of mentions.
 */
export type CollectionJudge = (c: {
  readonly items: readonly string[];
  readonly filter: unknown;
}) => { navigation: string } | null;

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
  /** W2b: images that point at a local file. */
  localImages: number;
  /**
   * W2b.1: LegendKeeper image addresses written in the content's words (a pasted address in text, a link's target),
   * rewritten to the wiki's own image where it holds the asset. One left (not held) is counted by the completeness
   * report.
   */
  proseAddresses: number;
  links: number;
  /** `lk://` links to pages that became mentions. */
  pageLinks: number;
  /** W2a.2: mentions of pages imported as wiki-level documents, kept as links to those documents. */
  documentLinks: number;
  /** W2b: mentions and page links resolved to a generated view (the chronology), kept as links with their words. */
  viewLinks: number;
  /** W2a.2: body collections converted to lists of mentions, and dropped as navigation (with the evidence). */
  collections: { converted: number; items: number; navigation: Map<string, number> };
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
  localImages: 0,
  proseAddresses: 0,
  links: 0,
  pageLinks: 0,
  documentLinks: 0,
  viewLinks: 0,
  collections: { converted: 0, items: 0, navigation: new Map() },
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
  const mention = (resourceId: string, words: string, documentId: string | null = null) => {
    stats.mentions++;
    const r = resolve(resourceId, documentId);
    if (r && 'view' in r) {
      stats.mentionsResolved++;
      stats.viewLinks++;
      push({ type: 'text', text: words !== '' ? words : r.name, href: viewHref(r.view) });
    } else if (r && 'document' in r) {
      stats.mentionsResolved++;
      stats.documentLinks++;
      push({ type: 'text', text: words !== '' ? words : r.name, href: documentHref(r.document) });
    } else if (r) {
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
      if (typeof m.resourceId === 'string') mention(m.resourceId, words, str(m.documentId));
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

/** W2b: the wiki's own copy of an image address (its stored file's fingerprint and its image entity's uid), if held. */
export type LocalImageOf = (url: string) => { readonly file: string; readonly image: string } | null;

interface Ctx {
  readonly resolve: Resolver;
  readonly stats: ConvertStats;
  readonly ids: ReadonlyMap<string, number>;
  readonly assetOf: (url: string) => string | null;
  readonly localOf: LocalImageOf;
  readonly judge: CollectionJudge;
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
      // W2b (ADR 0108): an image the wiki holds points at its stored file and image entity, and keeps no LegendKeeper
      // address; one not held yet still awaits download and keeps it.
      const local = ctx.localOf(url);
      if (local) ctx.stats.localImages++;
      emit(
        ctx,
        key,
        {
          type: 'image',
          ...(local
            ? { state: 'local', file: local.file, image: local.image }
            : { source: url, state: 'awaiting_download' }),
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
      const items = (
        kind === 'resourceLink'
          ? [{ resourceId: str(b.resourceId), documentId: str(b.documentId) }]
          : (Array.isArray(b.items) ? (b.items as unknown[]) : [])
              .filter(isObj)
              .map((i) => ({ resourceId: str(i.resourceId), documentId: str(i.documentId) }))
      ).filter((i): i is { resourceId: string; documentId: string | null } => i.resourceId !== null);
      if (kind === 'resourceCollection') {
        // W2a.2 (ADR 0107): LegendKeeper's automatic list of the page's children is navigation; any other collection
        // is a set of pages, kept as a list of mentions marked as converted from a collection.
        const nav = ctx.judge({ items: items.map((i) => i.resourceId), filter: b.filter ?? null });
        if (nav) {
          bump(ctx.stats.collections.navigation, nav.navigation);
          return;
        }
        if (items.length === 0) {
          notImported(
            ctx,
            kind,
            b.filter !== undefined && b.filter !== null
              ? 'a filtered collection whose items LegendKeeper computes (the snapshot holds none)'
              : 'an empty collection',
          );
          return;
        }
      }
      const runs = items.map((i) =>
        convertRuns(
          [{ mention: { resourceId: i.resourceId, documentId: i.documentId } }],
          ctx.resolve,
          ctx.stats,
        ),
      );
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
      else {
        ctx.stats.collections.converted++;
        ctx.stats.collections.items += nonEmpty.length;
        const title = str(b.title);
        emit(
          ctx,
          key,
          {
            type: 'list',
            ordered: false,
            items: nonEmpty.map((content) => ({ content })),
            collection: title && b.isTitleHidden !== true ? { title } : {},
          },
          frames,
        );
      }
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
  judge: CollectionJudge = () => null,
  localOf: LocalImageOf = () => null,
): ConvertedBlock[] {
  const ctx: Ctx = { resolve, stats, ids: blockIdCounts(blocks), assetOf, localOf, judge, out: [] };
  blocks.forEach((b, i) => block(b, String(i), [], ctx));
  return ctx.out.map((b) => rewriteAddresses(b, localOf, stats));
}

const ADDRESS_RE = /https?:\/\/[^\s<>"'()[\]{}]+/giu;

/**
 * W2b.1: each LegendKeeper image address in some words that the wiki holds, as the wiki's own address (`/wiki-images/…`);
 * a full stop or comma after an address is kept after it. W2b.2 (ADR 0110): shared with the shadow comparison, which
 * applies it to LegendKeeper's side before comparing. `onRewrite` is called once for each address rewritten.
 */
export function rewriteImageAddresses(
  text: string,
  localOf: LocalImageOf,
  onRewrite: () => void = () => {},
): string {
  if (!text.includes('://')) return text;
  return text.replace(ADDRESS_RE, (whole) => {
    // A sentence's full stop or comma after the address is not part of it.
    const url = whole.replace(/[.,;:!?]+$/u, '');
    const local = localOf(url);
    if (!local) return whole;
    onRewrite();
    return `${imageUrlOf(local.file)}${whole.slice(url.length)}`;
  });
}

/**
 * W2b.1: a LegendKeeper image address in a block's words (its text, a link's target, a caption) becomes the wiki's own
 * address for the image (`/wiki-images/…`) where the wiki holds the asset; the words around it are kept as they are.
 * An image block's own `source` (an image still awaiting download) is left alone: it is state, not words.
 */
export function rewriteAddresses(
  b: ConvertedBlock,
  localOf: LocalImageOf,
  stats: ConvertStats,
): ConvertedBlock {
  if (b.content.type === 'image') return b;
  let changed = false;
  const fix = (text: string): string =>
    rewriteImageAddresses(text, localOf, () => {
      changed = true;
      stats.proseAddresses++;
    });
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.includes('://') ? fix(v) : v;
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const content = walk(b.content) as BlockContent;
  return changed ? { ...b, content } : b;
}
