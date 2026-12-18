/**
 * R2.1 (ADR 0152, part 3): the order of an entity's documents.
 *
 * - **Automatic** (the default): a Core document first (one named “Core” or ending in “ Core”: “Character Core”,
 *   “Polity Core”, case ignored), several of them A–Z among themselves; then the rest, A–Z. A–Z ignores case and
 *   accents and sorts numbers naturally (“Book 2” before “Book 10”). A document made from a LegendKeeper index page
 *   (routing) comes last, as it always has.
 * - **Manual**: the owner has arranged them (by dragging a tab, or Move left and Move right). An entity's order is
 *   manual exactly when one of its live documents has a `position` (the column wiki-level documents already use, kept
 *   in each document's history, so Revert undoes a change of order); its documents then sort by position, any without
 *   one (moved in from elsewhere before this rule) after them in automatic order. A document made on, or moved to, an
 *   entity in manual order goes at the end.
 *
 * Sort A–Z returns an entity to automatic order by clearing its documents' positions (`order_documents` with
 * `automatic`). The same order is used wherever an entity's documents are listed: the reader's tab bar and contents,
 * `wiki_entity`, and anything else built on `WikiService.entity`.
 */

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/** Whether a document's name marks it as the entity's Core document. */
export function isCoreName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return n === 'core' || n.endsWith(' core');
}

export interface Orderable {
  readonly id: number;
  readonly name: string;
  readonly position: number | null;
  readonly routing?: boolean;
}

/** Automatic order: routing last; Core first; then A–Z (case, accents ignored; numbers natural); then by id. */
export function compareAutomatic(a: Orderable, b: Orderable): number {
  return (
    Number(a.routing === true) - Number(b.routing === true) ||
    Number(isCoreName(b.name)) - Number(isCoreName(a.name)) ||
    collator.compare(a.name, b.name) ||
    a.id - b.id
  );
}

/** Whether these (live) documents are in manual order: one of them has a position. */
export const isManual = (docs: readonly Orderable[]): boolean => docs.some((d) => d.position !== null);

/** An entity's live documents in their order (see the module comment). */
export function inDocumentOrder<T extends Orderable>(docs: readonly T[]): T[] {
  if (!isManual(docs)) return [...docs].sort(compareAutomatic);
  return [...docs].sort(
    (a, b) =>
      Number(a.position === null) - Number(b.position === null) ||
      (a.position !== null && b.position !== null ? a.position - b.position : 0) ||
      compareAutomatic(a, b),
  );
}
