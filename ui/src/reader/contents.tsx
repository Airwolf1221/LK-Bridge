/**
 * R1.1 (ADR 0151): a table of contents for the open document.
 *
 * - Read from what is on screen: the headings of the document in the tab panel (its `h1`–`h6` with their block ids), nested
 *   to three levels (the document's own top level first), and any element a view marks as a section
 *   (`data-toc-level`, `data-toc-label`: the timeline list's Ages and years). A view with no sections has no contents.
 *   It follows edits: the list is read again whenever the panel's content changes. A view hidden while it reads (inside
 *   `[hidden]`) is not listed.
 * - On wide screens (about 1,200 px and up) a column on the left that stays in view, highlights the section being read
 *   and scrolls inside itself when long; it can be collapsed, remembered per browser. On narrower screens, a "Contents"
 *   button at the top of the document opens the same list as a drawer. Which shows is the stylesheet's choice.
 * - A click scrolls smoothly to the section (at once, for those who ask for less motion), under the sticky header. It
 *   replaces the current fragment without opening an editor.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useRemembered } from './common';

export interface ContentsEntry {
  readonly id: string;
  readonly label: string;
  /** 1 to 3. */
  readonly level: number;
  readonly el: HTMLElement;
}

const HEADINGS = 'h1[id], h2[id], h3[id], h4[id], h5[id], h6[id], [data-toc-level][id]';

/** The sections of what `root` shows, nested to three levels. */
export function readContents(root: HTMLElement | null): ContentsEntry[] {
  if (!root) return [];
  const found: { el: HTMLElement; raw: number; label: string }[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(HEADINGS)) {
    if (el.closest('[hidden]') || el.closest('.section-editor')) continue;
    // Only the document's own headings and the views' marked sections (never a heading of the page's furniture).
    const marked = el.dataset.tocLevel;
    if (!marked && !el.closest('.wiki-prose')) continue;
    const raw = marked ? Number(marked) : Number(el.tagName.slice(1));
    const label = (el.dataset.tocLabel ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!label || !Number.isFinite(raw)) continue;
    found.push({ el, raw, label });
  }
  if (!found.length) return [];
  const top = Math.min(...found.map((f) => f.raw));
  return found
    .filter((f) => f.raw - top < 3)
    .map((f) => ({ id: f.el.dataset.anchor ?? f.el.id, label: f.label, level: f.raw - top + 1, el: f.el }));
}

/** The contents of `root`, read again whenever what it holds changes. */
export function useContents(root: RefObject<HTMLElement | null>, key: unknown): ContentsEntry[] {
  const [entries, setEntries] = useState<ContentsEntry[]>([]);
  useEffect(() => {
    const el = root.current;
    const read = () =>
      setEntries((was) => {
        const next = readContents(el);
        const same =
          was.length === next.length &&
          was.every((w, i) => w.id === next[i]!.id && w.label === next[i]!.label && w.el === next[i]!.el);
        return same ? was : next;
      });
    read();
    if (!el || typeof MutationObserver !== 'function') return;
    let frame = 0;
    const o = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    });
    o.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    return () => {
      cancelAnimationFrame(frame);
      o.disconnect();
    };
  }, [root, key]);
  return entries;
}

/** The sticky header's bottom edge (0 when the header scrolls away, as on a phone). */
export function headerBottom(): number {
  const h = document.querySelector<HTMLElement>('.reader-header');
  if (!h) return 0;
  const style = window.getComputedStyle?.(h);
  if (style && style.position !== 'sticky' && style.position !== 'fixed') return 0;
  return Math.max(0, h.getBoundingClientRect().bottom);
}

/** The section being read: the last whose heading has reached the top of the reading area. */
export function useActiveSection(entries: readonly ContentsEntry[]): string | null {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    if (!entries.length) {
      setActive(null);
      return;
    }
    let frame = 0;
    const measure = () => {
      // A heading is reached once it is just under the sticky header (where a click on its entry puts it).
      const line = headerBottom() + 32;
      let on: string | null = entries[0]!.id;
      for (const e of entries) {
        if (e.el.getBoundingClientRect().top <= line) on = e.id;
        else break;
      }
      // At the document's very end the last headings can never reach the line: the last one in view is the one read.
      const doc = document.documentElement;
      if (
        doc.scrollHeight > window.innerHeight &&
        window.scrollY + window.innerHeight >= doc.scrollHeight - 2
      ) {
        const seen = entries.filter((e) => e.el.getBoundingClientRect().top < window.innerHeight);
        if (seen.length) on = seen[seen.length - 1]!.id;
      }
      setActive(on);
    };
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [entries]);
  return active;
}

