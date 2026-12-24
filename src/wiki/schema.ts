/**
 * W4a (ADR 0119): the wiki's own ProseMirror schema, the one module the reader renders from and W4b's Tiptap editor will
 * edit with (design 5A: "Tiptap, on ProseMirror, with a schema we define ourselves"), so the two cannot drift apart.
 *
 * It holds exactly what `content.ts` allows, no more: paragraphs, headings, quotes, lists (nested, ordered with a start,
 * task lists, a converted collection's title), tables (with a header row), code, rules, images and timelines; the inlines text
 * (with the marks bold, italic, strike, code, underline, subscript, superscript and a link), mentions, fact references
 * and line breaks; and the containers a block sits in (its frames: a quote, a callout with its tone, an expand with its
 * title, a secret, and the columns of a layout). Every top-level block node carries its permanent uid, rendered as its
 * element id, so later work can anchor things to blocks (and `#b_…` reaches one).
 *
 * - `blocksToDoc` builds a document node from stored blocks (grouping consecutive blocks that share a frame into one
 *   container); `docToBlocks` reads one back. The two are lossless over the normal form (tested over the imported world).
 * - `docToHtml` serialises a document through the schema's own `toDOM` specs, to a string, on the server: every text
 *   escaped, links only to http(s), mailto and wiki addresses, no stored HTML passed through (there is none to pass:
 *   the schema has no node for it), no inline script and no inline style (the dashboard's CSP forbids both).
 *
 * Three things in the HTML depend on more than the document (`render.ts` fills them in when serving, never cached):
 * a mention's target and hover (`data-entity`), a fact reference's value (`data-fact`) and an image's name as its alt
 * text (`data-image`).
 */
import {
  Schema,
  type DOMOutputSpec,
  type Mark as PMMark,
  type MarkSpec,
  type Node as PMNode,
  type NodeSpec,
} from 'prosemirror-model';
import {
  blockContentSchema,
  MARKS,
  normalRun,
  type BlockContent,
  type Frame,
  type Inline,
  type ListContent,
  type ListItem,
  type Mark,
  type MentionMark,
} from './content.js';
import { laneParam, type LaneSpec } from './timeline-lanes.js';

// ------------------------------------------------------------------------------------------------------ links

/**
 * A link target the wiki may show: http(s), mailto, and the wiki's own addresses (`wiki:document/d_…`,
 * `wiki:view/<name>`, `wiki:entity/e_…`), mapped to the reader's. Anything else (javascript:, data:, a relative path,
 * a bare word) is not a link: its words are shown without one. Null: not shown as a link.
 */
