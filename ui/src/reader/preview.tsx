/**
 * R2.2 (ADR 0152, part 6): a link's preview card. On a desktop (a mouse, a screen that hovers), resting the pointer on
 * a link to an entity's page shows, after a pause, a small card: its name, type, span, portrait thumbnail and
 * description. Never on touch. Escape closes it. It stands below the link (above it when there is no room), never over
 * the line the pointer is on. Previews are kept (per page address and date) so a second hover shows at once.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api';
import { BASE } from '../router';
import { useReadPath } from './cache';

export interface LinkPreviewData {
  uid: string;
  name: string;
  type: string;
  typeLabel: string;
  span: string | null;
  portrait: { src: string; name: string } | null;
  description: string | null;
}

/** The reader's own addresses that are not an entity's page (the first part of `/w/…`). */
const NOT_ENTITY = new Set([
  'search',
  'browse',
  'geography',
  'documents',
  'chronology',
  'collections',
  'collection',
  'timelines',
  'timeline',
  'gallery',
  'types',
  'maps',
  'map',
  'new',
  'doc',
  'story',
]);

/** The entity address a reader link opens (`/ui/w/<address>[/<tab>]`), or null for any other link. */
export function entityAddressOf(href: string | null): string | null {
  if (!href) return null;
  const path = href.split(/[?#]/)[0] ?? '';
  const prefix = `${BASE}/w/`;
  if (!path.startsWith(prefix)) return null;
  const first = path.slice(prefix.length).split('/')[0] ?? '';
  if (!first || NOT_ENTITY.has(first)) return null;
  try {
    return decodeURIComponent(first);
  } catch {
    return null;
  }
}

/** How long the pointer rests on a link before its card shows (ms). */
export const PREVIEW_DELAY = 450;

const kept = new Map<string, Promise<LinkPreviewData | null>>();

/** The preview at `path`, read once and kept (a failed read is forgotten, so it is tried again later). */
export function previewAt(path: string): Promise<LinkPreviewData | null> {
  let p = kept.get(path);
  if (!p) {
    p = api.get<LinkPreviewData>(path).catch(() => {
      kept.delete(path);
      return null;
    });
    kept.set(path, p);
  }
  return p;
}

/** For tests: forgets every kept preview. */
export function forgetPreviews(): void {
  kept.clear();
}

/** Whether this device hovers with a fine pointer (a desktop); never on a touch screen. */
function hovers(): boolean {
  return (
    typeof window.matchMedia !== 'function' || window.matchMedia('(hover: hover) and (pointer: fine)').matches
  );
}

interface Shown {
  data: LinkPreviewData;
  link: HTMLAnchorElement;
  top: number;
  left: number;
  above: boolean;
}

const CARD_WIDTH = 320;
const GAP = 6;

/** Where the card stands: below the link's line, or above it when the window has no room below. */
export function placeCard(
  rect: { top: number; bottom: number; left: number },
  view: { width: number; height: number },
  cardHeight = 160,
): { top: number; left: number; above: boolean } {
  const above = rect.bottom + GAP + cardHeight > view.height && rect.top - GAP - cardHeight > 0;
  const left = Math.max(8, Math.min(rect.left, view.width - CARD_WIDTH - 8));
  return { top: above ? rect.top - GAP - cardHeight : rect.bottom + GAP, left, above };
}

/** Listens inside `root` for links to entity pages, and shows their card. Mounted once, by the reader. */
export function LinkPreviews({ root }: { root: RefObject<HTMLElement | null> }) {
  const pathOf = useReadPath();
  const [shown, setShown] = useState<Shown | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const over = useRef<HTMLAnchorElement | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const hide = useCallback(() => {
    cancel();
    over.current = null;
    setShown(null);
  }, []);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || !hovers()) return;
      const a = (e.target as Element | null)?.closest?.('a');
      if (!(a instanceof HTMLAnchorElement) || a === over.current) return;
      const address = entityAddressOf(a.getAttribute('href'));
      if (!address) return;
      cancel();
      over.current = a;
      const path = pathOf(`preview?ref=${encodeURIComponent(address)}`);
      if (!path) return;
      timer.current = setTimeout(() => {
        void previewAt(path).then((data) => {
          if (!data || over.current !== a || !a.isConnected) return;
          const r = a.getBoundingClientRect();
          const at = placeCard(r, { width: window.innerWidth, height: window.innerHeight });
          setShown({
            data,
            link: a,
            top: at.top + window.scrollY,
            left: at.left + window.scrollX,
            above: at.above,
          });
        });
      }, PREVIEW_DELAY);
    };
    const onOut = (e: PointerEvent) => {
      const a = (e.target as Element | null)?.closest?.('a');
      if (!a || a !== over.current) return;
      const to = e.relatedTarget as Node | null;
      if (to && (a.contains(to) || card.current?.contains(to))) return;
      hide();
    };
    el.addEventListener('pointerover', onOver);
    el.addEventListener('pointerout', onOut);
    el.addEventListener('pointerdown', hide);
    return () => {
      el.removeEventListener('pointerover', onOver);
      el.removeEventListener('pointerout', onOut);
      el.removeEventListener('pointerdown', hide);
    };
  }, [root, pathOf, hide]);

  // Escape closes it; scrolling or leaving the page drops it.
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', hide, { passive: true });
    window.addEventListener('popstate', hide);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', hide);
      window.removeEventListener('popstate', hide);
    };
  }, [shown, hide]);
  useEffect(() => () => cancel(), []);

  if (!shown) return null;
  const d = shown.data;
  return createPortal(
    <div
      ref={card}
      className={`link-preview${shown.above ? ' link-preview-above' : ''}`}
      role="tooltip"
      data-testid="link-preview"
      style={{ top: shown.top, left: shown.left, width: CARD_WIDTH }}
      onPointerLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !shown.link.contains(e.relatedTarget)) hide();
      }}
    >
      {d.portrait && <img className="link-preview-portrait" src={d.portrait.src} alt="" loading="lazy" />}
      <div className="link-preview-text">
        <p className="link-preview-name">{d.name}</p>
        <p className="link-preview-meta muted small-text">
          {d.typeLabel}
          {d.span ? ` · ${d.span}` : ''}
        </p>
        {d.description && <p className="link-preview-description small-text">{d.description}</p>}
      </div>
    </div>,
    document.body,
  );
}
