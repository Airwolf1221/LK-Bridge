/**
 * W4c.4 (ADR 0125): what the editor asks or offers appears where the owner is writing. A floating panel is placed from
 * the editor's own coordinates (the caret, a clicked mention, a toolbar button): below its anchor, flipped above when
 * there is no room below, kept inside the viewport on every side, and placed again as the caret moves, the page scrolls
 * or the window changes size. Where there is no layout to place it by (no coordinates), it stays in the page's flow.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** A point to place a panel against, in viewport coordinates: its left, and the top and bottom of its line. */
export interface Anchor {
  left: number;
  top: number;
  bottom: number;
}

export interface Placed {
  left: number;
  top: number;
  /** Set when the panel is taller than the room there is: it scrolls inside. */
  maxHeight?: number;
  /** Above its anchor (there was no room below). */
  above: boolean;
}

/** Where a panel of `size` goes against `anchor` in a viewport of `view`, keeping `margin` from every edge. */
export function placeAt(
  anchor: Anchor,
  size: { width: number; height: number },
  view: { width: number; height: number },
  gap = 6,
  margin = 8,
): Placed {
  const placed = placeNear(anchor, size, view, gap, margin);
  // An anchor out of view (the caret scrolled away) still gives a panel inside the window, at the nearer edge.
  const height = placed.maxHeight ?? Math.min(size.height, view.height - 2 * margin);
  const top = Math.max(margin, Math.min(placed.top, view.height - margin - height));
  return { ...placed, top };
}

function placeNear(
  anchor: Anchor,
  size: { width: number; height: number },
  view: { width: number; height: number },
  gap: number,
  margin: number,
): Placed {
  const width = Math.min(size.width, view.width - 2 * margin);
  const left = Math.max(margin, Math.min(anchor.left, view.width - margin - width));
  const below = view.height - margin - (anchor.bottom + gap);
  const above = anchor.top - gap - margin;
  const room = Math.max(below, above);
  const height = Math.min(size.height, Math.max(room, view.height - 2 * margin));
  if (size.height <= below)
    return { left, top: Math.min(anchor.bottom + gap, view.height - margin - height), above: false };
  if (size.height <= above)
    return { left, top: Math.max(margin, anchor.top - gap - size.height), above: true };
  // Taller than either side: the larger side, scrolling inside, never past an edge.
  if (below >= above)
    return {
      left,
      top: Math.max(margin, Math.min(anchor.bottom + gap, view.height - margin - Math.max(below, 80))),
      maxHeight: Math.max(below, 80),
      above: false,
    };
  return { left, top: margin, maxHeight: Math.min(height, Math.max(above, 80)), above: true };
}

/** A rectangle with no size at the origin is no layout at all (a test's document): there is nothing to place by. */
export function anchorOf(
  r: { left: number; top: number; bottom: number; right?: number } | null,
): Anchor | null {
  if (!r) return null;
  if (r.left === 0 && r.top === 0 && r.bottom === 0 && (r.right ?? 0) === 0) return null;
  return { left: r.left, top: r.top, bottom: r.bottom };
}

export function Floating({
  anchor,
  follow,
  className = '',
  children,
  testId,
  ...aria
}: {
  /** Read each time the panel is placed (so it follows the caret). */
  anchor: () => Anchor | null;
  /** Anything that moves the anchor (the caret's position): the panel is placed again when it changes. */
  follow?: unknown;
  className?: string;
  children: ReactNode;
  testId?: string;
  role?: string;
  'aria-label'?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<Placed | 'inline' | null>(null);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const place = useCallback(() => {
    const el = ref.current;
    const a = anchorRef.current();
    if (!el || !a) {
      setPlaced('inline');
      return;
    }
    const next = placeAt(
      a,
      { width: el.offsetWidth, height: el.scrollHeight || el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPlaced((was) =>
      was !== 'inline' &&
      was &&
      was.left === next.left &&
      was.top === next.top &&
      was.maxHeight === next.maxHeight
        ? was
        : next,
    );
  }, []);
  useLayoutEffect(() => {
    place();
  }, [place, follow]);
  useEffect(() => {
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => place()) : null;
    if (observer && ref.current) observer.observe(ref.current);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      observer?.disconnect();
    };
  }, [place]);
  const style =
    placed === 'inline'
      ? undefined
      : placed
        ? {
            position: 'fixed' as const,
            left: placed.left,
            top: placed.top,
            ...(placed.maxHeight !== undefined
              ? { maxHeight: placed.maxHeight, overflowY: 'auto' as const }
              : {}),
          }
        : // Measured before it is placed: out of sight, at its own width.
          { position: 'fixed' as const, left: 0, top: 0, visibility: 'hidden' as const };
  return (
    <div
      ref={ref}
      className={`floating ${placed === 'inline' ? 'floating-inline' : ''} ${className}`}
      style={style}
      data-testid={testId}
      data-placed={placed === 'inline' ? 'inline' : placed ? (placed.above ? 'above' : 'below') : 'measuring'}
      {...aria}
    >
      {children}
    </div>
  );
}
