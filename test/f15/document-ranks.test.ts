/**
 * v3 F15.2: document ranks. LegendKeeper's document ranks are plain strings in code-unit order, not base-62 fractional
 * indexing keys; the live Universal Chronology page's are `P T Y ^ a de e i n r t v y | }`. The helper places a document
 * between any two of them (src/tree/rank-between.ts), where the map helper (src/maps/rank.ts) refuses.
 */
import { describe, expect, it } from 'vitest';
import { keyBetween, rankAmong } from '../../src/maps/rank.js';
import { documentRankAmong, rankBetween } from '../../src/tree/rank-between.js';
import { compareRank } from '../../src/tree/rank.js';
import { placeAfter, type PageDocument } from '../../src/chronology/main-links.js';

/** The live page's document ranks, as the owner read them. */
const LIVE = ['P', 'T', 'Y', '^', 'a', 'de', 'e', 'i', 'n', 'r', 't', 'v', 'y', '|', '}'];
const docs = (ranks: readonly string[]): PageDocument[] =>
  ranks.map((rank, i) => ({ id: `d${i}`, name: `Document ${i}`, rank, type: 'page' }));
/** The bridge's own comparison (code units, then id). */
const sorted = (xs: readonly { id: string; rank: string | null }[]) =>
  [...xs].sort(compareRank).map((x) => x.id);

