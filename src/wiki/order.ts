/**
 * Block order (W1, ADR 0104 decision 6): fractional keys. A block's position is a string over 62 digits in ASCII order
 * (`0-9A-Za-z`), compared as plain strings (SQLite's BINARY collation agrees). A key never ends in `0`, so there is
 * always room before it, and `between(a, b)` makes a key strictly between any two without touching either: inserting a
 * block never renumbers the others.
 *
 * Repeated insertion at one spot grows a key by about one character per six insertions; `spread` gives a run of keys
 * for many blocks at once (an import, a pasted section) by bisection, so their length grows with log₆₂ of the count.
 */

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;

export class OrderKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrderKeyError';
  }
}

const digit = (c: string | undefined): number => {
  if (c === undefined) return 0;
  const d = DIGITS.indexOf(c);
  if (d < 0) throw new OrderKeyError(`“${c}” is not an order-key digit.`);
  return d;
};

/** Whether a string is a valid key (non-empty, our digits only, no trailing `0`). */
export function isOrderKey(k: string): boolean {
  return k.length > 0 && /^[0-9A-Za-z]+$/.test(k) && !k.endsWith('0');
}

/** A key strictly between `a` and `b` (`a` empty: the start; `b` null: the end). */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = digit(a[0]);
  const db = b !== null ? digit(b[0]) : BASE;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)]!;
  // Consecutive first digits.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da]! + midpoint(a.slice(1), null);
}

/** A key after `a` and before `b`; null for "no neighbour" on that side. */
export function between(a: string | null, b: string | null): string {
  if (a !== null && !isOrderKey(a)) throw new OrderKeyError(`“${a}” is not an order key.`);
  if (b !== null && !isOrderKey(b)) throw new OrderKeyError(`“${b}” is not an order key.`);
  if (a !== null && b !== null && a >= b)
    throw new OrderKeyError(`Order keys out of order: “${a}” is not before “${b}”.`);
  return midpoint(a ?? '', b);
}

/** `n` keys in order, all strictly between `a` and `b`, by bisection (short keys for long runs). */
export function spread(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  const mid = between(a, b);
  const left = Math.floor((n - 1) / 2);
  return [...spread(a, mid, left), mid, ...spread(mid, b, n - 1 - left)];
}
