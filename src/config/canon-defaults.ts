/**
 * I1.2 (ADR 0097): the defaults of the "current canon" settings, and the parsers that check them. Kept apart from
 * `./tools.ts` so the checks read the same defaults without importing the config loader.
 *
 * - `LEGACY_ERA_MAP`: the archive's era notation mapped to the calendar's ages. `1E=<3A` means 1E counts BACKWARDS from
 *   the start of 3A (1E N is the year N years before 3A 1, rendered in the age that holds it); `2E=3A` means 2E N is
 *   3A N. Entries are separated by `;` or `,`.
 * - `CLEANUP_HEADING_PATTERNS`, `CLEANUP_PHRASE_PATTERNS`: JSON arrays of regular expressions (matched without case).
 *   Phrases, never lone words: "the former Caliph" is in-world, "the former date in the archive" is design history.
 *
 * W7a.4 (ADR 0145): the inconsistency and clean-up engines have gone; the wiki's canon check (`src/wiki/checks/canon.ts`)
 * reads these now. `RETIRED_TERM_STOPLIST` was retired with them.
 */

/** The archive's eras, as the owner gave them (6 December 2026): 1E = the ages before 3A, counted backwards. */
export const DEFAULT_LEGACY_ERA_MAP = '1E=<3A; 2E=3A; 3E=4A; 4E=5A';

/**
 * Headings of provenance and former-history sections (design history, not the setting as it stands). Matched against
 * the heading's own text.
 */
export const DEFAULT_CLEANUP_HEADING_PATTERNS: readonly string[] = [
  // C1.1 (ADR 0099): never a bare "Provenance" (Provenance Magic, a race's provenance, "Visual Provenance" are in-world):
  // only the provenance of the text itself.
  String.raw`\b(?:design|source|canon|editorial|page|text|archive|archival|document) provenance\b`,
  String.raw`\bprovenance (?:notes?|records?|of (?:the |this )?(?:page|text|account|entry|design|canon|dating|dates?))\b`,
  String.raw`\bformer (?:national |state |regional |dynastic )?history\b`,
  String.raw`\barchive appraisal\b`,
  String.raw`\bhistorical national archive\b`,
  String.raw`\bdistinct former detail\b`,
  String.raw`\bnon-current\b`,
  String.raw`\bretained (?:source|account|history|material|version)s?\b`,
  String.raw`\bdesign history\b`,
  String.raw`\blegacy (?:account|version|history|material|canon)\b`,
  String.raw`\bsuperseded (?:account|version|history|material)\b`,
  // C1.1 (ADR 0099): "Archived National Detail - …", "Original National Archive - …", "Retired …", author-facing notes.
  String.raw`\barchived (?:national |state |regional |dynastic )?details?\b`,
  String.raw`\boriginal (?:national |state |regional )?archives?\b`,
  String.raw`^\s*retired\b`,
  String.raw`\bauthor-facing\b`,
];

/** Design-history phrases inside a sentence (each a phrase, never a lone word). */
export const DEFAULT_CLEANUP_PHRASE_PATTERNS: readonly string[] = [
  String.raw`\bthe former\s+(?:[1-5][AE]\s+[\d,]+|date|dating|naming|version|account|design|draft|spelling|reading)\b`,
  String.raw`\bnot (?:been )?adopted\b`,
  String.raw`\bsuperseded (?:account|version|date|dating|draft|design|material|canon|text|detail)s?\b`,
  String.raw`\b(?:is|was|are|were|been) superseded by (?:the )?(?:current|new|later|revised|present|rewritten) (?:canon|account|version|design|chronology|dating|material)\b`,
  String.raw`\bobsolete (?:account|version|date|dating|draft|design|material|canon|text|detail)s?\b`,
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
  // C1.1 (ADR 0099): the owner's additions (10 December 2026).
  String.raw`\bsupersedes the (?:old|older|earlier|former|previous)\b`,
  String.raw`\bthe discarded\b`,
  String.raw`\b(?:accounts?|versions?|designs?|drafts?|wording|material|canon|texts?|descriptions?|spellings?) (?:is|was|are|were|has been|have been) retired\b`,
  String.raw`\bthe removed\b`,
  String.raw`\bauthor-facing\b`,
];

/**
 * C1.2 (ADR 0100): one generation of a list setting's built-in defaults. The settings are layered over their
 * defaults (`./layered-lists.ts`); a plain list saved before is converted against the generation it was saved with,
 * so a default added in code since is not taken as refused, and one retired since is not taken as the owner's.
 *
 * When a default list changes, add the list as it was before the change here (keep the old generation's values
 * exactly as they were), then change the list above. `layered-lists.ts` says which new default replaces an old one.
 */
export interface DefaultsGeneration {
  readonly id: string;
  readonly label: string;
  readonly values: readonly string[];
}