describe('the live ranks are what the map helper refuses', () => {
  it('rankAmong cannot place between "de" and "e" (the reason for F15.2)', () => {
    const r = rankAmong(docs(LIVE), { at: 'after', siblingId: 'd5' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('RANK_UNUSABLE');
  });
  it('the live ranks are in code-unit order as listed', () => {
    expect([...LIVE].sort()).toEqual(LIVE);
  });
});

describe('rankBetween', () => {
  const check = (a: string | null, b: string | null) => {
    const k = rankBetween(a, b);
    if (a !== null) expect(a < k, `${a} < ${k}`).toBe(true);
    if (b !== null) expect(k < b, `${k} < ${b}`).toBe(true);
    expect(k.endsWith('0'), `${k} ends in the lowest character`).toBe(false);
    return k;
  };

  it('between "de" and "e" gives a key after "de" and before "e", made of letters', () => {
    const k = check('de', 'e');
    expect(k).toMatch(/^d[0-9A-Za-z]+$/);
  });
  it('two parts in a row after "de" (each after the one before) stay between "de" and "e", in order', () => {
    const first = check('de', 'e');
    const second = check(first, 'e');
    expect(first < second).toBe(true);
    expect(second < 'e').toBe(true);
    const third = check(second, 'e');
    expect(second < third).toBe(true);
  });
  it('after the last key, even one past every letter ("}")', () => {
    const k = check('}', null);
    expect(k.startsWith('}')).toBe(true);
    expect(k.length).toBeGreaterThan(1);
    check('y', null);
    check('P', null);
  });
  it('between adjacent single characters, by extending the key', () => {
    for (const [a, b] of [
      ['d', 'e'],
      ['y', 'z'],
      ['Y', '^'],
      ['z', '|'],
      ['9', 'A'],
      ['0', '1'],
      ['|', '}'],
    ] as const)
      check(a, b);
    expect(rankBetween('d', 'e').length).toBe(2);
  });
  it('between keys of different lengths, and one that is the front of the other', () => {
    check('a', 'ab');
    check('ab', 'ac');
    check('ab', 'b');
    check('abz', 'ac');
    check('d', 'dV');
    check('e', 'e1');
  });
  it('before the first key, and with no neighbours at all', () => {
    check(null, 'P');
    check(null, '1');
    check(null, '0V');
    check(null, null);
  });
  it('never returns a neighbour, and refuses an order that is not one', () => {
    expect(() => rankBetween('e', 'e')).toThrow();
    expect(() => rankBetween('e', 'de')).toThrow();
    expect(() => rankBetween(null, '0')).toThrow(); // nothing can lie below the lowest key
    expect(() => rankBetween(null, '')).toThrow();
  });
  it('can go on for ever: each placement right after the last keeps the order', () => {
    let a = 'de';
    const keys: string[] = [];
    for (let i = 0; i < 40; i++) {
      a = check(a, 'e');
      keys.push(a);
    }
    expect([...keys].sort()).toEqual(keys);
    // and repeatedly in the same gap, before the same key
    let b = 'e';
    const down: string[] = [];
    for (let i = 0; i < 40; i++) {
      b = check('de', b);
      down.push(b);
    }
    expect([...down].sort().reverse()).toEqual(down);
  });
  it('is stable over every pair of the live keys (and each end)', () => {
    for (let i = 0; i <= LIVE.length; i++) check(LIVE[i - 1] ?? null, LIVE[i] ?? null);
    for (let i = 0; i < LIVE.length; i++) for (let j = i + 1; j < LIVE.length; j++) check(LIVE[i]!, LIVE[j]!);
  });
  it('the map helper keeps working for map features (untouched)', () => {
    const k = keyBetween('a0', 'a1');
    expect(k > 'a0' && k < 'a1').toBe(true);
  });
});

describe('documentRankAmong, with the live keys', () => {
  const page = docs(LIVE);
  const idOf = (rank: string) => page.find((d) => d.rank === rank)!.id;

  it('after "de" (the first Fourth Age part): between "de" and "e"', () => {
    const r = documentRankAmong(page, { at: 'after', siblingId: idOf('de') });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rank > 'de' && r.rank < 'e').toBe(true);
    expect([r.after, r.before]).toEqual([idOf('de'), idOf('e')]);
    // the result's place under the bridge's comparison
    const order = sorted([...page, { id: 'new', rank: r.rank }]);
    expect(order.indexOf('new')).toBe(order.indexOf(idOf('de')) + 1);
    expect(order[order.indexOf('new') + 1]).toBe(idOf('e'));
  });
  it('at the end: after "}"', () => {
    const r = documentRankAmong(page, { at: 'end' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rank > '}').toBe(true);
    expect(r.before).toBeNull();
    expect(sorted([...page, { id: 'new', rank: r.rank }]).pop()).toBe('new');
  });
  it('names a sibling that is not there', () => {
    const r = documentRankAmong(page, { at: 'after', siblingId: 'nope' });
    expect(r).toMatchObject({ ok: false, code: 'SIBLING_NOT_FOUND' });
  });
  it('says RANK_UNUSABLE when nothing fits (below the lowest key)', () => {
    const r = documentRankAmong(docs(['0']), { at: 'before', siblingId: 'd0' });
    expect(r).toMatchObject({ ok: false, code: 'RANK_UNUSABLE' });
  });
  it('passes the anchor’s rank-mates', () => {
    const mates = [
      { id: 'a', name: 'a', rank: 'de', type: null },
      { id: 'b', name: 'b', rank: 'de', type: null },
      { id: 'c', name: 'c', rank: 'e', type: null },
    ];
    const r = documentRankAmong(mates, { at: 'after', siblingId: 'a' });
    expect(r).toMatchObject({ ok: true, after: 'b', before: 'c' });
  });
});

describe('placeAfter (the tab fix and the split) with the live keys', () => {
  const page = docs(LIVE);
  const id = (rank: string) => page.find((d) => d.rank === rank)!.id;

  it('puts two parts in a row after "de", before "e": two moves, in order, nothing else moved', () => {
    // Two documents that stand at the end ("|" and "}", where the first F15 split put them), to go after "de".
    const placed = placeAfter(page, id('de'), [id('|'), id('}')]);
    expect(placed.ok, JSON.stringify(placed)).toBe(true);
    if (!placed.ok) return;
    expect(placed.moves.map((m) => m.documentId)).toEqual([id('|'), id('}')]);
    const [m1, m2] = placed.moves;
    expect(m1!.to > 'de' && m1!.to < m2!.to && m2!.to < 'e').toBe(true);
    // The order the helper says, and the order the new ranks give under the bridge's comparison.
    const moved = new Map(placed.moves.map((m) => [m.documentId, m.to]));
    const after = page.map((d) => ({ id: d.id, rank: moved.get(d.id) ?? d.rank }));
    expect(sorted(after)).toEqual(placed.order);
    const order = placed.order;
    expect(order.slice(order.indexOf(id('de')), order.indexOf(id('de')) + 4)).toEqual([
      id('de'),
      id('|'),
      id('}'),
      id('e'),
    ]);
    // no other document is moved
    expect(placed.moves).toHaveLength(2);
  });
  it('a part already in place is left alone', () => {
    const first = placeAfter(page, id('de'), [id('|')]);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const moved = new Map(first.moves.map((m) => [m.documentId, m.to]));
    const after = docs(LIVE).map((d) => ({ ...d, rank: moved.get(d.id) ?? d.rank }));
    const again = placeAfter(after, id('de'), [id('|')]);
    expect(again).toMatchObject({ ok: true, moves: [] });
  });
  it('after the last key, and after a document whose next neighbour is a single adjacent character', () => {
    const last = placeAfter(page, id('}'), [id('P')]);
    expect(last.ok).toBe(true);
    if (last.ok) expect(last.moves[0]!.to > '}').toBe(true);
    const adj = placeAfter(page, id('y'), [id('P')]); // between "y" and "|"
    expect(adj.ok).toBe(true);
    if (adj.ok) expect(adj.moves[0]!.to > 'y' && adj.moves[0]!.to < '|').toBe(true);
  });
});
