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

export const MARKS = ['bold', 'italic', 'strike', 'code'] as const;
export type Mark = (typeof MARKS)[number];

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
  })
  .strict();
const factInline = z.object({ type: z.literal('fact'), fact: z.string().min(1) }).strict();

export const inlineSchema = z.discriminatedUnion('type', [textInline, mentionInline, factInline]);
export type Inline = z.infer<typeof inlineSchema>;
const inlines = z.array(inlineSchema);

export const blockContentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('paragraph'), content: inlines }).strict(),
  z.object({ type: z.literal('heading'), level: z.number().int().min(1).max(4), content: inlines }).strict(),
  z.object({ type: z.literal('quote'), content: inlines }).strict(),
  z.object({ type: z.literal('list'), ordered: z.boolean(), items: z.array(inlines).min(1) }).strict(),
  z.object({ type: z.literal('table'), rows: z.array(z.array(inlines).min(1)).min(1) }).strict(),
]);
export type BlockContent = z.infer<typeof blockContentSchema>;

/** Every run of inlines in a block, in reading order (a list's items, a table's cells row by row). */
export function runsOf(c: BlockContent): Inline[][] {
  switch (c.type) {
    case 'paragraph':
    case 'heading':
    case 'quote':
      return [c.content];
    case 'list':
      return c.items;
    case 'table':
      return c.rows.flat();
  }
}

/** Plain text of a block (the full-text index's column): inline words joined; runs on separate lines. */
export function plainText(c: BlockContent): string {
  return runsOf(c)
    .map((run) => run.map((i) => (i.type === 'text' ? i.text : i.type === 'mention' ? i.words : '')).join(''))
    .join('\n');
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
  switch (c.type) {
    case 'paragraph':
    case 'heading':
    case 'quote':
      return { ...c, content: run(c.content) };
    case 'list':
      return { ...c, items: c.items.map(run) };
    case 'table':
      return { ...c, rows: c.rows.map((r) => r.map(run)) };
  }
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

/** The block's shape without its text: the type, level and how many runs each row or list has. */
export function shapeOf(c: BlockContent): string {
  switch (c.type) {
    case 'paragraph':
    case 'quote':
      return c.type;
    case 'heading':
      return `heading:${c.level}`;
    case 'list':
      return `list:${c.ordered ? 'o' : 'u'}:${c.items.length}`;
    case 'table':
      return `table:${c.rows.map((r) => r.length).join(',')}`;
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
  const [kind, a, b] = shape.split(':');
  const one = () => (runs.length === 1 ? runs[0]! : null);
  switch (kind) {
    case 'paragraph':
    case 'quote': {
      const r = one();
      return r ? { type: kind, content: r } : null;
    }
    case 'heading': {
      const r = one();
      return r ? { type: 'heading', level: Number(a), content: r } : null;
    }
    case 'list':
      return runs.length === Number(b) ? { type: 'list', ordered: a === 'o', items: runs } : null;
    case 'table': {
      const widths = (a ?? '').split(',').map(Number);
      if (widths.reduce((s, w) => s + w, 0) !== runs.length) return null;
      const rows: Inline[][][] = [];
      let at = 0;
      for (const w of widths) {
        rows.push(runs.slice(at, at + w));
        at += w;
      }
      return { type: 'table', rows };
    }
    default:
      return null;
  }
}
