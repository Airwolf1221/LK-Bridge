/**
 * W4c.5 (ADR 0126): the wiki tells whoever listens that it changed: a revision applied or reverted, a finding dismissed
 * or left by a sweep, a question answered or settled. The dashboard's live stream relays it as a `wiki` event, and Review
 * and Wiki Questions reload on it. One notifier for every wiki this process opens, so it works however a wiki was
 * opened. A listener can never break a write; a preview (a revision applied and rolled back)
 * says nothing, run inside `quietly`.
 */

import type { WikiScope } from './scope-types.js';
export interface WikiChange {
  /** The wiki's slug (its project's name). */
  readonly wiki: string;
  /**
   * W4d.4 (ADR 0131): `feedback`, an entry of the feedback log filed, noted or given a status (never canon). W5a.2 (ADR
   * 0134): `images`, an art import batch started or finished.
   */
  readonly change:
    | 'applied'
    | 'reverted'
    | 'finding'
    | 'question'
    | 'feedback'
    | 'images'
    | 'review'
    | 'workstream'
    | 'enrichment';
  /** A sweep handout, outcome or finish also changes Overview's last sweep. */
  readonly sweep?: true;
  readonly revision?: string;
  readonly scope?: WikiScope;
}

const listeners = new Set<(c: WikiChange) => void>();
let quiet = 0;

/** Subscribes; returns the unsubscribe function. */
export function onWikiChange(cb: (c: WikiChange) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export const collecting = () => !quiet && listeners.size > 0;

/** Says that a wiki changed (nothing, inside `quietly`). */
export function wikiChanged(c: WikiChange): void {
  if (quiet > 0) return;
  if (!listeners.size) return;
  // Queue after the synchronous transaction, in commit order. A new listener must not hear older edits.
  const targets = [...listeners];
  queueMicrotask(() => {
    for (const cb of targets) {
      if (!listeners.has(cb)) continue;
      try {
        cb(c);
      } catch {
        // A listener never breaks a write or prevents another listener hearing it.
      }
    }
  });
}

/** Runs `fn` saying nothing of what it changes (a preview that is rolled back). */
export function quietly<T>(fn: () => T): T {
  quiet++;
  try {
    return fn();
  } finally {
    quiet--;
  }
}