/** The I1.2 defaults (ADR 0097, 8 December 2026), as they were before C1.1 changed them. */
const I12_HEADING_PATTERNS: readonly string[] = [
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
const I12_PHRASE_PATTERNS: readonly string[] = [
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

const C11_CLEANUP_PHRASE_PATTERNS: readonly string[] = [
  String.raw`\bthe former\s+(?:[1-5][AE]\s+[\d,]+|date|dating|name|naming|version|account|design|draft|spelling|reading)\b`,
  String.raw`\bnot (?:been )?adopted\b`,
  String.raw`\bsuperseded (?:account|version|date|dating|draft|design|material|canon|text|detail)s?\b`,
  String.raw`\b(?:is|was|are|were|been) superseded by (?:the )?(?:current|new|later|revised|present|rewritten) (?:canon|account|version|design|chronology|dating|material)\b`,
  String.raw`\bobsolete (?:account|version|date|dating|draft|design|material|canon|text|detail)s?\b`,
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
  // C1.1 (ADR 0099): the owner's additions (10 December 2026).
  String.raw`\bsupersedes the (?:old|older|earlier|former|previous)\b`,
  String.raw`\bthe discarded\b`,
  String.raw`\b(?:is|was|are|were|has been|have been) retired\b`,
  String.raw`\bthe removed\b`,
  String.raw`\bauthor-facing\b`,
];

/** Every generation of the clean-up's pattern defaults, oldest first; the last is this version's. */
export const CLEANUP_DEFAULTS_GENERATIONS: Readonly<
  Record<'heading' | 'phrase', readonly DefaultsGeneration[]>
> = {
  heading: [
    { id: 'i1.2', label: 'I1.2 (8 December 2026)', values: I12_HEADING_PATTERNS },
    { id: 'c1.1', label: 'C1.1 (10 December 2026)', values: DEFAULT_CLEANUP_HEADING_PATTERNS },
  ],
  phrase: [
    { id: 'i1.2', label: 'I1.2 (8 December 2026)', values: I12_PHRASE_PATTERNS },
    { id: 'c1.1', label: 'C1.1 (10 December 2026)', values: C11_CLEANUP_PHRASE_PATTERNS },
    { id: 'r3.1', label: 'R3.1 (20 December 2026)', values: DEFAULT_CLEANUP_PHRASE_PATTERNS },
  ],
};

/**
 * C1.1 (ADR 0099): words that are design history only outside an in-world context: "rewrite" and "pre-rewrite" (the
 * Spark's rewriting of history is in-world). Matched in headings and sentences, after the patterns above; a match is
 * never flagged where the passage or its section names `CLEANUP_IN_WORLD_CONTEXT`, and elsewhere is **ambiguous**
 * (a proposal for the owner, never a small edit).
 */
export const CLEANUP_AMBIGUOUS_PATTERNS: readonly string[] = [
  String.raw`\bpre-rewrite\b`,
  String.raw`\brewrit(?:e|es|ten|ing)\b`,
];

/** C1.1: the names that make "rewrite" in-world (the Spark's rewriting of history). */
/**
 * I1.4 (ADR 0103, part 10): "Bailu" alone counts as well as "Yue Bailu"; and the rule counts the page as well as the
 * passage: every page of her set (`pageInWorldContext`) is in-world throughout.
 */
export const CLEANUP_IN_WORLD_CONTEXT: readonly string[] = [String.raw`\b(?:Yue\s+)?Bailu\b`];

/** C1.1: a heading that opens a retained account (the sections after it follow it), and one where current canon resumes. */
export const CLEANUP_RETAINED_HEADING = String.raw`\bretained (?:source|account|history|material|version)s?\b|\bnon-current\b|\b(?:legacy|superseded|archived|former) (?:account|version)s?\b`;
/**
 * I1.4 (ADR 0103, part 7): a same-level section after a retained account runs on with it only while its heading is
 * another retained heading or of the "Late … State" form ("Late Second-Age State"); the first other heading ends it.
 */
export const CLEANUP_RETAINED_RUN_ON = String.raw`^\s*late\b[\p{L}\p{N}\s'’-]*\bstate\b`;
export const CLEANUP_RESUMES_HEADING = String.raw`\b(?:current|present(?:-day)?|today|as it stands|now)\b`;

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

/**
 * C1.1 (ADR 0099, addendum 9): offices and titles several people hold at once or in turn. Such a name never resolves to
 * one person (even when only one sidebar lists it as an alias, as Leyla al-Azraq's lists "Hanimsultan"): it is always
 * shared, never identity evidence, never a ground for SAME_PERSON, and a titled alias ("Valide Sultan Nurbanu") still
 * names the person inside it.
 */
export const SHARED_OFFICES: readonly string[] = [
  'Hanimsultan',
  'Sultan',
  'Sultana',
  'Valide Sultan',
  'Haseki Sultan',
  'Caliph',
  'Shah',
  'Shahbanu',
  'Shahanshah',
  'Kaiser',
  'Kaiserin',
  'Emperor',
  'Empress',
  'King',
  'Queen',
  'Queen Mother',
  'Khan',
  'Khatun',
  'Emir',
  'Vizier',
  'Grand Vizier',
];

const OFFICE_KEYS = new Set(SHARED_OFFICES.map((o) => o.toLowerCase()));
/** Whether a name (any case, "the" before it or not) is one of the shared offices. */
export function isSharedOffice(name: string): boolean {
  const k = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'’-]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^(?:the|a|an)\s+/u, '');
  return OFFICE_KEYS.has(k);
}
