/**
 * Block content in our own schema (W1, design topic 5A; ADR 0104 decision 7). The minimal W1 set: paragraph, heading,
 * list, quote and table blocks, whose text is a run of inlines: text (with marks and an optional link), mentions and
 * fact references. The editor (W4) builds on this schema; it changes only through migrations we write and test, and
 * there is no "unsupported" kind: content that does not fit is refused, never stored half-understood.
 *
 * - A mention stores the entity it points to, the words written and `follow` (off by default): the words follow the
 *   entity's current name only when `follow` is on, so a rename never rewrites historical wording (topic 1C).
 * - A fact reference stores the fact; its words are rendered from the fact (W4).
 */
import * as z from 'zod';
import { dateSpecSchema, type DateSpec } from './dates.js';
import type { LaneSpec } from './timeline-lanes.js';
import { laneSpecSchema, TIMELINE_LANES_MAX } from './timeline-spec.js';

/** W1's marks, and W2a's (ADR 0105): underline, subscript and superscript, which LegendKeeper's runs carry. */
export const MARKS = ['bold', 'italic', 'strike', 'code', 'underline', 'sub', 'sup'] as const;
export type Mark = (typeof MARKS)[number];
/** W4h (ADR 0147): the marks a mention may carry (every mark but code). */
export type MentionMark = Exclude<Mark, 'code'>;

const textInline = z
  .object({
    type: z.literal('text'),
    text: z.string().min(1),
    marks: z.array(z.enum(MARKS)).optional(),
    href: z.string().min(1).optional(),
  })
  .strict();
const mentionInline = z
  .object({
    type: z.literal('mention'),
    entity: z.string().min(1),
    words: z.string().min(1),
    follow: z.boolean().optional(),
    /**
     * W4h (ADR 0147, FB-064): the marks its words carry (“**[[Mehrana al-Azraq]]**”): a name linked in place keeps the
     * bold or italic it was written in. Code is never a mention's mark.
     */
    marks: z.array(z.enum(MARKS).exclude(['code'])).optional(),
  })
  .strict();
const factInline = z.object({ type: z.literal('fact'), fact: z.string().min(1) }).strict();
/** A line break inside a run (W2a: LegendKeeper's `{break: true}`). */
const breakInline = z.object({ type: z.literal('break') }).strict();

export const inlineSchema = z.discriminatedUnion('type', [
  textInline,
  mentionInline,
  factInline,
  breakInline,
]);
export type Inline = z.infer<typeof inlineSchema>;
const inlines = z.array(inlineSchema);

/**
 * W2a (ADR 0105): the containers a block sits in, outermost first. LegendKeeper nests blocks in quotes, callouts,
 * expands, secrets and layout columns; the wiki keeps each block addressable on its own (an edit targets a block, design
 * 5B) and records the containers it sat in as frames, so nothing of their meaning is lost: consecutive blocks with the
 * same frame key are one container. `key` tells two neighbouring containers apart.
 */
export const frameSchema = z
  .object({
    kind: z.enum(['quote', 'callout', 'expand', 'secret', 'column']),
    key: z.string().min(1),
    /** A callout's tone (info, note, success, warning, error, custom). */
    tone: z.string().min(1).optional(),
    /** An expand's title. */
    title: z.string().optional(),
    /** A column's place in its layout (0-based) and the layout's key. */
    column: z.number().int().min(0).optional(),
    layout: z.string().min(1).optional(),
  })
  .strict();
export type Frame = z.infer<typeof frameSchema>;
const frames = z.array(frameSchema).min(1).optional();

/** A list (W2a: nested lists, task lists and a start number). W1's items (runs of inlines) are read as `{content}`. */
export interface ListContent {
  ordered: boolean;
  start?: number | undefined;
  task?: boolean | undefined;
  items: ListItem[];
}
export interface ListItem {
  content: Inline[];
  checked?: boolean | undefined;
  children?: ListContent[] | undefined;
}
const listItemSchema: z.ZodType<ListItem> = z.lazy(() =>
  z.preprocess(
    (v) => (Array.isArray(v) ? { content: v } : v),
    z
      .object({
        content: inlines,
        checked: z.boolean().optional(),
        children: z.array(listSchema).min(1).optional(),
      })
      .strict(),
  ),
);
const listSchema: z.ZodType<ListContent> = z.lazy(() =>
  z
    .object({
      ordered: z.boolean(),
      start: z.number().int().min(0).optional(),
      task: z.boolean().optional(),
      items: z.array(listItemSchema).min(1),
    })
    .strict(),
);

export const IMAGE_STATES = ['awaiting_download', 'local'] as const;