/** Scrolls to a section: smoothly unless the reader asks for less motion. */
export function scrollToSection(e: ContentsEntry): void {
  if (e.el.dataset.anchor) {
    history.replaceState({ ...history.state, readerPlace: undefined }, '', '#' + encodeURIComponent(e.id));
  }
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  e.el.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

function ContentsList({
  entries,
  active,
  onPick,
  label,
}: {
  entries: readonly ContentsEntry[];
  active: string | null;
  onPick?: () => void;
  label: string;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  // Keep the highlighted entry in view inside a long list.
  useEffect(() => {
    const on = listRef.current?.querySelector<HTMLElement>('[aria-current="location"]');
    if (on) {
      const list = listRef.current!;
      const bounds = list.getBoundingClientRect(),
        item = on.getBoundingClientRect();
      if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
      else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
    }
  }, [active]);
  return (
    <ol ref={listRef} className="contents-list" aria-label={label}>
      {entries.map((e) => (
        <li key={e.id} className={`contents-level-${e.level}`}>
          <a
            href={`#${e.id}`}
            aria-current={e.id === active ? 'location' : undefined}
            className={e.id === active ? 'contents-on' : undefined}
            onClick={(ev) => {
              if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
              ev.preventDefault();
              scrollToSection(e);
              onPick?.();
            }}
          >
            {e.label}
          </a>
        </li>
      ))}
    </ol>
  );
}

/** The column on the left (wide screens): sticky, collapsible, remembered. */
export function ContentsColumn({
  entries,
  active,
}: {
  entries: readonly ContentsEntry[];
  active: string | null;
}) {
  const [open, setOpen] = useRemembered('contents.open', true);
  return (
    <nav
      className={`contents-column${open ? '' : ' contents-column-closed'}`}
      aria-label="Contents"
      data-testid="contents-column"
    >
      {entries.length > 0 && (
        <>
          <div className="contents-head">
            {open && <h2 className="contents-title">Contents</h2>}
            <button
              type="button"
              className="small link-button contents-toggle"
              aria-expanded={open}
              aria-label={open ? 'Collapse the contents' : 'Show the contents'}
              onClick={() => setOpen(!open)}
            >
              {open ? '«' : '» Contents'}
            </button>
          </div>
          {open && <ContentsList entries={entries} active={active} label="Sections of this document" />}
        </>
      )}
    </nav>
  );
}

/** The "Contents" button and its drawer (narrow screens). */
export function ContentsDrawer({
  entries,
  active,
}: {
  entries: readonly ContentsEntry[];
  active: string | null;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  useEffect(() => {
    if (open) drawer.current?.querySelector<HTMLElement>('a, button')?.focus();
  }, [open]);
  if (!entries.length) return null;
  return (
    <div className="contents-drawer-wrap" data-testid="contents-drawer-wrap">
      <button
        ref={button}
        type="button"
        className="small contents-button"
        aria-expanded={open}
        aria-controls="contents-drawer"
        onClick={() => setOpen(!open)}
      >
        Contents
      </button>
      {open && (
        <>
          <div className="contents-scrim" onClick={close} aria-hidden="true" />
          <div
            ref={drawer}
            id="contents-drawer"
            className="contents-drawer"
            role="dialog"
            aria-label="Contents"
            data-testid="contents-drawer"
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                close();
              }
            }}
          >
            <div className="contents-head">
              <h2 className="contents-title">Contents</h2>
              <button type="button" className="small link-button" onClick={close}>
                Close
              </button>
            </div>
            <ContentsList
              entries={entries}
              active={active}
              label="Sections of this document"
              onPick={() => setOpen(false)}
            />
          </div>
        </>
      )}
    </div>
  );
}

/**
 * A page read with its contents beside it (a wiki-level document, a story): the column on wide screens, the drawer
 * button at the top on narrow ones. `contentsKey` changes when the page shows something else.
 */
export function WithContents({ children, contentsKey }: { children: ReactNode; contentsKey: unknown }) {
  const root = useRef<HTMLDivElement>(null);
  const entries = useContents(root, contentsKey);
  const active = useActiveSection(entries);
  return (
    <div className={`reading-layout${entries.length ? '' : ' reading-layout-plain'}`}>
      <ContentsColumn entries={entries} active={active} />
      <div ref={root} className="reading-main">
        <ContentsDrawer entries={entries} active={active} />
        {children}
      </div>
    </div>
  );
}
