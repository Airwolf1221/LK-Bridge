/**
 * W4c.1 (ADR 0122; design 5E): pasted HTML cleaned to the schema before the editor reads it. Formatting must never
 * break, so what arrives from LegendKeeper, Google Docs, Word or an ordinary web page is reduced to what the wiki can
 * hold:
 *
 * - **Kept**: text; structure (paragraphs, headings, quotes, lists, tables, code, rules, line breaks); emphasis (bold,
 *   italic, underline, strike, code, sub- and superscript), including emphasis given only by an inline style, as Google
 *   Docs and Word give it; links with the allowed schemes (http, https, mailto, and the wiki's own addresses).
 * - **Dropped**: everything else. No style or class is kept; scripts, styles, comments, Word's conditional markup,
 *   images and embedded objects go entirely; a link to any other scheme keeps its words without the link.
 * - **Unknown elements become their text**: their content is kept, the element is not.
 * - **The editor's own copies** (elements carrying `data-wiki-node`) and the reader's mentions and fact references keep
 *   the markers that say what they are, so copying inside the wiki loses nothing.
 *
 * It needs only a DOM (the browser's, or jsdom in the tests): `cleanPastedHtml(html, document)`.
 */

/** Elements whose content is kept as it is, by tag. */
const BLOCKS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'UL',
  'OL',
  'LI',
  'PRE',
  'HR',
]);
const TABLE = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH']);
const INLINE = new Map([
  ['STRONG', 'strong'],
  ['B', 'strong'],
  ['EM', 'em'],
  ['I', 'em'],
  ['S', 's'],
  ['DEL', 's'],
  ['STRIKE', 's'],
  ['U', 'u'],
  ['CODE', 'code'],
  ['SUB', 'sub'],
  ['SUP', 'sup'],
  ['BR', 'br'],
]);
/** Dropped with everything in them. */
const GONE = new Set([
  'SCRIPT',
  'STYLE',
  'TEMPLATE',
  'META',
  'LINK',
  'TITLE',
  'HEAD',
  'NOSCRIPT',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SVG',
  'MATH',
  'CANVAS',
  'VIDEO',
  'AUDIO',
  'PICTURE',
  'IMG',
  'INPUT',
  'BUTTON',
  'SELECT',
  'TEXTAREA',
  'FORM',
]);
/** Block-level wrappers from elsewhere: their content is kept, as a paragraph break. */
const BLOCKISH = new Set([
  'DIV',
  'SECTION',
  'ARTICLE',
  'MAIN',
  'HEADER',
  'FOOTER',
  'ASIDE',
  'NAV',
  'FIGURE',
  'FIGCAPTION',
  'DETAILS',
  'SUMMARY',
  'ADDRESS',
  'CENTER',
  'DL',
  'DT',
  'DD',
]);
/** The markers the editor's own copies and the reader's references carry, and nothing else. */
const WIKI_ATTRS = ['data-wiki-node', 'data-wiki-mark', 'data-wiki-attrs', 'data-wiki-hole'];

/** Emphasis an element gives by its inline style (Google Docs, Word), as the tags it stands for. */
export function emphasisOfStyle(style: string): string[] {
  const s = style.toLowerCase().replace(/\s+/g, '');
  const out: string[] = [];
  const weight = /(?:^|;)font-weight:([a-z0-9]+)/.exec(s)?.[1];
  if (weight && (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600)) out.push('strong');
  if (/(?:^|;)font-style:(italic|oblique)/.test(s)) out.push('em');
  const deco = /(?:^|;)text-decoration(?:-line)?:([^;]+)/.exec(s)?.[1] ?? '';
  if (deco.includes('underline')) out.push('u');
  if (deco.includes('line-through')) out.push('s');
  const valign = /(?:^|;)vertical-align:([a-z]+)/.exec(s)?.[1];
  if (valign === 'super') out.push('sup');
  else if (valign === 'sub') out.push('sub');
  return out;
}

/** Whether a bold tag is not bold after all (Google Docs wraps a whole paste in `<b style="font-weight:normal">`). */
const notBold = (el: Element) => /font-weight\s*:\s*(normal|[1-5]00)\b/i.test(el.getAttribute('style') ?? '');

