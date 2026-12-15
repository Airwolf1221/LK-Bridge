/**
 * W4c.1 (ADR 0122): an unsaved edit kept in the browser, so a reload or a lost connection loses nothing. Kept apart
 * from the editor (which loads only when the owner starts editing) so the reader can say a draft is waiting. Every
 * access is in try/catch: a private window or a full store loses the draft, never the page.
 */

export interface Draft {
  v: 1;
  at: number;
  doc: Record<string, unknown>;
  base: Record<string, number>;
  original: [string, string][];
  names: [string, { name: string; stub?: { type: string }; notEntity?: string }][];
}

export const draftKey = (wiki: string, document: string) => `lkb.wiki.draft:${wiki}:${document}`;

export function readDraft(key: string): Draft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const d = JSON.parse(raw) as Draft;
    return d && d.v === 1 && d.doc && d.base ? d : null;
  } catch {
    return null;
  }
}

/** Keeps the draft; false when the browser would not (the page says so once). */
export function writeDraft(key: string, d: Draft): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(d));
    return true;
  } catch {
    return false;
  }
}

export function dropDraft(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Nothing to do: the draft goes with the browser's storage.
  }
}
