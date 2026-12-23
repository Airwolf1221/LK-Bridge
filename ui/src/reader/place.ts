/** ADR 0154. The block id belongs to the editor and to permanent passage links.
 * A heading's separate, human-readable anchor belongs to the reader. */
import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from 'react';
import { headerBottom } from './contents';

export interface Place {
  key: string;
  block: string;
  offset: number;
  heading: string;
}
export const Places = createContext(new Map<string, Place>());
const blocks = '[id^="b_"]';
const headings = 'h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]';

/** FLAKE-1: the owner's forms and gestures on an entity's page that the page must not move under: while one is open,
 * the form is what the owner is reading, so place-keeping leaves the page alone. The entity's live view holds back its
 * refresh for these and for a few passing hovers and drags of its own (`entity.tsx`). Left out here: the owner's
 * dialogs, which are fixed to the window, so holding the passage still behind one moves nothing the owner is reading. */
export const OWNER_FORMS =
  '.fact-editor,.tab-rename,.image-editor .note-form,.image-drawing,.image-dragging,.doc-editor,.section-editor,[role="menu"]';

function anchors(root: HTMLElement) {
  const used = new Set<string>();
  for (const h of root.querySelectorAll<HTMLElement>(headings)) {
    const stem =
      (h.textContent ?? '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-|-$/g, '') || 'section';
    let id = stem;
    for (let i = 2; used.has(id); i++) id = stem + '-' + i;
    used.add(id);
    h.dataset.anchor = id;
    h.setAttribute('aria-label', h.textContent ?? '');
    let a = h.querySelector<HTMLAnchorElement>('a.heading-anchor');
    if (!a) {
      a = document.createElement('a');
      a.className = 'heading-anchor';
      h.append(a);
    }
    a.id = id;
    a.href = '#' + id;
    a.setAttribute('aria-label', 'Link to ' + h.textContent);
  }
}
function nearest(root: HTMLElement, key: string): Place | undefined {
  const line = headerBottom();
  let chosen: HTMLElement | undefined;
  let heading = '';
  for (const b of root.querySelectorAll<HTMLElement>(blocks)) {
    if (b.style.display === 'none') continue;
    const rect = b.getBoundingClientRect();
    if (rect.top > line + 32 && chosen) break;
    if (!chosen && rect.top > line + 32 && window.scrollY === 0) return;
    if (b.dataset.anchor && rect.top <= line + 32) heading = b.dataset.anchor;
    chosen = b;
    if (rect.bottom > line + 32) break;
  }
  if (chosen) return { key, block: chosen.id, offset: line - chosen.getBoundingClientRect().top, heading };
}
function restore(root: HTMLElement, p: Place) {
  const el = document.getElementById(p.block);
  if (!el || !root.contains(el)) return false;
  const dy = el.getBoundingClientRect().top - headerBottom() + p.offset;
  if (Math.abs(dy) > 0.5) window.scrollBy(0, dy);
  return true;
}
function remember(p: Place) {
  try {
    const url = new URL(location.href);
    url.hash = p.heading;
    history.replaceState({ ...history.state, readerPlace: p }, '', url);
  } catch {
    /* History can be disabled by the browser. */
  }
}

const raw = new WeakMap<Element, string>();
// Cache measured heights with the corresponding read. On a repeat visit Chromium can skip laying out
// off-screen text, without having to guess its height (which would move the return point).
const measured = new WeakMap<object, { width: number; heights: Map<string, number> }>();
export function reuseParagraphHeights(root: HTMLElement, data: { html: string }) {
  if (data.html.length < 100000 || !('contentVisibility' in root.style)) return;
  const previous = measured.get(data);
  const paragraphs = root.querySelectorAll<HTMLElement>(':scope > p[id]');
  if (previous && previous.width === window.innerWidth) {
    for (const p of paragraphs) {
      const height = previous.heights.get(p.id);
      if (!height) continue;
      raw.set(p, p.outerHTML);
      p.style.containIntrinsicBlockSize = 'auto ' + height + 'px';
      p.style.contentVisibility = 'auto';
    }
    return;
  }
  return () => {
    if (!root.isConnected || !root.offsetWidth) return;
    const heights = new Map<string, number>();
    for (const p of paragraphs) heights.set(p.id, p.getBoundingClientRect().height);
    measured.set(data, { width: window.innerWidth, heights });
  };
}

/** Reconcile top-level blocks and containers by permanent id, leaving unchanged nodes (images, focus,
 * selection, embedded viewers) alone. The HTML is the same server-rendered, escaped schema as first paint. */
export function draw(root: HTMLElement, html: string, links: boolean) {
  if (!root.childElementCount) {
    root.innerHTML = html;
    // Only these nodes are decorated after first paint. Avoid serialising a large document on a tab switch.
    for (const el of root.querySelectorAll(headings + ', [data-lanes]')) raw.set(el, el.outerHTML);
  } else {
    const p = nearest(root, '');
    const template = document.createElement('template');
    template.innerHTML = html;
    const key = (el: Element) => el.id || el.querySelector(blocks)?.id;
    const old = new Map(Array.from(root.children, (el) => [key(el), el]));
    let pos = 0;
    for (const fresh of Array.from(template.content.children)) {
      const id = key(fresh);
      const prev = id ? old.get(id) : undefined;
      const source = fresh.outerHTML;
      const node = prev && (raw.get(prev) ?? prev.outerHTML) === source ? prev : fresh;
      raw.set(node, source);
      const at = root.children[pos++] ?? null;
      if (at !== node) {
        if (at === prev && at) at.replaceWith(node);
        else root.insertBefore(node, at);
      }
      if (node === fresh) {
        node.classList.add('passage-changed');
        window.setTimeout(() => node.classList.remove('passage-changed'), 1700);
      }
    }
    while (root.children.length > pos) root.lastElementChild!.remove();
    if (p) restore(root, p);
  }
  if (links) anchors(root);
}

/** Record at most twice a second. A departure flushes the last few pixels before the URL changes.
 * Keep an independent copy in memory for an in-place tab switch. */
export function usePlace(root: RefObject<HTMLElement | null>, key: string, ready: boolean) {
  const places = useContext(Places);
  const cancelled = useRef(false);
  useLayoutEffect(() => {
    cancelled.current = false;
    const stop = () => {
      cancelled.current = true;
    };
    const events = ['wheel', 'touchmove', 'keydown', 'scroll'];
    for (const event of events) window.addEventListener(event, stop, { passive: true });
    return () => {
      for (const event of events) window.removeEventListener(event, stop);
    };
  }, [key]);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !ready) return;
    const saved = (history.state as { readerPlace?: Place } | null)?.readerPlace;
    const hash = location.hash.slice(1);
    const p = saved?.key === key ? saved : !hash ? places.get(key) : undefined;
    let anchor: Place | undefined;
    if (!cancelled.current && !/^b_/.test(hash)) {
      if (p && restore(el, p)) anchor = p;
      else if (hash) {
        const h = Array.from(el.querySelectorAll<HTMLElement>('[data-anchor]')).find(
          (h) => encodeURIComponent(h.dataset.anchor!) === hash,
        );
        if (h) {
          h.scrollIntoView?.({ block: 'start' });
          anchor = {
            key,
            block: h.id,
            offset: headerBottom() - h.getBoundingClientRect().top,
            heading: h.dataset.anchor!,
          };
        } else window.scrollTo(0, 0);
      } else if (p?.block) window.scrollTo(0, 0);
    }
    const path = location.pathname + location.search;
    let timer: number | undefined;
    let last = -Infinity;
    let moved = false;
    const record = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!moved || path !== location.pathname + location.search || !el.isConnected) return;
      moved = false;
      last = Date.now();
      const seen = nearest(el, key);
      // FLAKE-1: a scroll within a rounding of the place already held (the browser's own scroll anchoring, rounded to
      // a whole pixel, when an image above loads) is put back rather than learnt, so a place never creeps. The put-back
      // scroll then finds the same place to within half a pixel and settles here; a reader's real scroll moves further.
      if (
        anchor &&
        seen &&
        seen.block === anchor.block &&
        Math.abs(seen.offset - anchor.offset) <= 2 &&
        !formOpen()
      ) {
        restore(el, anchor);
        return;
      }
      anchor = seen;
      if (anchor) {
        places.set(key, anchor);
        remember(anchor);
      } else if (!window.scrollY) {
        places.delete(key);
        remember({ key, block: '', offset: 0, heading: '' });
      }
    };
    const scroll = () => {
      moved = true;
      if (timer === undefined) timer = window.setTimeout(record, Math.max(0, 500 - (Date.now() - last)));
    };
    const layout = el.closest('.entity-layout');
    const formOpen = () => !!(layout ?? el).querySelector(OWNER_FORMS);
    const correct = () => {
      if (!anchor || moved || path !== location.pathname + location.search) return;
      // FLAKE-1: an open form stays where it is. The passage now at the reading line becomes the place, so closing
      // the form doesn't jump the page back to the one held before.
      if (formOpen()) anchor = nearest(el, key);
      else restore(el, anchor);
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(correct) : null;
    observer?.observe(el);
    if (layout) observer?.observe(layout);
    const header = document.querySelector('.reader-header');
    if (header) observer?.observe(header);
    document.addEventListener('load', correct, true);
    window.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('pagehide', record);
    window.addEventListener('wiki-leave', record);
    return () => {
      clearTimeout(timer);
      observer?.disconnect();
      window.removeEventListener('scroll', scroll);
      window.removeEventListener('pagehide', record);
      window.removeEventListener('wiki-leave', record);
      document.removeEventListener('load', correct, true);
    };
  }, [root, key, ready, places]);
}