export function safeHref(href: string): string | null {
  const h = href.trim();
  const wiki = /^wiki:(document|view|entity)\/([A-Za-z0-9_-]+)$/.exec(h);
  if (wiki) {
    const [, kind, id] = wiki;
    return kind === 'document' ? `/ui/w/doc/${id}` : kind === 'view' ? `/ui/w/${id}` : `/ui/w/${id}`;
  }
  if (/^mailto:[^\s<>"]+$/i.test(h)) return h;
  try {
    const u = new URL(h);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch {
    return null;
  }
  return null;
}

// ------------------------------------------------------------------------------------------------------ the schema

const uidAttrs = { uid: { default: null } };
/**
 * DASH-11 (the owner's decision): each block of prose decides its own direction from its words, so a heading or passage
 * in Arabic or another right-to-left script is laid out right to left. Not an attribute of the node: nothing stored.
 */
const PROSE = { dir: 'auto' } as const;
/** A block's element attributes: its uid as the element id (`b_…`), when it has one. */
const idOf = (n: PMNode, extra: Record<string, string | null | undefined> = {}) => {
  const out: Record<string, string> = {};
  if (n.attrs.uid) out.id = String(n.attrs.uid);
  for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined) out[k] = v;
  return out;
};

/** Where a stored image is served from (through the bridge's access check). */
export const imageSrc = (sha: string): string =>
  `/wiki-images/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.webp`;

const nodes: Record<string, NodeSpec> = {
  doc: { content: 'top*' },
  paragraph: {
    group: 'block top',
    content: 'inline*',
    attrs: uidAttrs,
    toDOM: (n) => ['p', idOf(n, PROSE), 0],
  },
  heading: {
    group: 'block top',
    content: 'inline*',
    attrs: { ...uidAttrs, level: { default: 1 } },
    defining: true,
    toDOM: (n) => [`h${Math.min(6, Math.max(1, Number(n.attrs.level)))}`, idOf(n, PROSE), 0],
  },
  /** A quote block (one run of words; a quote that holds other blocks is a frame). */
  quote: {
    group: 'block top',
    content: 'inline*',
    attrs: uidAttrs,
    toDOM: (n) => ['blockquote', idOf(n, { class: 'wiki-quote', ...PROSE }), ['p', 0]],
  },
  list: {
    group: 'block top',
    content: 'list_item+',
    attrs: {
      ...uidAttrs,
      ordered: { default: false },
      start: { default: null },
      task: { default: false },
      /** A converted LegendKeeper collection: null, or `{title?}` as stored. */
      collection: { default: null },
    },
    toDOM: (n): DOMOutputSpec => {
      const tag = n.attrs.ordered ? 'ol' : 'ul';
      const listAttrs: Record<string, string> = {};
      if (n.attrs.task) listAttrs.class = 'wiki-tasks';
      if (n.attrs.ordered && n.attrs.start !== null) listAttrs.start = String(n.attrs.start);
      const collection = n.attrs.collection as { title?: string } | null;
      if (collection !== null)
        return [
          'div',
          idOf(n, { class: 'wiki-collection' }),
          ['p', { class: 'wiki-collection-title', ...PROSE }, collection.title || 'Collection'],
          [tag, listAttrs, 0],
        ];
      return [tag, { ...idOf(n), ...listAttrs }, 0];
    },
  },
  list_item: {
    content: 'list_text list*',
    attrs: { checked: { default: null } },
    defining: true,
    toDOM: (n): DOMOutputSpec =>
      n.attrs.checked === null
        ? ['li', { ...PROSE }, 0]
        : [
            'li',
            {
              class: n.attrs.checked ? 'wiki-task wiki-task-done' : 'wiki-task',
              'data-checked': String(n.attrs.checked),
              ...PROSE,
            },
            ['span', { class: 'wiki-task-box', 'aria-hidden': 'true' }, n.attrs.checked ? '☑' : '☐'],
            ['div', { class: 'wiki-task-body' }, 0],
          ],
  },
  list_text: { content: 'inline*', toDOM: () => ['p', 0] },
  table: {
    group: 'block top',
    content: 'table_row+',
    attrs: { ...uidAttrs, headerRow: { default: false } },
    toDOM: (n) => ['div', idOf(n, { class: 'wiki-table', tabindex: '0' }), ['table', ['tbody', 0]]],
  },
  table_row: { content: '(table_cell | table_header)+', toDOM: () => ['tr', 0] },
  table_cell: { content: 'inline*', toDOM: () => ['td', { ...PROSE }, 0] },
  table_header: { content: 'inline*', toDOM: () => ['th', { scope: 'col', ...PROSE }, 0] },
  code_block: {
    group: 'block top',
    content: 'text*',
    marks: '',
    code: true,
    attrs: { ...uidAttrs, language: { default: null } },
    toDOM: (n) => [
      'pre',
      idOf(n, { class: 'wiki-code', 'data-language': n.attrs.language as string | null }),
      ['code', 0],
    ],
  },
  horizontal_rule: { group: 'block top', attrs: uidAttrs, toDOM: (n) => ['hr', idOf(n)] },
  image: {
    group: 'block top',
    atom: true,
    attrs: {
      ...uidAttrs,
      state: { default: 'local' },
      file: { default: null },
      image: { default: null },
      source: { default: null },
      asset: { default: null },
      alt: { default: null },
      title: { default: null },
      width: { default: null },
    },
    toDOM: (n): DOMOutputSpec => {
      const a = n.attrs as Record<string, string | number | null>;
      if (a.state !== 'local' || !a.file)
        return [
          'figure',
          idOf(n, { class: 'wiki-image wiki-image-awaiting' }),
          ['span', { class: 'wiki-image-note' }, 'Image awaiting download'],
        ];
      const img: Record<string, string> = {
        src: imageSrc(String(a.file)),
        alt: String(a.alt ?? a.title ?? ''),
        loading: 'lazy',
        decoding: 'async',
      };
      // The image entity's name becomes the alt text when serving (render.ts); kept beside it here.
      if (a.image) img['data-image'] = String(a.image);
      return a.title
        ? ['figure', idOf(n, { class: 'wiki-image' }), ['img', img], ['figcaption', String(a.title)]]
        : ['figure', idOf(n, { class: 'wiki-image' }), ['img', img]];
    },
  },
  /**
   * W5b.2 (ADR 0141): a timeline drawn in the document, read-only: a saved timeline or the block's own lanes and range.
   * The server's HTML holds what to draw (`data-timeline`, or `data-lanes` as address parameters, and the range as
   * calendar dates); `render.ts` fills in the saved timeline's title and lanes, or that it is gone, and the range in
   * words, when serving; the reader draws it in place.
   */
  timeline: {
    group: 'block top',
    atom: true,
    attrs: {
      ...uidAttrs,
      timeline: { default: null },
      lanes: { default: null },
      from: { default: null },
      to: { default: null },
      caption: { default: null },
    },
    toDOM: (n): DOMOutputSpec => {
      const a = n.attrs as {
        timeline: string | null;
        lanes: LaneSpec[] | null;
        from: unknown;
        to: unknown;
        caption: string | null;
      };
      const view: Record<string, string> = { class: 'wiki-timeline-view' };
      if (a.timeline) view['data-timeline'] = a.timeline;
      else view['data-lanes'] = JSON.stringify((a.lanes ?? []).map(laneParam));
      if (a.from !== null) view['data-from'] = JSON.stringify(a.from);
      if (a.to !== null) view['data-to'] = JSON.stringify(a.to);
      const body: DOMOutputSpec = ['div', view, 'Timeline'];
      return a.caption
        ? ['figure', idOf(n, { class: 'wiki-timeline' }), body, ['figcaption', a.caption]]
        : ['figure', idOf(n, { class: 'wiki-timeline' }), body];
    },
  },
  /**
   * W5c.2 (ADR 0143): a map shown in a document, read-only. Its own HTML is a placeholder naming the map and its view;
   * serving fills it in (render.ts): the map's picture, its caption and "Open map", or that it is no longer in the wiki.
   */
  map: {
    group: 'block top',
    atom: true,
    attrs: {
      ...uidAttrs,
      map: { default: '' },
      caption: { default: null },
      date: { default: null },
      centre: { default: null },
      zoom: { default: null },
      layers: { default: null },
    },
    toDOM: (n): DOMOutputSpec => {
      const a = n.attrs as Record<string, unknown>;
      const view = Object.fromEntries(
        (['date', 'centre', 'zoom', 'layers'] as const).filter((k) => a[k] !== null).map((k) => [k, a[k]]),
      );
      return [
        'figure',
        idOf(n, {
          class: 'wiki-map',
          'data-map': String(a.map),
          'data-view': Object.keys(view).length ? JSON.stringify(view) : null,
        }),
        ['figcaption', typeof a.caption === 'string' ? a.caption : ''],
      ];
    },
  },
  /** A container a run of blocks sits in: a quote, a callout (with its tone), an expand (with its title), a secret. */
  frame: {
    group: 'top',
    content: 'top+',
    attrs: {
      kind: { default: 'quote' },
      key: { default: '' },
      tone: { default: null },
      title: { default: null },
    },
    toDOM: (n): DOMOutputSpec => {
      const a = n.attrs as { kind: string; key: string; tone: string | null; title: string | null };
      switch (a.kind) {
        case 'callout':
          return [
            'aside',
            {
              class: `wiki-callout wiki-callout-${(a.tone ?? 'note').replace(/[^a-z]/gi, '')}`,
              'data-frame': a.key,
            },
            0,
          ];
        case 'expand':
          return [
            'details',
            { class: 'wiki-expand', 'data-frame': a.key },
            ['summary', a.title || 'More'],
            ['div', { class: 'wiki-expand-body' }, 0],
          ];
        case 'secret':
          return [
            'aside',
            { class: 'wiki-secret', 'data-frame': a.key },
            ['p', { class: 'wiki-frame-label' }, 'Secret'],
            ['div', 0],
          ];
        default:
          return ['blockquote', { class: 'wiki-frame-quote', 'data-frame': a.key }, 0];
      }
    },
  },
  /** Columns side by side (a LegendKeeper layout); each column holds blocks. */
  layout: {
    group: 'top',
    content: 'column+',
    attrs: { key: { default: '' } },
    toDOM: (n) => ['div', { class: 'wiki-layout', 'data-layout': String(n.attrs.key) }, 0],
  },
  column: {
    content: 'top+',
    attrs: { key: { default: '' }, column: { default: null }, layout: { default: null } },
    toDOM: (n) => ['div', { class: 'wiki-column', 'data-frame': String(n.attrs.key) }, 0],
  },
  text: { group: 'inline' },
  hard_break: { group: 'inline', inline: true, selectable: false, toDOM: () => ['br'] },
  /** A mention: the entity it points to and the words written; `follow` makes the words its current name. */
  mention: {
    group: 'inline',
    inline: true,
    atom: true,
    attrs: { entity: {}, words: {}, follow: { default: false } },
    toDOM: (n): DOMOutputSpec => [
      'a',
      {
        class: 'wiki-mention',
        'data-entity': String(n.attrs.entity),
        ...(n.attrs.follow ? { 'data-follow': '1' } : {}),
        href: `/ui/w/${String(n.attrs.entity)}`,
      },
      String(n.attrs.words),
    ],
  },
  /** A live fact reference: its words are the fact's value, filled in when serving. */
  fact: {
    group: 'inline',
    inline: true,
    atom: true,
    attrs: { fact: {} },
    toDOM: (n) => ['span', { class: 'wiki-fact', 'data-fact': String(n.attrs.fact) }, String(n.attrs.fact)],
  },
};

const LINK_REL = 'noopener noreferrer nofollow';
const marks: Record<string, MarkSpec> = {
  // The link first, so it wraps the other marks (one link around bold and plain words).
  link: {
    attrs: { href: {} },
    inclusive: false,
    toDOM: (m): DOMOutputSpec => {
      const href = safeHref(String(m.attrs.href));
      if (href === null)
        return ['span', { class: 'wiki-link-refused', title: 'A link the wiki does not show' }, 0];
      return href.startsWith('/ui/w/')
        ? ['a', { href, class: 'wiki-link' }, 0]
        : ['a', { href, rel: LINK_REL }, 0];
    },
  },
  bold: { toDOM: () => ['strong', 0] },
  italic: { toDOM: () => ['em', 0] },
  strike: { toDOM: () => ['s', 0] },
  code: { toDOM: () => ['code', 0] },
  underline: { toDOM: () => ['u', 0] },
  // W4c.1: no longer exclusive of each other, as the stored form allows both on one run (the editor opens every block).
  sub: { toDOM: () => ['sub', 0] },
  sup: { toDOM: () => ['sup', 0] },
};

/** The wiki's schema (design 5A): the reader renders with it and W4b's editor edits with it. */
export const wikiSchema = new Schema({ nodes, marks });

// ---------------------------------------------------------------------------------------- blocks to a document

const S = wikiSchema;

function inlineNodes(run: readonly Inline[]): PMNode[] {
  const out: PMNode[] = [];
  for (const i of normalRun(run)) {
    if (i.type === 'text') {
      const ms: PMMark[] = (i.marks ?? []).map((m) => S.marks[m]!.create());
      if (i.href) ms.push(S.marks.link!.create({ href: i.href }));
      out.push(S.text(i.text, ms));
    } else if (i.type === 'mention')
      out.push(
        S.nodes.mention!.create(
          { entity: i.entity, words: i.words, follow: i.follow === true },
          null,
          (i.marks ?? []).map((m) => S.marks[m]!.create()),
        ),
      );
    else if (i.type === 'fact') out.push(S.nodes.fact!.create({ fact: i.fact }));
    else out.push(S.nodes.hard_break!.create());
  }
  return out;
}

function listNode(l: ListContent, attrs: Record<string, unknown> = {}): PMNode {
  return S.nodes.list!.create(
    {
      ordered: l.ordered,
      start: l.start ?? null,
      task: l.task === true,
      ...attrs,
    },
    l.items.map((it: ListItem) =>
      S.nodes.list_item!.create({ checked: it.checked ?? null }, [
        S.nodes.list_text!.create(null, inlineNodes(it.content)),
        ...(it.children ?? []).map((c) => listNode(c)),
      ]),
    ),
  );
}

/** One stored block as a node of the schema (its frames aside: `blocksToDoc` builds the containers). */
export function blockNode(uid: string | null, c: BlockContent): PMNode {
  switch (c.type) {
    case 'paragraph':
      return S.nodes.paragraph!.create({ uid }, inlineNodes(c.content));
    case 'heading':
      return S.nodes.heading!.create({ uid, level: c.level }, inlineNodes(c.content));
    case 'quote':
      return S.nodes.quote!.create({ uid }, inlineNodes(c.content));
    case 'list':
      return listNode(c, { uid, collection: c.collection ?? null });
    case 'table':
      return S.nodes.table!.create(
        { uid, headerRow: c.headerRow === true },
        c.rows.map((row, r) =>
          S.nodes.table_row!.create(
            null,
            row.map((cell) =>
              (r === 0 && c.headerRow ? S.nodes.table_header! : S.nodes.table_cell!).create(
                null,
                inlineNodes(cell),
              ),
            ),
          ),
        ),
      );
    case 'code':
      return S.nodes.code_block!.create(
        { uid, language: c.language ?? null },
        c.text === '' ? [] : [S.text(c.text)],
      );
    case 'rule':
      return S.nodes.horizontal_rule!.create({ uid });
    case 'image':
      return S.nodes.image!.create({
        uid,
        state: c.state,
        file: c.file ?? null,
        image: c.image ?? null,
        source: c.source ?? null,
        asset: c.asset ?? null,
        alt: c.alt ?? null,
        title: c.title ?? null,
        width: c.width ?? null,
      });
    case 'timeline':
      return S.nodes.timeline!.create({
        uid,
        timeline: c.timeline ?? null,
        lanes: c.lanes ?? null,
        from: c.from ?? null,
        to: c.to ?? null,
        caption: c.caption ?? null,
      });
    case 'map':
      return S.nodes.map!.create({
        uid,
        map: c.map,
        caption: c.caption ?? null,
        date: c.date ?? null,
        centre: c.centre ?? null,
        zoom: c.zoom ?? null,
        layers: c.layers ?? null,
      });
  }
}

type Stored = { readonly uid: string; readonly content: BlockContent };

/**
 * A document node from its stored blocks, in order: consecutive blocks that share a frame (the same key at the same
 * depth) sit in one container, and consecutive columns of one layout in one layout node.
 */
export function blocksToDoc(blocks: readonly Stored[]): PMNode {
  const build = (list: readonly Stored[], depth: number): PMNode[] => {
    const out: PMNode[] = [];
    let i = 0;
    while (i < list.length) {
      const b = list[i]!;
      const f = b.content.frames?.[depth];
      if (!f) {
        out.push(blockNode(b.uid, b.content));
        i++;
        continue;
      }
      if (f.kind === 'column') {
        const layout = f.layout ?? f.key;
        const columns: PMNode[] = [];
        while (i < list.length) {
          const g = list[i]!.content.frames?.[depth];
          if (!g || g.kind !== 'column' || (g.layout ?? g.key) !== layout) break;
          let j = i;
          while (j < list.length && list[j]!.content.frames?.[depth]?.key === g.key) j++;
          columns.push(
            S.nodes.column!.create(
              { key: g.key, column: g.column ?? null, layout: g.layout ?? null },
              build(list.slice(i, j), depth + 1),
            ),
          );
          i = j;
        }
        out.push(S.nodes.layout!.create({ key: layout }, columns));
        continue;
      }
      let j = i;
      while (j < list.length && list[j]!.content.frames?.[depth]?.key === f.key) j++;
      out.push(
        S.nodes.frame!.create(
          { kind: f.kind, key: f.key, tone: f.tone ?? null, title: f.title ?? null },
          build(list.slice(i, j), depth + 1),
        ),
      );
      i = j;
    }
    return out;
  };
  const doc = S.nodes.doc!.create(null, build(blocks, 0));
  doc.check();
  return doc;
}

// ---------------------------------------------------------------------------------------- a document to blocks

function runOf(node: PMNode): Inline[] {
  const out: Inline[] = [];
  node.forEach((c) => {
    if (c.isText) {
      const ms = c.marks.filter((m) => m.type.name !== 'link').map((m) => m.type.name as Mark);
      const link = c.marks.find((m) => m.type.name === 'link');
      out.push({
        type: 'text',
        text: c.text ?? '',
        ...(ms.length ? { marks: MARKS.filter((m) => ms.includes(m)) } : {}),
        ...(link ? { href: String(link.attrs.href) } : {}),
      });
    } else if (c.type.name === 'mention') {
      // W4h (ADR 0147, FB-064): the marks around a mention are its own.
      const ms = c.marks.map((m) => m.type.name).filter((m) => m !== 'link' && m !== 'code');
      out.push({
        type: 'mention',
        entity: String(c.attrs.entity),
        words: String(c.attrs.words),
        ...(c.attrs.follow ? { follow: true } : {}),
        ...(ms.length ? { marks: MARKS.filter((m) => ms.includes(m)) as MentionMark[] } : {}),
      });
    } else if (c.type.name === 'fact') out.push({ type: 'fact', fact: String(c.attrs.fact) });
    else if (c.type.name === 'hard_break') out.push({ type: 'break' });
  });
  return normalRun(out);
}

function listOf(node: PMNode): ListContent {
  const items: ListItem[] = [];
  node.forEach((li) => {
    const children: ListContent[] = [];
    let content: Inline[] = [];
    li.forEach((c) => {
      if (c.type.name === 'list_text') content = runOf(c);
      else if (c.type.name === 'list') children.push(listOf(c));
    });
    items.push({
      content,
      ...(li.attrs.checked !== null ? { checked: Boolean(li.attrs.checked) } : {}),
      ...(children.length ? { children } : {}),
    });
  });
  return {
    ordered: Boolean(node.attrs.ordered),
    ...(node.attrs.start !== null ? { start: Number(node.attrs.start) } : {}),
    ...(node.attrs.task ? { task: true } : {}),
    items,
  };
}

/** One block node back as stored content (frames added by `docToBlocks`). */
export function nodeContent(node: PMNode): BlockContent {
  const a = node.attrs as Record<string, unknown>;
  let c: unknown;
  switch (node.type.name) {
    case 'paragraph':
      c = { type: 'paragraph', content: runOf(node) };
      break;
    case 'heading':
      c = { type: 'heading', level: Number(a.level), content: runOf(node) };
      break;
    case 'quote':
      c = { type: 'quote', content: runOf(node) };
      break;
    case 'list': {
      const l = listOf(node);
      c = {
        type: 'list',
        ...l,
        ...(a.collection !== null ? { collection: a.collection } : {}),
      };
      break;
    }
    case 'table': {
      const rows: Inline[][][] = [];
      node.forEach((row) => {
        const cells: Inline[][] = [];
        row.forEach((cell) => cells.push(runOf(cell)));
        rows.push(cells);
      });
      c = { type: 'table', rows, ...(a.headerRow ? { headerRow: true } : {}) };
      break;
    }
    case 'code_block':
      c = {
        type: 'code',
        ...(typeof a.language === 'string' && a.language ? { language: a.language } : {}),
        text: node.textContent,
      };
      break;
    case 'horizontal_rule':
      c = { type: 'rule' };
      break;
    case 'image': {
      const keep = ['source', 'asset', 'file', 'image', 'alt', 'title', 'width'] as const;
      c = {
        type: 'image',
        state: a.state,
        ...Object.fromEntries(keep.filter((k) => a[k] !== null).map((k) => [k, a[k]])),
      };
      break;
    }
    case 'timeline': {
      const keep = ['timeline', 'lanes', 'from', 'to', 'caption'] as const;
      c = {
        type: 'timeline',
        ...Object.fromEntries(keep.filter((k) => a[k] !== null).map((k) => [k, a[k]])),
      };
      break;
    }
    case 'map': {
      const keep = ['caption', 'date', 'centre', 'zoom', 'layers'] as const;
      c = {
        type: 'map',
        map: a.map,
        ...Object.fromEntries(keep.filter((k) => a[k] !== null).map((k) => [k, a[k]])),
      };
      break;
    }
    default:
      throw new Error(`Not a block node: ${node.type.name}.`);
  }
  return blockContentSchema.parse(c);
}

/** A document node back as blocks, in order, each with its frames (the containers it sat in, outermost first). */
export function docToBlocks(doc: PMNode): { uid: string | null; content: BlockContent }[] {
  const out: { uid: string | null; content: BlockContent }[] = [];
  const walk = (node: PMNode, frames: Frame[]) => {
    node.forEach((c) => {
      const name = c.type.name;
      if (name === 'frame') {
        const a = c.attrs as { kind: Frame['kind']; key: string; tone: string | null; title: string | null };
        walk(c, [
          ...frames,
          {
            kind: a.kind,
            key: a.key,
            ...(a.tone !== null ? { tone: a.tone } : {}),
            ...(a.title !== null ? { title: a.title } : {}),
          },
        ]);
      } else if (name === 'layout') walk(c, frames);
      else if (name === 'column') {
        const a = c.attrs as { key: string; column: number | null; layout: string | null };
        walk(c, [
          ...frames,
          {
            kind: 'column',
            key: a.key,
            ...(a.column !== null ? { column: a.column } : {}),
            ...(a.layout !== null ? { layout: a.layout } : {}),
          },
        ]);
      } else {
        const content = nodeContent(c);
        out.push({
          uid: (c.attrs.uid as string | null) ?? null,
          content: frames.length ? blockContentSchema.parse({ ...content, frames }) : content,
        });
      }
    });
  };
  walk(doc, []);
  return out;
}

// ---------------------------------------------------------------------------------------- the HTML

const VOID = new Set(['br', 'hr', 'img']);
const escapeText = (s: string): string =>
  s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
export const escapeAttr = (s: string): string =>
  s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  );
export const escapeHtml = escapeText;

/** A `toDOM` spec as HTML, with `hole` filling its content hole (`0`). Only arrays and strings: the schema's specs. */
function specHtml(spec: DOMOutputSpec, hole: () => string): string {
  if (typeof spec === 'string') return escapeText(spec);
  if (!Array.isArray(spec)) throw new Error('The wiki schema renders arrays and strings only.');
  const [tag, ...rest] = spec as [string, ...unknown[]];
  if (!/^[a-z][a-z0-9]*$/.test(tag)) throw new Error(`Not an element: ${tag}`);
  let attrs = '';
  let children = rest;
  const first = rest[0];
  if (first !== null && typeof first === 'object' && !Array.isArray(first)) {
    for (const [k, v] of Object.entries(
      first as Record<string, string | number | boolean | null | undefined>,
    )) {
      if (v === null || v === undefined) continue;
      if (!/^[a-z][a-z0-9-]*$/.test(k)) throw new Error(`Not an attribute: ${k}`);
      attrs += ` ${k}="${escapeAttr(String(v))}"`;
    }
    children = rest.slice(1);
  }
  if (VOID.has(tag)) return `<${tag}${attrs}>`;
  let inner = '';
  for (const c of children)
    inner += c === 0 ? hole() : typeof c === 'string' ? escapeText(c) : specHtml(c as DOMOutputSpec, hole);
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

function inlineHtml(node: PMNode): string {
  // Neighbouring text with the same link goes in one link, whatever other marks its parts carry.
  let out = '';
  let linkOpen: PMMark | null = null;
  let linkBuf = '';
  const flush = () => {
    if (!linkOpen) return;
    const held = linkBuf;
    out += specHtml(linkOpen.type.spec.toDOM!(linkOpen, true), () => held);
    linkOpen = null;
    linkBuf = '';
  };
  node.forEach((c) => {
    const link = c.marks.find((m) => m.type.name === 'link') ?? null;
    let html: string;
    html = c.isText ? escapeText(c.text ?? '') : specHtml(c.type.spec.toDOM!(c), () => '');
    // W4h (ADR 0147, FB-064): a mention's marks wrap it as a text's do (the reader shows a bold name bold).
    for (const m of [...c.marks].reverse()) {
      if (m.type.name === 'link') continue;
      const inner = html;
      html = specHtml(m.type.spec.toDOM!(m, true), () => inner);
    }
    if (link && linkOpen && link.eq(linkOpen)) {
      linkBuf += html;
      return;
    }
    flush();
    if (link) {
      linkOpen = link;
      linkBuf = html;
    } else out += html;
  });
  flush();
  return out;
}

function nodeHtml(node: PMNode): string {
  if (node.isTextblock) return specHtml(node.type.spec.toDOM!(node), () => inlineHtml(node));
  const spec = node.type.spec.toDOM!(node);
  return specHtml(spec, () => {
    let inner = '';
    node.forEach((c) => (inner += nodeHtml(c)));
    return inner;
  });
}

/** A document node as HTML, through the schema's own specs. */
export function docToHtml(doc: PMNode): string {
  let out = '';
  doc.forEach((c) => (out += nodeHtml(c)));
  return out;
}

/** Stored blocks as HTML (the document's own content: mentions, fact references and image names unfilled). */
export function blocksToHtml(blocks: readonly Stored[]): string {
  return docToHtml(blocksToDoc(blocks));
}
