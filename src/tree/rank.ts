/**
 * R4 B27: LegendKeeper's sibling order, in one place.
 *
 * LegendKeeper orders siblings by `rank` with a plain code-unit comparison: digits before upper case before lower case,
 * position by position (`PT2` before `PTW`; `PTW` before `PTa`), a rank before every longer rank it begins (`PT`
 * before `PT0`), never by locale. Two siblings of the same rank are ordered by id; a sibling without a rank comes last.
 * This is the order the dashboard shows and exactly the order the tree's queries give (`ORDER BY rank IS NULL, rank
 * COLLATE BINARY, id`, src/tree/queries.ts: an empty rank is a rank there, the lowest). A listing (`listResources`) is
 * NOT in that order: it comes in id order, so a parent's children taken from it are sorted with `compareRank` before
 * anything reads their order (the out-of-order fix's "here" and "then", a new page's alphabetical place). Ranks are never
 * compared with `localeCompare`.
 */

/**
 * The same order in SQL, for the tree's queries (`ORDER BY <this>`): no rank last, then the rank in binary (code-unit)
 * order, then the id. `compareRank` and this clause agree on every list (test/tree/r4-b27-rank-order.test.ts).
 */
export const SIBLING_ORDER_SQL = 'rank IS NULL, rank COLLATE BINARY, id';

/** Code-unit order (never locale order): what LegendKeeper's rank sort does. */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Anything with a rank and an id (a tree node, a listed resource, an audit page). */
export interface Ranked {
  readonly rank?: unknown;
  readonly id?: unknown;
}

const rankOf = (x: Ranked): string | null => (typeof x.rank === 'string' ? x.rank : null);
const idOf = (x: Ranked): string => (typeof x.id === 'string' ? x.id : '');

/** Two siblings in LegendKeeper's order: by rank (code units; none last), then by id. */
export function compareRank(a: Ranked, b: Ranked): number {
  const ra = rankOf(a);
  const rb = rankOf(b);
  if (ra !== rb) {
    if (ra === null) return 1;
    if (rb === null) return -1;
    return compareCodeUnits(ra, rb);
  }
  return compareCodeUnits(idOf(a), idOf(b));
}

/** The siblings in LegendKeeper's order (a sorted copy). */
export function inSiblingOrder<T extends Ranked>(siblings: readonly T[]): T[] {
  return [...siblings].sort(compareRank);
}
