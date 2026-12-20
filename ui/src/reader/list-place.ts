/** ADR 0154. A list position belongs to a history entry. Keep a second
 * visible row too in case the first one disappears during a live update. */
import { useLayoutEffect, useRef, type RefObject } from 'react';

interface Anchor {
  id: string;
  y: number;
}
interface ListPlace {
  key: string;
  anchors: Anchor[];
}

export function useListPlace(
  key: string,
  root: RefObject<HTMLElement | null>,
  content: unknown,
  locate?: (id: string) => number | undefined,
) {
  const pending = useRef<ListPlace | undefined>(undefined);
  const previous = useRef<unknown>(null);
  const interrupted = useRef(false);
  const locateRef = useRef(locate);
  locateRef.current = locate;
  const sample = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    if (!key) return;
    const url = location.pathname;
    interrupted.current = false;
    const saved = (history.state as { listPlace?: ListPlace } | null)?.listPlace;
    pending.current = saved?.key === key ? saved : undefined;
    let timer: number | undefined;
    let last = -Infinity;
    const record = () => {
      if (!root.current || url !== location.pathname) return;
      const line = document.querySelector('.reader-header')?.getBoundingClientRect().bottom ?? 0;
      const anchors: Anchor[] = [];
      for (const el of root.current.querySelectorAll<HTMLElement>('[data-live-row]')) {
        const { top, bottom } = el.getBoundingClientRect();
        if (bottom <= line || top >= window.innerHeight || !el.dataset.liveRow) continue;
        if (!anchors.length && top > line + 60 && window.scrollY === 0) return;
        anchors.push({ id: el.dataset.liveRow, y: top });
        if (anchors.length === 2) break;
      }
      pending.current = { key, anchors };
    };
    sample.current = record;
    let frame: number | undefined;
    const flush = () => {
      if (frame !== undefined) record();
      clearTimeout(timer);
      timer = undefined;
      if (!pending.current || url !== location.pathname) return;
      last = Date.now();
      try {
        history.replaceState({ ...history.state, listPlace: pending.current }, '');
      } catch {
        /* storage unavailable */
      }
    };
    const scroll = () => {
      if (typeof window.requestAnimationFrame !== 'function') {
        record();
        return;
      }
      // Windowing changes the mounted set in response to this same event.
      if (frame === undefined)
        frame = window.requestAnimationFrame(() => {
          frame = undefined;
          record();
        });
      if (timer === undefined) timer = window.setTimeout(flush, Math.max(0, 500 - (Date.now() - last)));
    };
    const cancel = () => {
      interrupted.current = true;
      if (!root.current) pending.current = undefined;
    };
    window.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('wiki-leave', flush);
    window.addEventListener('pagehide', flush);
    window.addEventListener('keydown', cancel);
    window.addEventListener('pointerdown', cancel);
    window.addEventListener('wheel', cancel, { passive: true });
    window.addEventListener('touchmove', cancel, { passive: true });
    return () => {
      clearTimeout(timer);
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.removeEventListener('keydown', cancel);
      window.removeEventListener('pointerdown', cancel);
      window.removeEventListener('scroll', scroll);
      window.removeEventListener('wiki-leave', flush);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('wheel', cancel);
      window.removeEventListener('touchmove', cancel);
    };
  }, [key, root]);
  useLayoutEffect(() => {
    if (!key || !root.current || !content || content === previous.current) return;
    previous.current = content;
    const anchors = pending.current?.anchors;
    if (!anchors?.length) {
      sample.current();
      return;
    }
    interrupted.current = false;
    const correct = () => {
      if (interrupted.current || !root.current) return;
      const rows = Array.from(root.current.querySelectorAll<HTMLElement>('[data-live-row]'));
      for (const a of anchors) {
        const y =
          rows.find((el) => el.dataset.liveRow === a.id)?.getBoundingClientRect().top ??
          locateRef.current?.(a.id);
        if (y === undefined) continue;
        if (Math.abs(y - a.y) > 0.5) window.scrollBy(0, Math.round(y - a.y));
        break;
      }
    };
    correct();
    // Initial placement of a virtual row uses estimates. Its overscan
    // neighbours get measured before the next paint, including wrapped dates.
    if (typeof requestAnimationFrame !== 'function') return;
    let frame: number;
    let lastHeight = -1;
    let stable = 0;
    const settle = () => {
      if (!root.current || interrupted.current) return;
      const height = root.current.getBoundingClientRect().height;
      stable = height === lastHeight ? stable + 1 : 0;
      lastHeight = height;
      correct();
      if (stable < 3) frame = requestAnimationFrame(settle);
      else sample.current();
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [key, root, content]);
}
