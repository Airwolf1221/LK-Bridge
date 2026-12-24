/**
 * DASH-10: the one fold for comparing names and the words of names, so the reader and the agents' tools agree. Case,
 * accents and typographic variants don't matter: “élan”, “ELAN” and “Élan” are one word; so are “Ōkami” and “okami”,
 * “Şahin” and “sahin”, “İstanbul” and “istanbul”, “Işık” and “isik”. Punctuation and every other script are kept as
 * written, so a name in Arabic or Chinese is found as it is written.
 */

/** W4h (ADR 0147, FB-058): typographic variants of the same character (“Ak’thar”, “Akʼthar” and “Ak'thar”). */
export function foldTypography(s: string): string {
  return s.replace(APOSTROPHES, "'").replace(DASHES, '-').replace(SPACES, ' ');
}
const APOSTROPHES = /[’‘ʼ′‛]/gu;
const DASHES = /[–—‐‑‒―]/gu;
const SPACES = /[\u00A0\u2007\u202F\u2000-\u200A\u205F\u3000]/gu;

/**
 * Latin letters that carry their mark in the letter itself, so decomposing leaves them as they are. The dotless i above
 * all: Turkish writes ı and İ, and a reader types i.
 */
const LETTERS: Readonly<Record<string, string>> = {
  ı: 'i',
  ł: 'l',
  Ł: 'l',
  ø: 'o',
  Ø: 'o',
  đ: 'd',
  Đ: 'd',
  ħ: 'h',
  Ħ: 'h',
};
const LETTER = /[ıłŁøØđĐħĦ]/gu;

/**
 * A name (or any words of one) as names are compared: typographic variants folded, Latin accents and the letters above
 * folded to their plain letter, lower case, spaces collapsed. Decomposed first, so İ is I and a dot, never “i̇”.
 */
export function foldName(s: string): string {
  return foldTypography(s)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(LETTER, (c) => LETTERS[c] ?? c)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const memo = new Map<string, string>();
/** `foldName`, remembered (a Browse filter folds every name in the wiki, the same ones each time). */
export function foldNameMemo(s: string): string {
  let v = memo.get(s);
  if (v === undefined) {
    if (memo.size >= 200_000) memo.clear();
    v = foldName(s);
    memo.set(s, v);
  }
  return v;
}

const withFold = new WeakSet<object>();
/** SQL's `fold_name(x)` on this connection: `foldName`, null kept null (SQLite's own case rule covers only A to Z). */
export function registerFold(db: {
  function(name: string, o: { deterministic: boolean }, f: (x: unknown) => unknown): unknown;
}): void {
  if (withFold.has(db)) return;
  db.function('fold_name', { deterministic: true }, (x: unknown) =>
    typeof x === 'string' ? foldNameMemo(x) : x,
  );
  withFold.add(db);
}

/**
 * The FTS5 index (unicode61, diacritics removed) folds case and accents but not the dotless ı, so “Işık” is indexed as
 * “isık”: one word's spellings to ask it for, each i either way (none past five i's, nor past `cap` spellings).
 */
export function ftsSpellings(word: string, cap = 32): string[] {
  const plain = word.replace(/ı/g, 'i');
  const at = [...plain].flatMap((c, i) => (c === 'i' || c === 'I' ? [i] : []));
  if (at.length === 0 || at.length > 5 || 2 ** at.length > cap) return [plain];
  const chars = [...plain];
  const out: string[] = [];
  for (let m = 0; m < 2 ** at.length; m++) {
    const c = [...chars];
    at.forEach((p, b) => {
      if (m & (1 << b)) c[p] = 'ı';
    });
    out.push(c.join(''));
  }
  return out;
}