export const blockContentSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('paragraph'), content: inlines, frames }).strict(),
    z
      .object({ type: z.literal('heading'), level: z.number().int().min(1).max(6), content: inlines, frames })
      .strict(),
    z.object({ type: z.literal('quote'), content: inlines, frames }).strict(),
    z
      .object({
        type: z.literal('list'),
        ordered: z.boolean(),
        start: z.number().int().min(0).optional(),
        task: z.boolean().optional(),
        items: z.array(listItemSchema).min(1),
        /**
         * W2a.2 (ADR 0107): the list was a LegendKeeper collection (a block listing pages), converted to mentions of the
         * listed pages' entities so the set survives; its title, when it had one.
         */
        collection: z.object({ title: z.string().optional() }).strict().optional(),
        frames,
      })
      .strict(),
    z
      .object({
        type: z.literal('table'),
        rows: z.array(z.array(inlines).min(1)).min(1),
        /** W2a: the first row is a header row. */
        headerRow: z.boolean().optional(),
        frames,
      })
      .strict(),
    /** W2a: code, its text verbatim. */
    z
      .object({ type: z.literal('code'), language: z.string().min(1).optional(), text: z.string(), frames })
      .strict(),
    /** W2a: a horizontal rule. */
    z.object({ type: z.literal('rule'), frames }).strict(),
    /**
     * W2a: an image. Until it is held locally, it refers to its LegendKeeper asset (`source`, the asset's address) and is
     * `awaiting_download`. W2b (ADR 0108): once held, it is `local`: `file` is the stored WebP's fingerprint and `image`
     * the image entity's uid, and the LegendKeeper address is gone (`source` is kept only while awaiting).
     */
    z
      .object({
        type: z.literal('image'),
        source: z.string().min(1).optional(),
        asset: z.string().min(1).optional(),
        state: z.enum(IMAGE_STATES),
        file: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
        image: z.string().min(1).optional(),
        alt: z.string().optional(),
        title: z.string().optional(),
        width: z.number().optional(),
        frames,
      })
      .strict(),
    /**
     * W5b.2 (ADR 0141): a timeline drawn in the document, read-only: a saved timeline (`timeline`, its uid), or the
     * block's own lanes and range. The range is kept as calendar dates; a date as written (`string`) is what the
     * Markdown parser reads before the wiki reads it in the calendar, and is never stored.
     */
    z
      .object({
        type: z.literal('timeline'),
        timeline: z.string().min(1).optional(),
        lanes: z.array(laneSpecSchema).min(1).max(TIMELINE_LANES_MAX).optional(),
        from: z.union([dateSpecSchema, z.string().min(1).max(200)]).optional(),
        to: z.union([dateSpecSchema, z.string().min(1).max(200)]).optional(),
        caption: z.string().max(2000).optional(),
        frames,
      })
      .strict(),
    /**
     * W5c.2 (ADR 0143): a map shown in a document, read-only, with "Open map". `map` is the map's entity; the view is
     * optional: the date it is shown as of (as written, read by the calendar when it is written), its centre (pixels of
     * the base image), its zoom (1 shows the whole map) and the layers shown (by name; absent: all).
     */
    z
      .object({
        type: z.literal('map'),
        map: z.string().regex(/^e_[0-9a-z]{16}$/),
        caption: z.string().max(500).optional(),
        date: z.string().min(1).max(100).optional(),
        centre: z.tuple([z.number().finite().min(0), z.number().finite().min(0)]).optional(),
        zoom: z.number().finite().min(0.01).max(1000).optional(),
        layers: z.array(z.string().min(1).max(100)).max(30).optional(),
        frames,
      })
      .strict(),
  ])
  .superRefine((c, ctx) => {
    if (c.type === 'timeline') {
      if ((c.timeline === undefined) === (c.lanes === undefined))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'A timeline block shows either a saved timeline or its own lanes, not both.',
          path: ['timeline'],
        });
      if (c.timeline !== undefined && (c.from !== undefined || c.to !== undefined))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'A saved timeline keeps its own range: only a block’s own lanes take a range.',
          path: ['from'],
        });
      return;
    }
    if (c.type !== 'image') return;
    if (c.state === 'local' && !c.file)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A local image names its stored file.',
        path: ['file'],
      });
    if (c.state === 'awaiting_download' && !c.source)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'An image awaiting download names its source.',
        path: ['source'],
      });
  });
export type BlockContent = z.infer<typeof blockContentSchema>;

