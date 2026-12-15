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
  /** W4c.4 (ADR 0125): the section the draft is of (absent: the whole document). */
  section?: { start: string; uids: string[]; after: string | null; before: string | null };
}

/**
 * A document's draft, or (W4c.4) one section's: each section keeps its own, by its first passage. The key keeps the
 * `live` it had while there was a trial wiki too (W4f), so a draft kept before stays found.
 */
export const draftKey = (document: string, section?: string | null) =>
  `lkb.wiki.draft:live:${document}${section ? `#${section}` : ''}`;

/** Every draft of a document, the whole document's and each section's, newest first. */
export function draftsOf(document: string): { key: string; draft: Draft }[] {
  const prefix = draftKey(document);
  const out: { key: string; draft: Draft }[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key || (key !== prefix && !key.startsWith(`${prefix}#`))) continue;
      const d = readDraft(key);
      if (d) out.push({ key, draft: d });
    }
  } catch {
    // No storage: no drafts.
  }
  return out.sort((a, b) => b.draft.at - a.draft.at);
}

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
