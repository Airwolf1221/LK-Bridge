/**
 * W4c.1 (ADR 0122; design 5A): the editor's Tiptap extensions, generated from the wiki's own schema
 * (`src/wiki/schema.ts`), the one the reader renders with.
 *
 * The schema's structure is the editor's: the editor is created with `schemaSpec: wikiSchema.spec` (Tiptap 3), so
 * every node and mark keeps the schema's content expression, groups, attributes and flags, and Tiptap refuses to start
 * if an extension names a type the schema lacks or the schema has a type no extension covers. The extensions here add
 * only behaviour: how each type is drawn while editing and how HTML is read into it (pasting, and the editor's own
 * copy and paste). A test (`test/ui/w4c1-editor-schema.test.ts`) proves the editor's schema and the wiki's match
 * exactly, so the editor can produce nothing the schema lacks.
 *
 * Copying inside the editor keeps everything: each element the editor draws carries its type and attributes
 * (`data-wiki-node`, `data-wiki-attrs`) and marks where its content goes (`data-wiki-hole`), so a block cut and pasted
 * elsewhere (an image moved, a callout's passage) comes back as it was, uid included (a copy gets a new uid). HTML from
 * anywhere else is cleaned first (`paste.ts`) and read by the plain rules: text, structure, emphasis and safe links.
 */
import { Mark, Node, type AnyExtension } from '@tiptap/core';
import type { DOMOutputSpec, Mark as PMMark, Node as PMNode, TagParseRule } from '@tiptap/pm/model';
import { wikiSchema } from '../../../src/wiki/schema';

const ENTITY_UID = /^e_[0-9a-hjkmnp-tv-z]{16}$/;
const FACT_UID = /^f_[0-9a-hjkmnp-tv-z]{16}$/;

/** The element holding a node's content: the shallowest `data-wiki-hole` that is not another node's. */
export function holeOf(dom: HTMLElement): HTMLElement {
  if (dom.hasAttribute('data-wiki-hole')) return dom;
  const queue: HTMLElement[] = [...(Array.from(dom.children) as HTMLElement[])];
  while (queue.length) {
    const el = queue.shift()!;
    if (el.hasAttribute('data-wiki-hole')) return el;
    if (el.hasAttribute('data-wiki-node')) continue;
    queue.push(...(Array.from(el.children) as HTMLElement[]));
  }
  return dom;
}

/** A node's attributes back from `data-wiki-attrs`, only those its type has (anything else is ignored). */
function attrsFrom(name: string, el: HTMLElement): Record<string, unknown> | false {
  const raw = el.getAttribute('data-wiki-attrs');
  if (raw === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const spec = wikiSchema.nodes[name]!.spec.attrs ?? {};
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(spec)) if (k in parsed) out[k] = (parsed as Record<string, unknown>)[k];
  if (name === 'mention' && (typeof out.entity !== 'string' || !ENTITY_UID.test(out.entity))) return false;
  if (name === 'fact' && (typeof out.fact !== 'string' || !FACT_UID.test(out.fact))) return false;
  return out;
}

/**
 * A `toDOM` spec of the schema with the editor's markers on it: the outer element says which node it is and its
 * attributes; the element holding the content says so. The reader's HTML (rendered on the server) has none of them.
 */
export function taggedSpec(node: PMNode): DOMOutputSpec {
  const spec = wikiSchema.nodes[node.type.name]!.spec.toDOM!(node);
  if (!Array.isArray(spec)) return spec;
  const attrs = node.attrs as Record<string, unknown>;
  const outer: Record<string, string> = { 'data-wiki-node': node.type.name };
  if (Object.keys(attrs).length) outer['data-wiki-attrs'] = JSON.stringify(attrs);
  const mark = (s: readonly unknown[], top: boolean): unknown[] => {
    const [tag, ...rest] = s;
    let a: Record<string, unknown> = {};
    let children = rest;
    if (rest[0] !== null && typeof rest[0] === 'object' && !Array.isArray(rest[0])) {
      a = { ...(rest[0] as Record<string, unknown>) };
      children = rest.slice(1);
    }
    if (top) Object.assign(a, outer);
    if (children.includes(0)) a['data-wiki-hole'] = '';
    return [tag, a, ...children.map((c) => (Array.isArray(c) ? mark(c, false) : c))];
  };
  return mark(spec, true) as unknown as DOMOutputSpec;
}