/** A list's items, depth first: each item's own run, then its nested lists' (reading order). */
function listRuns(items: readonly ListItem[], out: Inline[][]): void {
  for (const it of items) {
    out.push(it.content);
    for (const l of it.children ?? []) listRuns(l.items, out);
  }
}

/** Every run of inlines in a block, in reading order (a list's items depth first, a table's cells row by row). */
export function runsOf(c: BlockContent): Inline[][] {
  switch (c.type) {
    case 'paragraph':
    case 'heading':
    case 'quote':
      return [c.content];
    case 'list': {
      const out: Inline[][] = [];
      listRuns(c.items, out);
      return out;
    }
    case 'table':
      return c.rows.flat();
    case 'code':
      return c.text === '' ? [[]] : [[{ type: 'text', text: c.text }]];
    case 'rule':
    case 'image':
    case 'timeline':
    case 'map':
      return [];
  }
}

const runText = (run: readonly Inline[]) =>
  run
    .map((i) =>
      i.type === 'text' ? i.text : i.type === 'mention' ? i.words : i.type === 'break' ? '\n' : '',
    )
    .join('');

/** Plain text of a block (the full-text index's column): inline words joined; runs on separate lines; an image's alt. */
export function plainText(c: BlockContent): string {
  if (c.type === 'image') return [c.alt, c.title].filter((x): x is string => !!x).join('\n');
  if (c.type === 'timeline') return c.caption ?? '';
  if (c.type === 'map') return c.caption ?? '';
  if (c.type === 'code') return c.text;
  return runsOf(c).map(runText).join('\n');
}

/** The entities and facts a block refers to (the reference index), de-duplicated. */
export function referencesOf(c: BlockContent): { entities: string[]; facts: string[] } {
  const entities = new Set<string>();
  const facts = new Set<string>();
  for (const run of runsOf(c))
    for (const i of run) {
      if (i.type === 'mention') entities.add(i.entity);
      else if (i.type === 'fact') facts.add(i.fact);
    }
  return { entities: [...entities], facts: [...facts] };
}

/** Rewrites every entity and fact uid a block refers to (an import's local keys to real uids). */
export function mapReferences(
  c: BlockContent,
  entity: (uid: string) => string,
  fact: (uid: string) => string,
): BlockContent {
  const run = (r: Inline[]): Inline[] =>
    r.map((i) =>
      i.type === 'mention'
        ? { ...i, entity: entity(i.entity) }
        : i.type === 'fact'
          ? { ...i, fact: fact(i.fact) }
          : i,
    );
  const list = (items: ListItem[]): ListItem[] =>
    items.map((it) => ({
      ...it,
      content: run(it.content),
      ...(it.children ? { children: it.children.map((l) => ({ ...l, items: list(l.items) })) } : {}),
    }));
  switch (c.type) {
    case 'paragraph':
    case 'heading':
    case 'quote':
      return { ...c, content: run(c.content) };
    case 'list':
      return { ...c, items: list(c.items) };
    case 'table':
      return { ...c, rows: c.rows.map((r) => r.map(run)) };
    case 'code':
    case 'rule':
    case 'image':
    case 'timeline':
    case 'map':
      return c;
  }
}

/**
 * W5b.2 (ADR 0141): a timeline block with the entities its lanes name and its range rewritten (names as written to
 * uids, dates as written to calendar dates); any other block as it is. `date` is given only what is still written.
 */
