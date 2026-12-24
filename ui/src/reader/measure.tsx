/**
 * UI-3 (ADR 0151, amendment of 24 December 2026): measuring the time between any two events. This is the small part
 * that every page carries: what is being measured, kept for this browser tab (sessionStorage, so it survives moving
 * between pages, tabs and timelines, and goes when the tab is closed), and the “Measure from here” and “Measure to here”
 * buttons. The bar itself is in its own chunk (./measure-bar.tsx), loaded only while measuring.
 */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

/** An event, as picked. */
export interface Picked {
  uid: string;
  name: string;
  href: string;
}

interface Measuring {
  from: Picked | null;
  to: Picked | null;
}

export interface MeasureApi extends Measuring {
  /** Whether the bar should take focus next (it was just opened, or an answer just arrived). */
  focus: 'search' | 'answer' | null;
  start: (e: Picked) => void;
  finish: (e: Picked) => void;
  /** “Choose another”: keeps the first event. */
  again: () => void;
  close: () => void;
  focused: () => void;
}

const KEY = 'lkb.reader.measure';

const isPicked = (x: unknown): x is Picked =>
  !!x &&
  typeof (x as Picked).uid === 'string' &&
  typeof (x as Picked).name === 'string' &&
  typeof (x as Picked).href === 'string';

function load(): Measuring {
  try {
    const raw = window.sessionStorage?.getItem(KEY);
    const got = raw ? (JSON.parse(raw) as Partial<Measuring>) : null;
    if (got && isPicked(got.from)) return { from: got.from, to: isPicked(got.to) ? got.to : null };
  } catch {
    /* nothing kept, or nothing readable: not measuring */
  }
  return { from: null, to: null };
}

function save(m: Measuring) {
  try {
    if (m.from) window.sessionStorage?.setItem(KEY, JSON.stringify(m));
    else window.sessionStorage?.removeItem(KEY);
  } catch {
    // Keeping it is a courtesy: the bar still works for this page.
  }
}

const MeasureContext = createContext<MeasureApi | null>(null);

/** What is being measured, for the reader's pages. */
export function MeasureProvider({ children }: { children: ReactNode }) {
  const [m, setM] = useState<Measuring>(load);
  const [focus, setFocus] = useState<MeasureApi['focus']>(null);
  const set = useCallback((next: Measuring, f: MeasureApi['focus']) => {
    save(next);
    setM(next);
    setFocus(f);
  }, []);
  const api = useMemo<MeasureApi>(
    () => ({
      ...m,
      focus,
      start: (e) => set({ from: e, to: null }, 'search'),
      finish: (e) => m.from && e.uid !== m.from.uid && set({ from: m.from, to: e }, 'answer'),
      again: () => set({ from: m.from, to: null }, 'search'),
      close: () => set({ from: null, to: null }, null),
      focused: () => setFocus(null),
    }),
    [m, focus, set],
  );
  return <MeasureContext.Provider value={api}>{children}</MeasureContext.Provider>;
}

/** The measuring, or null outside the reader. */
export function useMeasure(): MeasureApi | null {
  return useContext(MeasureContext);
}

/**
 * “Measure from here”, or while measuring from another event “Measure to here”. Offered whatever the event's date:
 * one that cannot be measured is said so in the bar, rather than the button being hidden.
 */
export function MeasureButton({ event, className = 'small' }: { event: Picked; className?: string }) {
  const m = useMeasure();
  if (!m) return null;
  if (m.from?.uid === event.uid)
    return (
      <span className="muted small-text" data-testid="measure-here">
        Measuring from here
      </span>
    );
  const to = m.from !== null;
  return (
    <button
      type="button"
      className={className}
      data-testid={to ? 'measure-to' : 'measure-from'}
      onClick={() => (to ? m.finish(event) : m.start(event))}
    >
      {to ? 'Measure to here' : 'Measure from here'}
    </button>
  );
}