const allowedHref = (href: string): boolean =>
  /^https?:\/\//i.test(href) ||
  /^mailto:[^\s<>"]+$/i.test(href) ||
  /^wiki:(document|view|entity)\/[A-Za-z0-9_-]+$/.test(href) ||
  /^\/ui\/w\//.test(href);

/** Word's list paragraphs (`MsoListParagraph…`, or `mso-list` in the style) become list items. */
const isWordListItem = (el: Element) =>
  /MsoListParagraph/i.test(el.getAttribute('class') ?? '') ||
  /mso-list\s*:/i.test(el.getAttribute('style') ?? '');

export function cleanPastedHtml(html: string, doc: Document): string {
  // Word's conditional comments and its own namespaced tags never reach the DOM as content.
  const source = html
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?[a-z]+:[^>]*>/gi, '');
  const parsed = doc.createElement('template');
  parsed.innerHTML = source;
  const out = doc.createElement('div');
  copyChildren(parsed.content, out, doc);
  groupWordLists(out, doc);
  flattenTextContainers(out, doc);
  // A line break between blocks (Google Docs puts one between a paragraph and a list) is spacing, not content.
  for (const br of Array.from(out.children)) if (br.tagName === 'BR') br.remove();
  // Paragraphs of nothing but spaces (Word's `<o:p>&nbsp;</o:p>`, a page's spacing) are not kept. The editor's own
  // empty paragraphs are: they are passages of the document, with their uids, and copying inside the wiki loses nothing.
  for (const p of Array.from(out.children))
    if (
      p.tagName === 'P' &&
      !p.hasAttribute('data-wiki-node') &&
      !p.children.length &&
      !(p.textContent ?? '').replace(/[\s\u00a0]/g, '')
    )
      p.remove();
  return out.innerHTML;
}

function copyChildren(from: ParentNode, to: Element, doc: Document): void {
  for (const n of Array.from(from.childNodes)) copyNode(n, to, doc);
}

