/**
 * v3 F15.2: a rank between two neighbours for ANY string ranks, compared by code unit.
 *
 * LegendKeeper's document ranks are not base-62 fractional-indexing keys. The Universal Chronology page's documents carry
 * `P T Y ^ a de e i n r t v y | }`: plain strings, punctuation included, ordered by code unit (src/tree/rank.ts). The map
 * features' helper (src/maps/rank.ts) refuses such keys, so a document is placed with this one: any string strictly
 * between its neighbours, or after the last, found by code-unit comparison alone.
 *
 * How: walk the neighbours' characters from the front. Where a character of the alphabet (digits, then upper case, then
 * lower case: the order of their code units) fits strictly between the two, take the middle one and stop. Where none does
 * (the neighbours' characters are adjacent, or the lower one is the last of the alphabet, as `}` is), copy the lower
 * neighbour's character (it keeps the key below the upper one) and go on to the next position, where only the lower key's
 * rest limits the new character. So `de` and `e` give `dp`: after `de`, before `e`. The key lengthens only when it must.
 *
 * A new key is never equal to a neighbour, and its last character is never the alphabet's lowest (`0`): a key ending in
 * it leaves no key below it that is not shorter (the usual trailing-zero rule of fractional indexing), so the next
 * placement before it could never be made. A character the key copies from a neighbour may be anything (`|`, `^`).
 */
import { neighboursOf, type Placement, type RankResult, type Sibling } from '../maps/rank.js';
import { compareCodeUnits } from './rank.js';

/** The characters a new key is made of, in code-unit order: digits, upper case, lower case. */
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const LOWEST = ALPHABET[0]!;
/** Characters a key may END in. */
const FINAL = ALPHABET.slice(1);

/**
 * A key strictly between `a` and `b` in code-unit order (`null`: no neighbour on that side, before the first or after
 * the last). Throws when `a >= b`, or nothing can lie below `b` (it is the lowest key there is).
 */
export function rankBetween(a: string | null, b: string | null): string {
  const lo = a ?? '';
  if (b !== null && compareCodeUnits(lo, b) >= 0) throw new Error(`${a ?? ''} >= ${b}`);
  let out = '';
  let tightA = lo.length > 0; // the key so far is the front of `a`
  let tightB = b !== null; // the key so far is the front of `b`
  for (let i = 0; i < lo.length + (b?.length ?? 0) + 4; i++) {
    if (tightA && i >= lo.length) tightA = false; // `a` is used up: the key is above it as soon as it goes on
    if (tightB && i >= b!.length) throw new Error(`nothing lies below ${b}`);
    const low = tightA ? lo[i] : undefined;
    const high = tightB ? b![i] : undefined;
    const fits = [...FINAL].filter((c) => (low === undefined || c > low) && (high === undefined || c < high));
    if (fits.length > 0) {
      out += fits[Math.floor(fits.length / 2)]!;
      break;
    }
    if (low !== undefined) {
      // No character between: keep the lower key's. Once it is below the upper one's, only the lower key limits the rest.
      out += low;
      if (high === undefined || low < high) tightB = false;
    } else {
      // Nothing above the lower key's front to hold on to, and no final character below `high`: a character below it
      // that is not final (`0`) will do, as the key can go on; else keep `high`'s own.
      const below = [...ALPHABET].filter((c) => c < high!);
      if (below.length > 0) {
        out += below[below.length - 1]!;
        tightB = false;
      } else out += high;
    }
  }
  if (
    out === '' ||
    out.endsWith(LOWEST) ||
    compareCodeUnits(out, lo) <= 0 ||
    (b !== null && compareCodeUnits(out, b) >= 0)
  )
    throw new Error(`no key fits between ${a ?? ''} and ${b ?? ''}`);
  return out;
}

/**
 * The rank for a document placed among `siblings` (the page's other documents, as `rankAmong` takes them): the same real
 * neighbours (rank-mates of the anchor passed), the key between them by `rankBetween`. A neighbour with no rank is no
 * bound on that side.
 */
export function documentRankAmong(siblings: readonly Sibling[], placement: Placement): RankResult {
  const found = neighboursOf(siblings, placement);
  if (!found.ok) return found;
  const { prev, next } = found;
  const a = prev && prev.rank ? prev.rank : null;
  const b = next && next.rank ? next.rank : null;
  try {
    return { ok: true, rank: rankBetween(a, b), after: prev?.id ?? null, before: next?.id ?? null };
  } catch (e) {
    return {
      ok: false,
      code: 'RANK_UNUSABLE',
      message: `No rank fits between the neighbouring documents (${e instanceof Error ? e.message : String(e)}).`,
    };
  }
}
