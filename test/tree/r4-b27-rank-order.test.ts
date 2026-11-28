/**
 * R4 B27: LegendKeeper's sibling order, in one place (src/tree/rank.ts). Ranks compare by code units (digits, then upper
 * case, then lower case, position by position; never by locale), ties by id, no rank last. The live side (a parent's
 * children taken from a listing, which comes in id order, then put in this order: the audit fixes' `listChildren`, the
 * verify step's sibling list), the tree's SQL and the snapshot side (`childrenByRank`, what the audit judges) agree on
 * every case of one shared table (test/tree/rank-cases.ts).
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { compareCodeUnits, compareRank, inSiblingOrder, SIBLING_ORDER_SQL } from '../../src/tree/rank.js';
import { childrenByRank } from '../../src/audits/snapshot-tree.js';
import type { AuditModel } from '../../src/audits/reader.js';
import { RANK_CASES, type RankCase } from './rank-cases.js';

const ids = (xs: readonly { id: string }[]) => xs.map((x) => x.id);

/** The live side: the listing's rows (id order) put in LegendKeeper's order, as `listChildren` does. */
const live = (c: RankCase) => ids(inSiblingOrder(c.siblings.map((s) => ({ ...s, name: `[BSRC] ${s.id}` }))));

/** The tree's side: the same rows in SQLite, ordered by the tree's own clause. */
function sql(c: RankCase): string[] {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE kids (id TEXT NOT NULL PRIMARY KEY, rank TEXT)');
    const put = db.prepare('INSERT INTO kids (id, rank) VALUES (?, ?)');
    for (const s of c.siblings) put.run(s.id, s.rank);
    return (db.prepare(`SELECT id FROM kids ORDER BY ${SIBLING_ORDER_SQL}`).all() as { id: string }[]).map(
      (r) => r.id,
    );
  } finally {
    db.close();
  }
}

/** The snapshot side: the audit's model of the same pages, ordered as the audit orders them. */
function snapshot(c: RankCase): string[] {
  const pages = new Map(
    c.siblings.map((s) => [s.id, { id: s.id, parentId: 'parent01', rank: s.rank }] as const),
  );
  const model = { pages } as unknown as AuditModel;
  return ids(childrenByRank(model).get('parent01') ?? []);
}

/** What a locale sort would give (the mistake the table must catch). */
const locale = (c: RankCase) =>
  ids(
    [...c.siblings].sort((a, b) => (a.rank ?? '￿').localeCompare(b.rank ?? '￿') || a.id.localeCompare(b.id)),
  );

describe('compareRank: LegendKeeper’s sibling order', () => {
  const r = (rank: string | null, id = 'x') => ({ rank, id });

  it('a digit before a letter at the same position: PT2 before PTW (the owner’s case)', () => {
    expect(compareRank(r('PT2'), r('PTW'))).toBeLessThan(0);
    expect(compareRank(r('PTW'), r('PT2'))).toBeGreaterThan(0);
  });

  it('digits, then upper case, then lower case, position by position', () => {
    expect(compareRank(r('P9'), r('PA'))).toBeLessThan(0);
    expect(compareRank(r('PZ'), r('Pa'))).toBeLessThan(0);
    expect(compareRank(r('PTW'), r('PTa'))).toBeLessThan(0);
    // The first position that differs decides, whatever follows.
    expect(compareRank(r('A9zz'), r('B000'))).toBeLessThan(0);
  });

  it('a rank before every longer rank it begins; an empty rank the lowest', () => {
    expect(compareRank(r('PT'), r('PT0'))).toBeLessThan(0);
    expect(compareRank(r(''), r('0'))).toBeLessThan(0);
  });

  it('equal ranks by id (code units); no rank last, then by id', () => {
    expect(compareRank(r('M', 'b'), r('M', 'a'))).toBeGreaterThan(0);
    expect(compareRank(r('M', 'Zeta'), r('M', 'alpha'))).toBeLessThan(0);
    expect(compareRank(r(null), r('zzzz'))).toBeGreaterThan(0);
    expect(compareRank(r(null, 'a'), r(null, 'b'))).toBeLessThan(0);
    expect(compareRank(r('M', 'a'), r('M', 'a'))).toBe(0);
  });

  it('never a locale comparison: where a locale sort disagrees, code units win', () => {
    expect('PTW'.localeCompare('PTa')).toBeGreaterThan(0);
    expect(compareRank(r('PTW'), r('PTa'))).toBeLessThan(0);
    expect(compareCodeUnits('B', 'a')).toBeLessThan(0);
    expect('B'.localeCompare('a')).toBeGreaterThan(0);
  });

  it('inSiblingOrder sorts a copy, never the list it is given', () => {
    const given = [r('PTW', 'gicult31'), r('PT2', 'govcul31')];
    expect(ids(inSiblingOrder(given))).toEqual(['govcul31', 'gicult31']);
    expect(ids(given)).toEqual(['gicult31', 'govcul31']);
  });
});

describe('one table: the live side, the tree’s SQL and the snapshot side agree on every case', () => {
  for (const c of RANK_CASES) {
    it(c.what, () => {
      // The table lists each case as a listing gives it: in id order.
      expect(ids(c.siblings)).toEqual([...ids(c.siblings)].sort(compareCodeUnits));
      expect(live(c)).toEqual(c.order);
      expect(sql(c)).toEqual(c.order);
      expect(snapshot(c)).toEqual(c.order);
      if (c.localeWrong) expect(locale(c)).not.toEqual(c.order);
    });
  }

  it('covers the owner’s case, a digit and a letter at the same position, and a listing order unlike the visible one', () => {
    const owner = RANK_CASES.find((c) => c.siblings.some((s) => s.id === 'govcul31'))!;
    expect(owner.order).toEqual(['govcul31', 'gicult31']);
    expect(RANK_CASES.filter((c) => c.localeWrong).length).toBeGreaterThanOrEqual(2);
    // Most cases are listed in an order unlike LegendKeeper's: the listing must never stand for the visible order.
    expect(RANK_CASES.filter((c) => ids(c.siblings).join() !== c.order.join()).length).toBeGreaterThanOrEqual(
      6,
    );
  });
});
