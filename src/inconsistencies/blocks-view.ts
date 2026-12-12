/**
 * I1.4 (ADR 0103, part 11): LegendKeeper blocks as the owner reads them on the panes, never as one run of text: headings
 * as headings, paragraphs as paragraphs, lists with their items, quotes with what they hold. A block Markdown has no
 * form for (a table, an infobox, an unsupported block) is shown by its kind, never dropped. For reading only: nothing is
 * written from it.
 *
 * - `viewBlocks`: blocks as views (all of them, or those whose ids are named: a named block is shown whole).
 * - `viewCut`: a sentence or clause cut out of a block, as a diff of the block's text: before, what goes, after.
 */
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export type BlockView =
  | { readonly kind: 'heading'; readonly level: number; readonly text: string; readonly blockId?: string }
  | { readonly kind: 'paragraph'; readonly text: string; readonly blockId?: string }
  | {
      readonly kind: 'list';
      readonly ordered: boolean;
      readonly items: readonly { readonly blocks: readonly BlockView[] }[];
      readonly blockId?: string;
    }
  | { readonly kind: 'quote'; readonly blocks: readonly BlockView[]; readonly blockId?: string }
  | { readonly kind: 'other'; readonly label: string; readonly blockId?: string }
  | {
      readonly kind: 'cut';
      readonly blockId: string;
      /** The block's text before the cut, what the cut takes out, and the text left. */
      readonly before: string;
      readonly removed: string;
      readonly after: string;
    };

/** A block's runs as plain text: text, a mention by its label, a line break as a space. */
export function runsText(runs: unknown): string {
  if (!Array.isArray(runs)) return '';
  let out = '';
  for (const r of runs) {
    if (!isObj(r)) continue;
    if (typeof r.text === 'string') out += r.text;
    else if (isObj(r.mention)) {
      const m = r.mention;
      out += typeof m.label === 'string' ? m.label : typeof m.name === 'string' ? m.name : '(mention)';
    } else if (r.break === true) out += ' ';
  }
  return out.replace(/\s+/gu, ' ').trim();
}

const kids = (b: Obj): Obj[] => (Array.isArray(b.children) ? (b.children as unknown[]).filter(isObj) : []);
const idOf = (b: Obj): { blockId?: string } => (typeof b.id === 'string' ? { blockId: b.id } : {});

const OTHER: Readonly<Record<string, string>> = {
  table: 'a table',
  image: 'an image',
  unsupported: 'a block the bridge cannot show',
  codeBlock: 'a code block',
  rule: 'a dividing line',
  infobox: 'an infobox',
  collection: 'a collection',
};

/** One block as a view. */
export function viewBlock(b: Obj): BlockView {
  const kind = typeof b.kind === 'string' ? b.kind : '';
  switch (kind) {
    case 'heading':
      return {
        kind: 'heading',
        level: typeof b.level === 'number' ? b.level : 2,
        text: runsText(b.content),
        ...idOf(b),
      };
    case 'paragraph':
      return { kind: 'paragraph', text: runsText(b.content), ...idOf(b) };
    case 'bulletList':
    case 'taskList':
    case 'orderedList':
      return {
        kind: 'list',
        ordered: kind === 'orderedList',
        items: kids(b).map((item) => ({
          blocks:
            kids(item).length > 0
              ? kids(item).map(viewBlock)
              : [viewBlock({ kind: 'paragraph', content: item.content })],
        })),
        ...idOf(b),
      };
    case 'quote':
    case 'blockquote':
    case 'callout':
      return { kind: 'quote', blocks: kids(b).map(viewBlock), ...idOf(b) };
    default:
      if (Array.isArray(b.content)) return { kind: 'paragraph', text: runsText(b.content), ...idOf(b) };
      return { kind: 'other', label: OTHER[kind] ?? `a ${kind || 'block'}`, ...idOf(b) };
  }
}

/**
 * Blocks as views: all of them, or (with `ids`) each block named there, shown whole, in the page's order. A block whose
 * every part is named (a list whose items' paragraphs all go) is shown whole; a list some of whose items go is shown
 * with those items only; any other named block inside another is shown on its own.
 */
export function viewBlocks(blocks: readonly unknown[], ids?: ReadonlySet<string>): BlockView[] {
  if (!ids) return blocks.filter(isObj).map(viewBlock);
  const covered = (x: Obj): boolean =>
    (typeof x.id === 'string' && ids.has(x.id)) || (kids(x).length > 0 && kids(x).every(covered));
  const touched = (x: Obj): boolean => covered(x) || kids(x).some(touched);
  const out: BlockView[] = [];
  const walk = (xs: readonly unknown[]) => {
    for (const x of xs) {
      if (!isObj(x) || !touched(x)) continue;
      if (covered(x)) out.push(viewBlock(x));
      else if (
        LISTS.has(String(x.kind)) &&
        kids(x).some(covered) &&
        kids(x).every((i) => covered(i) || !touched(i))
      ) {
        const v = viewBlock({ ...x, children: kids(x).filter(covered) });
        out.push(v);
      } else walk(kids(x));
    }
  };
  walk(blocks);
  return out;
}

const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);

/** The block of a page holding `blockId` (searched through lists and quotes), or null. */
export function findBlock(blocks: readonly unknown[], blockId: string): Obj | null {
  for (const x of blocks) {
    if (!isObj(x)) continue;
    if (x.id === blockId) return x;
    const inner = findBlock(kids(x), blockId);
    if (inner) return inner;
  }
  return null;
}

/** The top-level block of a page that holds `blockId` (itself, or the list or quote it stands in), or null. */
export function topBlockOf(blocks: readonly unknown[], blockId: string): Obj | null {
  for (const x of blocks) if (isObj(x) && (x.id === blockId || findBlock(kids(x), blockId))) return x;
  return null;
}

/** A cut out of a block's text, as a diff (the first occurrence of the cut text; the text left with its spaces tidied). */
export function viewCut(blockId: string, blockText: string, cut: string): BlockView {
  const at = blockText.indexOf(cut);
  const after =
    at < 0
      ? blockText
      : `${blockText.slice(0, at)}${blockText.slice(at + cut.length)}`
          .replace(/\s+([,.;:!?])/gu, '$1')
          .replace(/\s{2,}/gu, ' ')
          .trim();
  return { kind: 'cut', blockId, before: blockText, removed: cut, after };
}