export function mapTimeline(
  c: BlockContent,
  entity: (ref: string) => string,
  date: (written: string) => DateSpec | string,
): BlockContent {
  if (c.type !== 'timeline') return c;
  const lanes = c.lanes?.map((l): LaneSpec => {
    if (l.kind === 'entity') return { ...l, entity: entity(l.entity) };
    if (l.kind === 'query' && l.query.memberOf)
      return { ...l, query: { ...l.query, memberOf: entity(l.query.memberOf) } };
    if (l.kind === 'all' && l.participant) return { ...l, participant: entity(l.participant) };
    return l;
  });
  const at = (d: DateSpec | string | undefined) => (typeof d === 'string' ? date(d) : d);
  const from = at(c.from);
  const to = at(c.to);
  return {
    ...c,
    ...(lanes ? { lanes: lanes } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
  };
}

// ---------------------------------------------------------------------------------------- tokens for merging

/**
 * A block as a flat list of tokens for the three-way merge (revert, ADR 0104 decision 9): each word and each run of
 * spaces of a text inline (with its marks and link), each mention and fact reference whole, and a separator between
 * runs. A token's key compares two tokens; `fromTokens` rebuilds the block, so `fromTokens(shape, toTokens(c))`
 * equals `c` up to how adjacent text inlines with the same marks are split.
 */
export type Token =
  | { readonly t: 'w'; readonly text: string; readonly marks: string; readonly href: string }
  | { readonly t: 'm'; readonly inline: Inline }
  | { readonly t: 'sep' };

export const tokenKey = (k: Token): string =>
  k.t === 'w'
    ? `w\u0000${k.text}\u0000${k.marks}\u0000${k.href}`
    : k.t === 'm'
      ? `m\u0000${JSON.stringify(k.inline)}`
      : 'sep';

export function toTokens(c: BlockContent): Token[] {
  const out: Token[] = [];
  runsOf(c).forEach((run, n) => {
    if (n > 0) out.push({ t: 'sep' });
    for (const i of run) {
      if (i.type !== 'text') {
        out.push({ t: 'm', inline: i });
        continue;
      }
      const marks = [...(i.marks ?? [])].sort().join(',');
      for (const part of i.text.match(/\s+|[^\s]+/g) ?? [])
        out.push({ t: 'w', text: part, marks, href: i.href ?? '' });
    }
  });
  return out;
}

const RUN = '\u0000run';

function sortedJson(x: unknown): string {
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(sortedJson).join(',')}]`;
  const o = x as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${sortedJson(o[k])}`)
    .join(',')}}`;
}

/**
 * The block's shape without its text: everything but its runs (type, level, a list's tree, a table's widths, frames,
 * an image whole), so two blocks merge word by word only when their shapes are equal.
 */
export function shapeOf(c: BlockContent): string {
  const list = (items: readonly ListItem[]): unknown[] =>
    items.map((it) => ({
      ...it,
      content: RUN,
      ...(it.children ? { children: it.children.map((l) => ({ ...l, items: list(l.items) })) } : {}),
    }));
  switch (c.type) {
    case 'paragraph':
    case 'heading':
    case 'quote':
      return sortedJson({ ...c, content: RUN });
    case 'list':
      return sortedJson({ ...c, items: list(c.items) });
    case 'table':
      return sortedJson({ ...c, rows: c.rows.map((r) => r.map(() => RUN)) });
    case 'code':
      return sortedJson({ ...c, text: RUN });
    case 'rule':
    case 'image':
    case 'timeline':
    case 'map':
      return sortedJson(c);
  }
}

/** Rebuilds a block of `shape` from tokens; null when the tokens do not fit the shape (the runs no longer line up). */
export function fromTokens(shape: string, tokens: readonly Token[]): BlockContent | null {
  const runs: Inline[][] = [[]];
  for (const k of tokens) {
    if (k.t === 'sep') {
      runs.push([]);
      continue;
    }
    const run = runs[runs.length - 1]!;
    if (k.t === 'm') {
      run.push(k.inline);
      continue;
    }
    const last = run[run.length - 1];
    const marks = k.marks === '' ? undefined : (k.marks.split(',') as Mark[]);
    if (
      last?.type === 'text' &&
      [...(last.marks ?? [])].sort().join(',') === k.marks &&
      (last.href ?? '') === k.href
    ) {
      run[run.length - 1] = { ...last, text: last.text + k.text };
    } else {
      run.push({
        type: 'text',
        text: k.text,
        ...(marks ? { marks } : {}),
        ...(k.href !== '' ? { href: k.href } : {}),
      });
    }
  }
  let at = 0;
  const next = (): Inline[] | null => (at < runs.length ? runs[at++]! : null);
  const s = JSON.parse(shape) as Record<string, unknown> & { type: BlockContent['type'] };
  const fillList = (items: ListItem[]): ListItem[] | null => {
    const out: ListItem[] = [];
    for (const it of items) {
      const content = next();
      if (!content) return null;
      let children: ListContent[] | undefined;
      if (it.children) {
        children = [];
        for (const l of it.children) {
          const sub = fillList(l.items);
          if (!sub) return null;
          children.push({ ...l, items: sub });
        }
      }
      out.push({ ...it, content, ...(children ? { children } : {}) });
    }
    return out;
  };
  let built: unknown;
  switch (s.type) {
    case 'paragraph':
    case 'heading':
    case 'quote': {
      const r = next();
      if (!r) return null;
      built = { ...s, content: r };
      break;
    }
    case 'list': {
      const items = fillList(s.items as ListItem[]);
      if (!items) return null;
      built = { ...s, items };
      break;
    }
    case 'table': {
      const rows = (s.rows as unknown[][]).map((r) => r.map(() => next()));
      if (rows.some((r) => r.some((c) => c === null))) return null;
      built = { ...s, rows };
      break;
    }
    case 'code': {
      const r = next();
      if (!r || r.some((i) => i.type !== 'text')) return null;
      built = { ...s, text: r.map((i) => (i.type === 'text' ? i.text : '')).join('') };
      break;
    }
    default:
      built = s;
      if (tokens.length > 0) return null;
      return blockContentSchema.parse(built);
  }
  if (at !== runs.length) return null;
  const parsed = blockContentSchema.safeParse(built);
  return parsed.success ? parsed.data : null;
}

// ---------------------------------------------------------------------------------------- the normal form

/** Every run of a block rewritten by `f` (a list's items depth first, a table's cells); everything else kept. */
export function mapRuns(c: BlockContent, f: (run: Inline[]) => Inline[]): BlockContent {
  const list = (items: ListItem[]): ListItem[] =>
    items.map((it) => ({
      ...it,
      content: f(it.content),
      ...(it.children ? { children: it.children.map((l) => ({ ...l, items: list(l.items) })) } : {}),
    }));
  switch (c.type) {
    case 'paragraph':
    case 'heading':
    case 'quote':
      return { ...c, content: f(c.content) };
    case 'list':
      return { ...c, items: list(c.items) };
    case 'table':
      return { ...c, rows: c.rows.map((r) => r.map(f)) };
    case 'code':
    case 'rule':
    case 'image':
    case 'timeline':
    case 'map':
      return c;
  }
}

/**
 * A run in its normal form (W3a, ADR 0113): marks in the schema's order and once each, no empty text, and neighbouring
 * text with the same marks and link joined. Two runs that read the same have the same normal form; the store keeps
 * blocks in it, and the Markdown round trip compares in it.
 */
export function normalRun(run: readonly Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const i of run) {
    if (i.type === 'mention') {
      // W4h (ADR 0147): a mention's marks in their order; none written as none.
      const { marks: had, ...rest } = i;
      const marks = MARKS.filter((m) => m !== 'code' && had?.includes(m)) as MentionMark[];
      out.push(marks.length ? { ...rest, marks } : rest);
      continue;
    }
    if (i.type !== 'text') {
      out.push(i);
      continue;
    }
    if (i.text === '') continue;
    const marks = MARKS.filter((m) => i.marks?.includes(m));
    const t: Inline = {
      type: 'text',
      text: i.text,
      ...(marks.length ? { marks } : {}),
      ...(i.href ? { href: i.href } : {}),
    };
    const prev = out[out.length - 1];
    if (
      prev?.type === 'text' &&
      (prev.href ?? '') === (t.href ?? '') &&
      (prev.marks ?? []).join() === (t.marks ?? []).join()
    )
      out[out.length - 1] = { ...prev, text: prev.text + t.text };
    else out.push(t);
  }
  return out;
}

/** A block in its normal form (every run normalised). */
export const normalContent = (c: BlockContent): BlockContent => mapRuns(c, normalRun);

// ------------------------------------------------------------------------------------- anchor text (FB-051)

/**
 * W4g.2 (ADR 0138, FB-051): a block anchor (`<!-- b_… -->`, or `<!-- new … -->`) written into a block's words rather
 * than on its own line. Anchor text is never canon: it is refused when written and removed where it was stored.
 */
const ANCHOR_TEXT_RE = /([ \t]*)<!--\s*(?:b_[0-9a-hjkmnp-tv-z]{16}|new\b)[^]*?-->([ \t]*)/g;

/** The first anchor written into a block's words (code blocks aside: they show text as written), with its context. */
export function anchorTextIn(c: BlockContent): string | null {
  for (const run of runsOf(c)) {
    if (c.type === 'code') break;
    const s = runText(run);
    ANCHOR_TEXT_RE.lastIndex = 0;
    const m = ANCHOR_TEXT_RE.exec(s);
    if (m) {
      const from = Math.max(0, m.index - 30);
      const to = Math.min(s.length, m.index + m[0].length + 30);
      return `${from > 0 ? '…' : ''}${s.slice(from, to)}${to < s.length ? '…' : ''}`
        .replace(/\s+/g, ' ')
        .trim();
    }
  }
  return null;
}

/** A block with the anchors written into its words taken out (a space kept where one stood on each side). */
export function withoutAnchorText(c: BlockContent): BlockContent {
  return mapRuns(c, (run) =>
    normalRun(
      run.map((i) => {
        if (i.type !== 'text') return i;
        const text = i.text.replace(
          ANCHOR_TEXT_RE,
          (all: string, before: string, after: string, at: number, s: string) =>
            before && after && at > 0 && at + all.length < s.length ? ' ' : '',
        );
        return text === i.text ? i : { ...i, text };
      }),
    ),
  );
}
