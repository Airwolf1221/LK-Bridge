import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useListPlace } from '../reader/list-place';
import type { WikiScope } from '../../../src/wiki/scope-types';
import type { WikiChange } from '../../../src/wiki/events';

export const questionsChanged = (s: WikiScope, _data: unknown, c: WikiChange) =>
  c.change === 'question' || !!(s.questions || s.points || s.gone || s.restored);

export const feedbackChanged = (_s: WikiScope, _data: unknown, c: WikiChange) => c.change === 'feedback';

/** Count arrivals by id, not by notifications. A status change or a replay
 * must not be counted as a new report. Wait for all sections before restoring. */
export function useActivity(key: string, ids: string[] | undefined, content?: unknown) {
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef<{ key: string; ids: Set<string> } | undefined>(undefined);
  const [count, setCount] = useState(0);
  const signature = ids?.join(',');
  const rows = useMemo(() => (ids ? new Set(ids) : null), [signature]);
  // A changed outcome may resize a row without changing any ids.
  const layout = useMemo(() => rows && { rows, content }, [rows, content]);
  useListPlace(key, root, layout);
  useLayoutEffect(() => {
    if (!rows) return;
    const old = previous.current;
    if (!old || old.key !== key) {
      previous.current = { key, ids: new Set(rows) };
      setCount(0);
      return;
    }
    // A move between two independently fetched sections may span two paints.
    let arrived = 0;
    for (const id of rows) {
      if (!old.ids.has(id)) arrived++;
      old.ids.add(id);
    }
    if (arrived) setCount((n) => n + arrived);
  }, [key, rows]);
  useEffect(() => {
    const clear = () => {
      if (window.scrollY === 0) setCount(0);
    };
    window.addEventListener('scroll', clear);
    return () => window.removeEventListener('scroll', clear);
  }, []);
  const notice = count > 0 && (
    <button
      className="live-arrivals small"
      onClick={() => {
        setCount(0);
        window.scrollTo(0, 0);
      }}
    >
      {count} new above ↑
    </button>
  );
  return { root, notice };
}

/** Restore the filters before requesting the page that owns a saved row.
 * Never store answers or draft text in the address or the history. */
export function useListFilter<T extends string | number>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    const v = (history.state as { wikiFilters?: Record<string, unknown> } | null)?.wikiFilters?.[key];
    return typeof v === typeof initial ? (v as T) : initial;
  });
  const set = (next: T) => {
    setValue(next);
    try {
      const h = history.state as { wikiFilters?: Record<string, unknown> } | null;
      history.replaceState({ ...h, wikiFilters: { ...h?.wikiFilters, [key]: next } }, '');
    } catch {
      /* Navigation still works without saved filters. */
    }
  };
  return [value, set] as const;
}