function copyNode(n: ChildNode, to: Element, doc: Document): void {
  if (n.nodeType === 3) {
    to.appendChild(doc.createTextNode(n.textContent ?? ''));
    return;
  }
  if (n.nodeType !== 1) return; // comments and the rest
  const el = n as Element;
  const tag = el.tagName.toUpperCase();
  if (GONE.has(tag)) return;
  // Word's list markers ("·", "1.") in a span marked mso-list:Ignore.
  if (/mso-list\s*:\s*ignore/i.test(el.getAttribute('style') ?? '')) return;
  // The editor's own copies, and the reader's mentions and fact references: kept with their markers.
  if (el.hasAttribute('data-wiki-node') || el.hasAttribute('data-wiki-mark')) {
    const keep = doc.createElement(tag === 'IMG' ? 'span' : el.tagName.toLowerCase());
    for (const a of WIKI_ATTRS) if (el.hasAttribute(a)) keep.setAttribute(a, el.getAttribute(a)!);
    // ProseMirror's marker of how open the copied range is (on the first element of the editor's own copy).
    const slice = el.getAttribute('data-pm-slice');
    if (slice !== null && /^\d+ \d+(?: -\d+)? \[/.test(slice)) keep.setAttribute('data-pm-slice', slice);
    copyMarked(el, keep, doc, el.hasAttribute('data-wiki-hole') || el.hasAttribute('data-wiki-mark'));
    to.appendChild(keep);
    return;
  }
  if (tag === 'A' && el.classList.contains('wiki-mention') && el.hasAttribute('data-entity')) {
    const a = doc.createElement('a');
    a.className = 'wiki-mention';
    a.setAttribute('data-entity', el.getAttribute('data-entity')!);
    if (el.getAttribute('data-follow') === '1') a.setAttribute('data-follow', '1');
    a.textContent = el.textContent ?? '';
    to.appendChild(a);
    return;
  }
  if (tag === 'SPAN' && el.classList.contains('wiki-fact') && el.hasAttribute('data-fact')) {
    const s = doc.createElement('span');
    s.className = 'wiki-fact';
    s.setAttribute('data-fact', el.getAttribute('data-fact')!);
    s.textContent = el.firstChild?.textContent ?? '';
    to.appendChild(s);
    return;
  }
  const style = el.getAttribute('style') ?? '';
  // Emphasis given by style, as tags around the content.
  let target = to;
  const wrap = (t: string) => {
    const w = doc.createElement(t);
    target.appendChild(w);
    target = w;
  };
  if (tag === 'A') {
    const href = (el.getAttribute('href') ?? '').trim();
    if (href && allowedHref(href)) {
      const a = doc.createElement('a');
      a.setAttribute('href', href);
      target.appendChild(a);
      target = a;
    }
    for (const t of emphasisOfStyle(style)) wrap(t);
    copyChildren(el, target, doc);
    return;
  }
  if (INLINE.has(tag)) {
    if (tag === 'BR') {
      to.appendChild(doc.createElement('br'));
      return;
    }
    if ((tag === 'B' || tag === 'STRONG') && notBold(el)) {
      for (const t of emphasisOfStyle(style)) wrap(t);
      copyChildren(el, target, doc);
      return;
    }
    wrap(INLINE.get(tag)!);
    for (const t of emphasisOfStyle(style)) if (t !== INLINE.get(tag)) wrap(t);
    copyChildren(el, target, doc);
    return;
  }
  if (BLOCKS.has(tag) || TABLE.has(tag)) {
    if (tag === 'P' && isWordListItem(el)) {
      const li = doc.createElement('li');
      li.setAttribute('data-word-list', /^\s*\d/.test(wordMarker(el)) ? 'ol' : 'ul');
      target.appendChild(li);
      target = li;
      for (const t of emphasisOfStyle(style)) wrap(t);
      copyChildren(el, target, doc);
      return;
    }
    const b = doc.createElement(tag.toLowerCase());
    if (tag === 'OL') {
      const start = Number(el.getAttribute('start'));
      if (Number.isInteger(start) && start > 1) b.setAttribute('start', String(start));
    }
    if ((tag === 'TD' || tag === 'TH') && el.closest('thead') && tag === 'TD') {
      const th = doc.createElement('th');
      target.appendChild(th);
      target = th;
    } else {
      target.appendChild(b);
      target = b;
    }
    if (tag !== 'PRE') for (const t of emphasisOfStyle(style)) wrap(t);
    copyChildren(el, target, doc);
    return;
  }
  if (BLOCKISH.has(tag)) {
    // A wrapper from elsewhere: its content, as its own paragraph when it holds only words.
    const hasBlock = Array.from(el.querySelectorAll('*')).some(
      (x) => BLOCKS.has(x.tagName.toUpperCase()) || TABLE.has(x.tagName.toUpperCase()),
    );
    // Already inside a paragraph (a caption in a figure): its words join that paragraph's.
    if (to.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, pre')) {
      for (const t of emphasisOfStyle(style)) wrap(t);
      copyChildren(el, target, doc);
      return;
    }
    if (!hasBlock && (el.textContent ?? '').trim()) {
      const p = doc.createElement('p');
      to.appendChild(p);
      target = p;
      for (const t of emphasisOfStyle(style)) wrap(t);
      copyChildren(el, target, doc);
      return;
    }
    copyChildren(el, to, doc);
    return;
  }
  // Anything else (span, font, mark, abbr, a custom element): its content, with any emphasis its style gives.
  for (const t of emphasisOfStyle(style)) wrap(t);
  copyChildren(el, target, doc);
}

/**
 * Inside the editor's own copies: each node's element keeps only its markers (and ProseMirror's own slice marker, which
 * says how open the copied range is). Between a node's element and the element holding its content sit the schema's
 * decorations (a table's `<table>`, a task's box): kept as bare elements, so the markers still say where content goes.
 * Inside the content, what is not a node is a mark, cleaned like anything pasted.
 */
function copyMarked(from: Element, to: Element, doc: Document, inHole: boolean): void {
  for (const n of Array.from(from.childNodes)) {
    if (n.nodeType === 3) {
      to.appendChild(doc.createTextNode(n.textContent ?? ''));
      continue;
    }
    if (n.nodeType !== 1) continue;
    const el = n as Element;
    const marked =
      el.hasAttribute('data-wiki-node') ||
      el.hasAttribute('data-wiki-hole') ||
      el.hasAttribute('data-wiki-mark');
    if (marked || !inHole) {
      const tag = el.tagName.toUpperCase();
      if (!marked && GONE.has(tag) && tag !== 'IMG') continue;
      const keep = doc.createElement(tag === 'IMG' ? 'span' : el.tagName.toLowerCase());
      for (const a of WIKI_ATTRS) if (el.hasAttribute(a)) keep.setAttribute(a, el.getAttribute(a)!);
      copyMarked(
        el,
        keep,
        doc,
        el.hasAttribute('data-wiki-hole') ||
          el.hasAttribute('data-wiki-mark') ||
          (inHole && !el.hasAttribute('data-wiki-node')),
      );
      to.appendChild(keep);
    } else {
      const tmp = doc.createElement('div');
      copyNode(el, tmp, doc);
      while (tmp.firstChild) to.appendChild(tmp.firstChild);
    }
  }
}

function wordMarker(el: Element): string {
  const ignored = Array.from(el.querySelectorAll('[style]')).find((x) =>
    /mso-list\s*:\s*ignore/i.test(x.getAttribute('style') ?? ''),
  );
  return ignored?.textContent ?? '';
}

/** Consecutive list items from Word's paragraphs, gathered into a list. */
function groupWordLists(root: Element, doc: Document): void {
  for (const li of Array.from(root.querySelectorAll('li[data-word-list]'))) {
    if (!li.parentElement || li.parentElement.tagName === 'UL' || li.parentElement.tagName === 'OL') {
      li.removeAttribute('data-word-list');
      continue;
    }
    const list = doc.createElement(li.getAttribute('data-word-list') === 'ol' ? 'ol' : 'ul');
    li.before(list);
    let cur: Element | null = li;
    while (cur && cur.tagName === 'LI' && cur.hasAttribute('data-word-list')) {
      const next: Element | null = cur.nextElementSibling;
      cur.removeAttribute('data-word-list');
      list.appendChild(cur);
      cur = next;
    }
  }
}

/**
 * The schema's text containers hold words, not blocks: a quote, a list item's text and a table cell. Paragraphs pasted
 * inside them become line breaks; a quote of several paragraphs becomes a quote per paragraph. (The editor's own
 * copies are left as they are: their markers say where content goes.)
 */
function flattenTextContainers(root: Element, doc: Document): void {
  for (const q of Array.from(root.querySelectorAll('blockquote'))) {
    if (q.hasAttribute('data-wiki-node') || q.closest('[data-wiki-node]')) continue;
    const parts = Array.from(q.children).filter((c) => /^(P|H[1-6]|DIV)$/i.test(c.tagName));
    if (parts.length > 1) {
      for (const part of parts) {
        const one = doc.createElement('blockquote');
        while (part.firstChild) one.appendChild(part.firstChild);
        q.before(one);
      }
      q.remove();
    } else if (parts.length === 1) parts[0]!.replaceWith(...Array.from(parts[0]!.childNodes));
  }
  for (const c of Array.from(root.querySelectorAll('li, td, th'))) {
    if (c.closest('[data-wiki-node]')) continue;
    const inner = Array.from(c.children).filter((x) => /^(P|H[1-6]|BLOCKQUOTE|PRE)$/i.test(x.tagName));
    inner.forEach((x, i) => {
      const nodes = Array.from(x.childNodes);
      if (i > 0) x.before(doc.createElement('br'));
      x.replaceWith(...nodes);
    });
    if (c.tagName !== 'LI') {
      // A cell holds words only: a list or table inside one becomes its text, a line for each item or row.
      for (const x of Array.from(c.querySelectorAll('ul, ol, table'))) {
        if (!c.contains(x)) continue; // inside one already replaced
        const lines = Array.from(x.querySelectorAll(x.tagName === 'TABLE' ? 'tr' : 'li'))
          .map((i) => (i.textContent ?? '').trim())
          .filter(Boolean);
        const parts: Node[] = [];
        for (const line of lines) parts.push(doc.createElement('br'), doc.createTextNode(line));
        x.replaceWith(...parts);
      }
    }
  }
}

/** Whether pasted HTML or files hold images (refused: adding images waits for W5's art import). */
export function holdsImages(html: string | null, files: readonly { type: string }[]): boolean {
  if (files.some((f) => f.type.startsWith('image/'))) return true;
  // An <img>, or Word's own picture markup (`v:imagedata`), that is not the editor's own image being moved.
  return html !== null && /<(img|v:imagedata)[\s>/]/i.test(html) && !/data-wiki-node="image"/.test(html);
}

export const IMAGE_REFUSED =
  'Images can’t be pasted or dropped yet: adding new images comes with the art import. The rest of what you pasted is in.';
export const IMAGE_ONLY_REFUSED =
  'Images can’t be pasted or dropped yet: adding new images comes with the art import. Existing images can be moved or removed.';
