/**
 * I1.2 (ADR 0097): the defaults of the "current canon" settings, and the parsers that check them. Kept apart from
 * `./tools.ts` so the inconsistency and clean-up modules read the same defaults without importing the config loader.
 *
 * - `LEGACY_ERA_MAP`: the archive's era notation mapped to the calendar's ages. `1E=<3A` means 1E counts BACKWARDS from
 *   the start of 3A (1E N is the year N years before 3A 1, rendered in the age that holds it); `2E=3A` means 2E N is
 *   3A N. Entries are separated by `;` or `,`.
 * - `CLEANUP_HEADING_PATTERNS`, `CLEANUP_PHRASE_PATTERNS`: JSON arrays of regular expressions (matched without case).
 *   Phrases, never lone words: "the former Caliph" is in-world, "the former 3E 588 date" is design history.
 * - `RETIRED_TERM_STOPLIST`: terms too generic to retire (a sentence using them proves nothing).
 */

/** The archive's eras, as the owner gave them (6 December 2026): 1E = the ages before 3A, counted backwards. */
export const DEFAULT_LEGACY_ERA_MAP = '1E=<3A; 2E=3A; 3E=4A; 4E=5A';

export const DEFAULT_RETIRED_TERM_STOPLIST: readonly string[] = [
  'the',
  'and',
  'his',
  'her',
  'their',
  'tall',
  'short',
  'young',
  'old',
  'good',
  'bad',
  'great',
  'large',
  'small',
  'man',
  'woman',
  'person',
  'king',
  'queen',
  'ruler',
  'leader',
  'warrior',
  'hair',
  'eyes',
  'skin',
  'face',
  'body',
  'name',
  'title',
  'born',
  'died',
  'dead',
  'alive',
  'human',
  'married',
];

/**
 * Headings of provenance and former-history sections (design history, not the setting as it stands). Matched against
 * the heading's own text.
 */
export const DEFAULT_CLEANUP_HEADING_PATTERNS: readonly string[] = [
  String.raw`\bprovenance\b`,
  String.raw`\bformer (?:national |state |regional |dynastic )?history\b`,
  String.raw`\barchive appraisal\b`,
  String.raw`\bhistorical national archive\b`,
  String.raw`\bdistinct former detail\b`,
  String.raw`\bnon-current\b`,
  String.raw`\bretained (?:source|account|history|material|version)s?\b`,
  String.raw`\bdesign history\b`,
  String.raw`\bpre-rewrite\b`,
  String.raw`\blegacy (?:account|version|history|material|canon)\b`,
  String.raw`\bsuperseded (?:account|version|history|material)\b`,
];

/** Design-history phrases inside a sentence (each a phrase, never a lone word). */
export const DEFAULT_CLEANUP_PHRASE_PATTERNS: readonly string[] = [
  String.raw`\bthe former\s+(?:[1-5][AE]\s+[\d,]+|date|dating|name|naming|version|account|design|draft|spelling|reading)\b`,
  String.raw`\bnot (?:been )?adopted\b`,
  String.raw`\bsuperseded (?:account|version|date|dating|draft|design|material|canon|text|detail)s?\b`,
  String.raw`\b(?:is|was|are|were|been) superseded by (?:the )?(?:current|new|later|revised|present|rewritten) (?:canon|account|version|design|chronology|dating|material)\b`,
  String.raw`\bobsolete (?:account|version|date|dating|draft|design|material|canon|text|detail)s?\b`,
  String.raw`\bpre-rewrite\b`,
  String.raw`\bthe archive['’]s\b`,
  String.raw`\bearlier (?:designs?|drafts?|versions? of (?:the )?(?:canon|setting|page))\b`,
  String.raw`\boriginal designs?\b`,
  String.raw`\bretained\b[^.;]{0,60}\bfor (?:appraisal|reference|comparison)\b`,
  String.raw`\bnot mechanically converted\b`,
  String.raw`\bnot relabell?ed\b`,
  String.raw`\blegacy (?:canon|archive|account|version|material|dating|dates?)\b`,
  String.raw`\bno longer canon(?:ical)?\b`,
  String.raw`\bnon-current (?:canon|account|version|material|detail)s?\b`,
  String.raw`\b(?:archived|obsolete) (?:canon|account|version)\b`,
];

/** One entry of the era map: an archive era and the age it maps to (backward: counted back from that age's start). */
export interface EraMapEntry {
  readonly era: string;
  readonly age: string;
  readonly backward: boolean;
}

/** Parses an era map; throws with the reason. */
export function parseEraMap(raw: string): EraMapEntry[] {
  const out: EraMapEntry[] = [];
  for (const part of raw.split(/[;,]/u)) {
    const t = part.trim();
    if (t === '') continue;
    const m = /^([0-9]+E)\s*=\s*(<)?\s*([0-9A-Za-z]+)$/u.exec(t);
    if (!m) throw new Error(`“${t}” is not <era>=<age> or <era>=<<age>`);
    const era = m[1]!.toUpperCase();
    if (out.some((e) => e.era === era)) throw new Error(`${era} is mapped twice`);
    out.push({ era, age: m[3]!, backward: m[2] === '<' });
  }
  if (out.length === 0) throw new Error('no era is mapped');
  return out;
}

export function parseEraMapSafe(raw: string): EraMapEntry[] | null {
  try {
    return parseEraMap(raw);
  } catch {
    return null;
  }
}

/** Parses a JSON array of regular expressions (compiled without case); throws with the reason. */
export function parsePatternList(raw: string): RegExp[] {
  const v = JSON.parse(raw) as unknown;
  if (!Array.isArray(v)) throw new Error('not a JSON array');
  if (v.length > 200) throw new Error('more than 200 patterns');
  return v.map((x, i) => {
    if (typeof x !== 'string' || x.trim() === '' || x.length > 500)
      throw new Error(`entry ${i + 1} is not a pattern`);
    return new RegExp(x, 'iu');
  });
}

export function patternListSafe(raw: string): RegExp[] | null {
  try {
    return parsePatternList(raw);
  } catch {
    return null;
  }
}

/** A comma-separated list, trimmed, without empties, lower-cased. */
export const listOf = (raw: string): string[] =>
  raw
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter((x) => x !== '');
