/**
 * Permanent identities and readable addresses (W1, ADR 0104 decision 3; design topics 1C and 4E).
 *
 * Every record the wiki shows outside itself has a uid: a short prefix naming its kind and 16 random characters
 * (`e_…` an entity, `f_…` a fact, `b_…` a block, `d_…` a document, `r_…` a revision, `q_…` an open question, `ru_…` a
 * ruling, `c_…` a contest, `w_…` a workstream, `k_…` a knowledge fact, `fi_…` a live check's finding, W3b). A uid never changes and is never reused. Rows
 * also have an integer key, used only inside the database for joins and indexes.
 */
import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'; // Crockford's base 32, lower case

/**
 * W4b.2 (ADR 0121): `sw`, a sweep run. W4c.3 (ADR 0124): `co`, a collection. W4c.6 (ADR 0127): `u`, an unresolved point.
 * W5a (ADR 0133): `in`, a note pinned to an image; `ib`, an image batch. W5b.1 (ADR 0140): `tl`, a saved timeline.
 * W5c (ADR 0142): `mf`, a map feature.
 */
export type UidKind =
  | 'e'
  | 'f'
  | 'b'
  | 'd'
  | 'r'
  | 'q'
  | 'ru'
  | 'c'
  | 'w'
  | 'k'
  | 'fi'
  | 'sw'
  | 'co'
  | 'u'
  | 'in'
  | 'ib'
  | 'tl'
  | 'mf';

export function newUid(kind: UidKind, random: () => Buffer = () => randomBytes(10)): string {
  const bytes = random();
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return `${kind}_${out.slice(0, 16)}`;
}

/** A deterministic uid source for the fixture generator and tests (a seeded generator's bytes). */
export function seededRandom(seed: number): () => Buffer {
  let s = seed >>> 0 || 1;
  return () => {
    const b = Buffer.alloc(10);
    for (let i = 0; i < 10; i++) {
      // xorshift32
      s ^= s << 13;
      s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;
      s >>>= 0;
      b[i] = s & 255;
    }
    return b;
  };
}

/** The readable address of a name: lower case, accents dropped, words joined by hyphens (`purandukht-ii`). */
export function slugify(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return s === '' ? 'entity' : s.slice(0, 80);
}
