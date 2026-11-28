/**
 * R4 B27: ONE table of sibling lists that every side ordering siblings must agree on. test/tree/r4-b27-rank-order.test.ts
 * runs it through the comparator (`compareRank`, what the live side uses on a listing), the tree's SQL and the snapshot
 * side's `childrenByRank`; test/f6b/r4-b27-rank-order.test.ts seeds the cases LegendKeeper can hold in a world and checks
 * the snapshot, the tree and the live listing against LegendKeeper's own order.
 *
 * Each case lists its siblings in id order, as a listing (`listResources`) gives them, and the ids in the order
 * LegendKeeper shows them: by rank in code units (digits, then upper case, then lower case, position by position), ties
 * by id, no rank last.
 */
export interface RankCase {
  readonly what: string;
  /** In id order, as a listing gives them. */
  readonly siblings: readonly { readonly id: string; readonly rank: string | null }[];
  /** The ids in LegendKeeper's order. */
  readonly order: readonly string[];
  /** A shape LegendKeeper does not give a page (no rank, an empty one, upper-case ids): checked off-world only. */
  readonly unitOnly?: true;
  /** A locale sort (`localeCompare`) gets this case wrong: the table tells the two apart. */
  readonly localeWrong?: true;
}

export const RANK_CASES: readonly RankCase[] = [
  {
    // The owner's live case under "[NAV] Mehranan Empire Institutions": the listing gives gicult31 first, LegendKeeper
    // shows govcul31 first. A locale sort agrees here (digits first there too); the listing's order does not.
    what: 'the owner’s case: ids gicult31/govcul31, ranks PTW/PT2 (a digit before a letter at the same position)',
    siblings: [
      { id: 'gicult31', rank: 'PTW' },
      { id: 'govcul31', rank: 'PT2' },
    ],
    order: ['govcul31', 'gicult31'],
  },
  {
    what: 'digits, upper case and lower case at the same position: 0–9, then A–Z, then a–z',
    siblings: [
      { id: 'b27d0001', rank: 'Pa' },
      { id: 'b27d0002', rank: 'PZ' },
      { id: 'b27d0003', rank: 'P9' },
      { id: 'b27d0004', rank: 'PA' },
      { id: 'b27d0005', rank: 'P0' },
      { id: 'b27d0006', rank: 'Pz' },
    ],
    order: ['b27d0005', 'b27d0003', 'b27d0004', 'b27d0002', 'b27d0001', 'b27d0006'],
    localeWrong: true,
  },
  {
    what: 'upper case before lower case at the same position (a locale sort puts PTa first)',
    siblings: [
      { id: 'b27u0001', rank: 'PTa' },
      { id: 'b27u0002', rank: 'PTW' },
    ],
    order: ['b27u0002', 'b27u0001'],
    localeWrong: true,
  },
  {
    what: 'a rank before every longer rank it begins',
    siblings: [
      { id: 'b27p0001', rank: 'PT0' },
      { id: 'b27p0002', rank: 'PTW' },
      { id: 'b27p0003', rank: 'PT' },
    ],
    order: ['b27p0003', 'b27p0001', 'b27p0002'],
  },
  {
    what: 'a listing in exactly the reverse of the visible order',
    siblings: [
      { id: 'b27r0001', rank: 'U' },
      { id: 'b27r0002', rank: 'T' },
      { id: 'b27r0003', rank: 'S' },
      { id: 'b27r0004', rank: 'R' },
      { id: 'b27r0005', rank: 'Q' },
    ],
    order: ['b27r0005', 'b27r0004', 'b27r0003', 'b27r0002', 'b27r0001'],
  },
  {
    what: 'equal ranks: by id',
    siblings: [
      { id: 'b27t0001', rank: 'M' },
      { id: 'b27t0002', rank: 'M' },
      { id: 'b27t0003', rank: 'L' },
    ],
    order: ['b27t0003', 'b27t0001', 'b27t0002'],
  },
  {
    what: 'equal ranks: by id in code units (upper case first; a locale sort puts alpha001 first)',
    siblings: [
      { id: 'Zeta0001', rank: 'M' },
      { id: 'alpha001', rank: 'M' },
      { id: 'beta0001', rank: 'L' },
    ],
    order: ['beta0001', 'Zeta0001', 'alpha001'],
    unitOnly: true,
    localeWrong: true,
  },
  {
    what: 'no rank: last, by id',
    siblings: [
      { id: 'n0', rank: null },
      { id: 'n1', rank: null },
      { id: 'n2', rank: '0' },
    ],
    order: ['n2', 'n0', 'n1'],
    unitOnly: true,
  },
  {
    what: 'an empty rank is a rank, the lowest',
    siblings: [
      { id: 'e1', rank: '0' },
      { id: 'e2', rank: '' },
    ],
    order: ['e2', 'e1'],
    unitOnly: true,
  },
];
