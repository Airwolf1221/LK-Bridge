/**
 * A modal's focus (R2.1, ADR 0152; DASH-11): it moves into the box when it opens and goes back where it was when it
 * closes; Tab and Shift-Tab stay inside; Escape closes. The reader's `Dialog` and the dashboard's confirmation both hold
 * focus with it.
 */
import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

export const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Returns the box's keydown handler. `initial` chooses where focus starts (DASH-11: a dangerous confirmation starts on
 * Cancel); without it, or when it cannot take focus, the first control in the box does.
 */
export function useHeldFocus(
  box: RefObject<HTMLElement | null>,
  onClose: () => void,
  initial?: RefObject<HTMLElement | null>,
) {
  const back = useRef<Element | null>(null);
  useEffect(() => {
    back.current = document.activeElement;
    const chosen = initial?.current;
    const first =
      chosen && !chosen.hasAttribute('disabled')
        ? chosen
        : box.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box.current)?.focus();
    return () => {
      const b = back.current as HTMLElement | null;
      if (b && b.isConnected) b.focus();
    };
  }, []);
  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    if (!all.length) {
      e.preventDefault();
      return;
    }
    const first = all[0]!;
    const last = all[all.length - 1]!;
    const inside = box.current?.contains(document.activeElement) ?? false;
    if (e.shiftKey && (document.activeElement === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  };
}
