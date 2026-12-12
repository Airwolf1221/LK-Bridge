/**
 * Three-way merge of token lists (W1, ADR 0104 decision 9; design topic 3D): the merge a revert runs on a prose block,
 * with `base` the block as the reverted revision left it, `ours` the block as it was before that revision (what the
 * revert wants), and `theirs` the block as it is now. Where only one side changed a stretch of words, that side's words
 * are taken; where both changed the same stretch differently, the merge stops and the caller asks the owner. Nothing is
 * ever overwritten.
 *
 * The method is the classic diff3: a longest common subsequence aligns base with each side, the positions of base kept
 * by both sides are the stable points, and each stretch between stable points is decided on its own.
 */

/** For each item of `a`, its index in `b` along one longest common subsequence, or -1. */
export function lcsMap(a: readonly string[], b: readonly string[]): Int32Array {
  // Trim the common ends first: blocks usually differ in a small middle.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const map = new Int32Array(a.length).fill(-1);
  for (let i = 0; i < start; i++) map[i] = i;
  for (let i = endA; i < a.length; i++) map[i] = i - endA + endB;
  const n = endA - start;
  const m = endB - start;
  // Past this size (a very long table) the middle is left unaligned: one stretch, decided whole. Safe, only coarser.
  if (n > 0 && m > 0 && n * m <= 4_000_000) {
    // Dynamic programming over the middle (blocks are paragraphs: a few hundred tokens at most).
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i * w + j] =
          a[start + i] === b[start + j]
            ? dp[(i + 1) * w + j + 1]! + 1
            : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        map[start + i] = start + j;
        i++;
        j++;
      } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) i++;
      else j++;
    }
  }
  return map;
}

export type MergeResult<T> =
  | { readonly ok: true; readonly merged: T[] }
  | {
      readonly ok: false;
      /** The first overlapping stretch: what the base, ours and theirs hold there. */
      readonly conflict: { readonly base: T[]; readonly ours: T[]; readonly theirs: T[] };
    };

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Merges `ours` and `theirs`, both derived from `base`; items compared by `key`. */
export function merge3<T>(
  base: readonly T[],
  ours: readonly T[],
  theirs: readonly T[],
  key: (t: T) => string,
): MergeResult<T> {
  const kb = base.map(key);
  const ko = ours.map(key);
  const kt = theirs.map(key);
  const mo = lcsMap(kb, ko);
  const mt = lcsMap(kb, kt);
  const merged: T[] = [];
  let pb = -1;
  let po = -1;
  let pt = -1;
  const settle = (ib: number, io: number, it: number): MergeResult<T> | null => {
    const b = kb.slice(pb + 1, ib);
    const o = ko.slice(po + 1, io);
    const t = kt.slice(pt + 1, it);
    if (same(o, b)) merged.push(...theirs.slice(pt + 1, it));
    else if (same(t, b) || same(o, t)) merged.push(...ours.slice(po + 1, io));
    else
      return {
        ok: false,
        conflict: {
          base: base.slice(pb + 1, ib),
          ours: ours.slice(po + 1, io),
          theirs: theirs.slice(pt + 1, it),
        },
      };
    return null;
  };
  for (let i = 0; i < kb.length; i++) {
    const io = mo[i]!;
    const it = mt[i]!;
    if (io < 0 || it < 0) continue;
    const stop = settle(i, io, it);
    if (stop) return stop;
    merged.push(theirs[it]!);
    pb = i;
    po = io;
    pt = it;
  }
  const stop = settle(kb.length, ko.length, kt.length);
  return stop ?? { ok: true, merged };
}
