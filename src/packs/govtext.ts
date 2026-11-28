/**
 * R4 B10: governance text as the governance checks compare it, and the near misses they name.
 *
 * The checks read the governance pages' words exactly (the automation's managed paragraphs, the index tag rule, the
 * Approved Supplementary Tags sentence, the Reference Type Vocabulary, the pinned sections' digests). An editor or a
 * paste changes some characters without changing the words, and each such change was reported as drift: a Markdown
 * escape (`\[NAV\]` for `[NAV]`), curly for straight quotes (or the reverse), a trailing space, a non-breaking space.
 * `govText` folds exactly those, and nothing else (case, wording and punctuation still count).
 *
 * A heading or line that is one character or one word away from the one expected is a near miss: the check names it
 * ("did you mean …") with the expected text, rather than saying only that it is gone.
 */

/** No-break, narrow no-break and figure spaces. */
const SPACES = /[\u00A0\u202F\u2007]/g;
/** A word joiner, a zero-width space, a byte order mark. */
const INVISIBLE = /[\u200B\u2060\uFEFF]/g;
/** Curly single quotes, a reversed one, a prime. */
const SINGLE = /[\u2018\u2019\u201B\u2032]/g;
/** Curly double quotes, a reversed one, a double prime. */
const DOUBLE = /[\u201C\u201D\u201F\u2033]/g;
/** A Markdown escape before punctuation it would otherwise read: `\[`, `\]`, `\*`, `\_`… */
const ESCAPE = /\\([[\]()*_`#>+\-.!{}|~])/g;

/**
 * One run's text with the changes that are not changes of the words folded, nothing trimmed (a run is part of a line):
 * Unicode composition, no-break and invisible spaces, Markdown escapes; and the quotes unless `quotes` is false.
 */
export function govRun(s: string, o: { readonly quotes?: boolean } = {}): string {
  let t = s.normalize('NFC').replace(SPACES, ' ').replace(INVISIBLE, '');
  if (o.quotes !== false) t = t.replace(SINGLE, "'").replace(DOUBLE, '"');
  return t.replace(ESCAPE, '$1');
}

/**
 * The text with the changes that are not changes of the words folded: escapes, quotes, spaces (see the module).
 * `quotes: false` keeps the quotes as written: for a parser that takes values from the text (a tag, a type's name), so
 * a value keeps its own apostrophe; the comparison of two values folds them (`quotes` true, the default).
 */
export function govText(s: string, o: { readonly quotes?: boolean } = {}): string {
  return govRun(s, o)
    .replace(/[ \t]+$/gm, '')
    .trimEnd();
}

/** The Levenshtein distance of two strings, or `max + 1` once it is known to exceed `max`. */
export function editDistance(a: string, b: string, max = 1): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** Whether two word lists are one word apart (one word changed, added or dropped). */
export function oneWordApart(a: readonly string[], b: readonly string[]): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let ja = a.length - 1;
  let jb = b.length - 1;
  while (ja >= i && jb >= i && a[ja] === b[jb]) {
    ja--;
    jb--;
  }
  return ja - i <= 0 && jb - i <= 0;
}

/** The key two headings or lines are compared by for a near miss: folded, lower case, single spaces. */
const nearKey = (s: string): string => govText(s).toLocaleLowerCase('en-GB').replace(/\s+/g, ' ').trim();

/**
 * The one candidate that is a near miss of `want`, compared by `key`, or null. One character away is nearer than one
 * word away: the one candidate a character away, else the one a word away. Null for none, an exact match (not a miss),
 * or several equally near (never a guess between them).
 */
export function nearMiss(
  want: string,
  candidates: readonly string[],
  key: (s: string) => string = nearKey,
): string | null {
  const w = key(want);
  if (w === '') return null;
  const words = w.split(' ');
  const byChar = new Set<string>();
  const byWord = new Set<string>();
  for (const c of candidates) {
    const k = key(c);
    if (k === w) return null;
    if (k === '') continue;
    if (editDistance(k, w, 1) <= 1) byChar.add(c);
    else if (oneWordApart(k.split(' '), words)) byWord.add(c);
  }
  const one = (s: ReadonlySet<string>) => (s.size === 1 ? [...s][0]! : null);
  return byChar.size > 0 ? one(byChar) : one(byWord);
}

/** Whether two texts are one word or one character apart (folded), and not the same. */
export function oneApart(a: string, b: string): boolean {
  const x = govText(a);
  const y = govText(b);
  if (x === y) return false;
  return editDistance(x, y, 1) <= 1 || oneWordApart(x.split(/\s+/), y.split(/\s+/));
}

/**
 * Where two long texts differ, as the message quotes it: the words around the difference (`context` either side), in
 * the expected text and in the one found, with an ellipsis where a text goes on.
 */
export function nearExcerpt(
  found: string,
  expected: string,
  context = 5,
): { readonly expected: string; readonly found: string } {
  const f = govText(found).split(/\s+/);
  const e = govText(expected).split(/\s+/);
  let i = 0;
  while (i < f.length && i < e.length && f[i] === e[i]) i++;
  let jf = f.length - 1;
  let je = e.length - 1;
  while (jf >= i && je >= i && f[jf] === e[je]) {
    jf--;
    je--;
  }
  const cut = (w: readonly string[], end: number) => {
    const from = Math.max(0, i - context);
    const to = Math.min(w.length, Math.max(end, i - 1) + 1 + context);
    return `${from > 0 ? '…' : ''}${w.slice(from, to).join(' ')}${to < w.length ? '…' : ''}`;
  };
  return { expected: cut(e, je), found: cut(f, jf) };
}
