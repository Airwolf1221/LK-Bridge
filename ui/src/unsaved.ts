/**
 * DASH-2 (brief #324): unsaved work, wherever it is on the page. Any form with unsaved text or drawing says so with
 * `useUnsaved`: leaving within the dashboard (a link, Back) asks first, and so does the browser's own leaving (a reload,
 * closing the tab). Several forms can be open at once: each is a guard of its own, and leaving asks once for them all.
 * The session ending does not take the owner off a page with unsaved work (`api.ts`).
 *
 * Answers and map drawings are also kept in the browser (`readKept`, `keep`, `dropKept`), as the editor keeps its
 * drafts (`editor/drafts.ts`): offered back when the question or map is opened again, and dropped once saved. Every
 * access is in try/catch: a private window or a full store loses the draft, never the page.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** What stops leaving the page: each returns the question to ask, or null. */
const guards = new Set<() => string | null>();

/** The questions the unsaved forms on the page ask now (none: nothing unsaved). */
export function unsavedQuestions(): string[] {
  const out: string[] = [];
  for (const g of guards) {
    const q = g();
    if (q && !out.includes(q)) out.push(q);
  }
  return out;
}

/** Whether anything on the page is unsaved now. */
export const hasUnsavedWork = (): boolean => unsavedQuestions().length > 0;

/** Whether the owner may leave the page now: asked once, for every unsaved form together. */
export function mayLeave(): boolean {
  const asks = unsavedQuestions();
  if (!asks.length) return true;
  return window.confirm(asks.length === 1 ? asks[0]! : `${asks.join('\n\n')}\n\nLeave anyway?`);
}

/** While `question` is set, leaving the page within the dashboard asks it first (the browser's leaving is not covered). */
export function useLeaveGuard(question: string | null): void {
  // In layout: a form saved or discarded stops asking at once (a navigation straight after does not ask).
  useLayoutEffect(() => {
    if (!question) return;
    const g = () => question;
    guards.add(g);
    return () => {
      guards.delete(g);
    };
  }, [question]);
}

/**
 * While `question` is set (the form holds unsaved text or drawing), leaving asks it: by a link or Back within the
 * dashboard, and by the browser's reload warning. Null: nothing unsaved, nothing asked.
 */
export function useUnsaved(question: string | null): void {
  useLeaveGuard(question);
  useEffect(() => {
    if (!question) return;
    const on = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', on);
    return () => window.removeEventListener('beforeunload', on);
  }, [question]);
}

/** Whether `value` differs from what it was when the form opened (or was last saved: `reset`). */
export function useChanged(value: unknown): { changed: boolean; reset: () => void } {
  const now = JSON.stringify(value);
  const [first, setFirst] = useState(now);
  const latest = useRef(now);
  latest.current = now;
  return { changed: now !== first, reset: () => setFirst(latest.current) };
}

// ------------------------------------------------------------------------------------------- kept drafts

/** A draft kept in the browser, with when it was kept. */
export interface Kept<T> {
  at: number;
  value: T;
}

const PREFIX = 'lkb.kept:';

export function readKept<T>(key: string): Kept<T> | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const k = JSON.parse(raw) as Kept<T>;
    return k && typeof k.at === 'number' && 'value' in k ? k : null;
  } catch {
    return null;
  }
}

/** Keeps the draft; false when the browser would not. */
export function keep<T>(key: string, value: T): boolean {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify({ at: Date.now(), value }));
    return true;
  } catch {
    return false;
  }
}

export function dropKept(key: string): void {
  try {
    window.localStorage.removeItem(PREFIX + key);
  } catch {
    // Nothing to do: the draft goes with the browser's storage.
  }
}
