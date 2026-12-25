/**
 * TOOL-4 (brief #337): what a fact says beyond its property, value and dates, as every agent read gives it: the kind of
 * name, the role (an alias is a name in the role `alias`; a participant's attacker or defender), whose side it was on,
 * its note and its unresolved point. `wiki_entity`, `wiki_as_of`, `wiki_why` and the sweep's handout share this, so
 * that they cannot drift apart. A field that is not set adds nothing.
 */
import type { FactView } from './service.js';

/** How much of a note the sweep's handout gives: the rest is in `wiki_entity`. */
export const HANDOUT_NOTE_CHARS = 300;

/** A side as an agent reads it: the words, or the entity and its name (like a value). */
export type SideLine = string | { readonly entity: string; readonly name: string };

export interface FactDetails {
  readonly nameKind?: NonNullable<FactView['nameKind']>;
  readonly role?: string;
  readonly side?: SideLine;
  readonly note?: string;
  /** Set when the note was cut to fit a handout: says how much, and where the whole of it is. */
  readonly noteCut?: string;
  readonly point?: string;
}

export function sideLine(side: NonNullable<FactView['side']>): SideLine {
  return 'entity' in side ? { entity: side.entity, name: side.name } : side.text;
}

/** The fact's details; `noteChars` cuts its note (the handout only), saying that it did. */
export function factDetails(f: FactView, o: { noteChars?: number } = {}): FactDetails {
  const cut = f.note && o.noteChars !== undefined && f.note.length > o.noteChars;
  return {
    ...(f.nameKind ? { nameKind: f.nameKind } : {}),
    ...(f.role ? { role: f.role } : {}),
    ...(f.side ? { side: sideLine(f.side) } : {}),
    ...(f.note
      ? cut
        ? {
            note: `${f.note.slice(0, o.noteChars! - 1).trimEnd()}…`,
            noteCut: `the first ${o.noteChars} of ${f.note.length} characters: wiki_entity gives the whole note`,
          }
        : { note: f.note }
      : {}),
    ...(f.point ? { point: f.point } : {}),
  };
}