/** The plain rules: how HTML from elsewhere (cleaned first) is read into each type. */
const PLAIN: Record<string, TagParseRule[]> = {
  paragraph: [{ tag: 'p' }],
  heading: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, attrs: { level } })),
  quote: [{ tag: 'blockquote' }],
  list: [
    { tag: 'ul', getAttrs: () => ({ ordered: false }) },
    {
      tag: 'ol',
      getAttrs: (el) => {
        const s = Number(el.getAttribute('start'));
        return { ordered: true, start: Number.isInteger(s) && s !== 1 && s > 0 ? s : null };
      },
    },
  ],
  list_item: [{ tag: 'li' }],
  table: [
    {
      tag: 'table',
      getAttrs: (el) => ({
        headerRow: el.querySelector('tr')?.firstElementChild?.tagName === 'TH',
      }),
    },
  ],
  table_row: [{ tag: 'tr' }],
  table_cell: [{ tag: 'td' }],
  table_header: [{ tag: 'th' }],
  code_block: [{ tag: 'pre', preserveWhitespace: 'full' }],
  horizontal_rule: [{ tag: 'hr' }],
  hard_break: [{ tag: 'br' }],
  // The reader's own HTML: a mention and a fact reference copied from a page come back as themselves.
  mention: [
    {
      tag: 'a.wiki-mention[data-entity]',
      priority: 80,
      getAttrs: (el) => {
        const e = el;
        const entity = e.getAttribute('data-entity') ?? '';
        if (!ENTITY_UID.test(entity)) return false;
        return { entity, words: e.textContent ?? '', follow: e.getAttribute('data-follow') === '1' };
      },
    },
  ],
  fact: [
    {
      tag: 'span.wiki-fact[data-fact]',
      priority: 80,
      getAttrs: (el) => {
        const fact = el.getAttribute('data-fact') ?? '';
        return FACT_UID.test(fact) ? { fact } : false;
      },
    },
  ],
};

/** A link's target as the wiki stores it: http(s), mailto, and the reader's own addresses as wiki addresses. */
export function storedHref(href: string): string | null {
  const h = href.trim();
  const reader = /^(?:https?:\/\/[^/]+)?\/ui\/w\/(doc\/)?([A-Za-z0-9_-]+)\/?(?:[?#].*)?$/.exec(h);
  if (reader) {
    const [, doc, id] = reader;
    if (doc) return `wiki:document/${id}`;
    return /^e_[0-9a-hjkmnp-tv-z]{16}$/.test(id!) ? `wiki:entity/${id}` : `wiki:view/${id}`;
  }
  if (/^wiki:(document|view|entity)\/[A-Za-z0-9_-]+$/.test(h)) return h;
  if (/^mailto:[^\s<>"]+$/i.test(h)) return h;
  try {
    const u = new URL(h);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch {
    return null;
  }
  return null;
}

const MARK_RULES: Record<string, TagParseRule[]> = {
  link: [
    {
      tag: 'a[href]',
      getAttrs: (el) => {
        const href = storedHref(el.getAttribute('href') ?? '');
        return href ? { href } : false;
      },
    },
  ],
  bold: [{ tag: 'strong' }, { tag: 'b' }],
  italic: [{ tag: 'em' }, { tag: 'i' }],
  strike: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }],
  code: [{ tag: 'code' }],
  underline: [{ tag: 'u' }],
  sub: [{ tag: 'sub' }],
  sup: [{ tag: 'sup' }],
};

/**
 * The type's attributes, declared so that Tiptap neither reads them from an element's own attributes of the same name
 * (pasted HTML could otherwise set a mention's entity, a link's raw href or a list's collection) nor writes them out as
 * element attributes: only the rules here read them, and only the schema's `toDOM` draws them.
 */
function quietAttributes(spec: Record<string, { default?: unknown }> | undefined) {
  return Object.fromEntries(
    Object.entries(spec ?? {}).map(([k, a]) => [
      k,
      { default: a.default, rendered: false, parseHTML: () => null },
    ]),
  );
}

/** One extension per node of the schema, each drawing and reading its own type. */
function nodeExtension(name: string): AnyExtension {
  if (name === 'doc') return Node.create({ name, topNode: true });
  if (name === 'text') return Node.create({ name });
  return Node.create({
    name,
    addAttributes: () => quietAttributes(wikiSchema.nodes[name]!.spec.attrs),
    parseHTML: () => [
      {
        tag: `[data-wiki-node="${name}"]`,
        priority: 100,
        getAttrs: (el) => attrsFrom(name, el),
        contentElement: (el) => holeOf(el),
        // The editor's own copy keeps its words exactly (a newline in a cell's text stays one).
        preserveWhitespace: 'full',
      },
      ...(PLAIN[name] ?? []),
    ],
    renderHTML: ({ node }) => taggedSpec(node),
  });
}

/** A mark's attributes back from `data-wiki-attrs` (a link's stored address, kept even where the reader shows none). */
function markAttrsFrom(name: string, el: HTMLElement): Record<string, unknown> | false {
  const raw = el.getAttribute('data-wiki-attrs');
  const spec = wikiSchema.marks[name]!.spec.attrs ?? {};
  if (raw === null) return Object.keys(spec).length ? false : {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(spec)) {
      const v = (parsed as Record<string, unknown>)[k];
      if (typeof v !== 'string') return false;
      out[k] = v;
    }
    return out;
  } catch {
    return false;
  }
}

/** A mark's `toDOM` with the editor's markers on its element (which mark, its attributes). */
function taggedMark(mark: PMMark): DOMOutputSpec {
  const spec = (
    wikiSchema.marks[mark.type.name]!.spec.toDOM as (m: PMMark, inline: boolean) => DOMOutputSpec
  )(mark, true);
  if (!Array.isArray(spec)) return spec;
  const [tag, ...rest] = spec as unknown[];
  const markers: Record<string, string> = { 'data-wiki-mark': mark.type.name };
  if (Object.keys(mark.attrs).length) markers['data-wiki-attrs'] = JSON.stringify(mark.attrs);
  if (rest[0] !== null && typeof rest[0] === 'object' && !Array.isArray(rest[0]))
    return [
      tag,
      { ...(rest[0] as Record<string, unknown>), ...markers },
      ...rest.slice(1),
    ] as unknown as DOMOutputSpec;
  return [tag, markers, ...rest] as unknown as DOMOutputSpec;
}

function markExtension(name: string): AnyExtension {
  return Mark.create({
    name,
    addAttributes: () => quietAttributes(wikiSchema.marks[name]!.spec.attrs),
    parseHTML: () => [
      {
        tag: `[data-wiki-mark="${name}"]`,
        priority: 100,
        getAttrs: (el) => markAttrsFrom(name, el),
      },
      ...(MARK_RULES[name] ?? []),
    ],
    renderHTML: ({ mark }) => taggedMark(mark),
  });
}

/** Every node and mark of the wiki's schema, as Tiptap extensions (behaviour only: the structure is the schema's). */
export function schemaExtensions(): AnyExtension[] {
  const out: AnyExtension[] = [];
  wikiSchema.spec.nodes.forEach((name) => out.push(nodeExtension(name)));
  wikiSchema.spec.marks.forEach((name) => out.push(markExtension(name)));
  return out;
}

export { wikiSchema };
