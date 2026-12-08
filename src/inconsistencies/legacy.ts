/**
 * I1.2 (ADR 0096, part 6): legacy era dates. The Legacy Canon Archive dated by eras (`1E`–`4E`) that the current
 * calendar does not have; current pages that still carry such a date are found, converted through the calendar engine
 * (never by arithmetic of their own: the engine knows where each age starts and how long it runs) and classified:
 *
 * - **provenance**: the date says where a text came from ("formerly dated 3E 588", "4A 424 (3E 588)"). Design history
 *   in current canon: the clean-up queue's (`legacy_date` findings).
 * - **claim**: the date says when something happened ("born in 1E 300"). A suggestion: the converted date, checked
 *   against the canon (the chronology's rows and the page's own facts); the owner accepts it on the pane.
 *
 * The era map (`LEGACY_ERA_MAP`): `1E=<3A` counts backwards from 3A 1 (1E N is the year N years before 3A 1, in
 * whatever age holds it); `2E=3A` is a relabel (2E N is 3A N). A forward year beyond its age's length is ambiguous: its
 * age's year N does not exist, and the overflow into the next age is offered as a candidate, never chosen.
 */
import { groupDigits, type Calendar, type Era } from '../calendar/index.js';
import { readLeading, spanOf, overlaps, type DateReading } from '../consistency/dates.js';
import { type EraMapEntry } from '../config/canon-defaults.js';

/** One legacy date as it is written. */
export interface LegacyExpression {
  /** The whole expression as written ("Highsun 3rd, 1E 160", "c. 3E 48–49"). */
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly era: string;
  readonly from: number;
  /** A range's last year (same legacy era), or null. */
  readonly to: number | null;
  /** A day before the year ("Highsun 3rd, "): kept as written. */
  readonly day: string | null;
  readonly approximate: boolean;
}

export interface LegacyCandidate {
  readonly text: string;
  readonly era: string;
  readonly from: number;
  readonly to: number | null;
  readonly kcy: readonly [number, number];
  /** The age's year N does not exist (a forward year past the age's end). */
  readonly beyondAge?: true;
}

export type Conversion =
  | {
      readonly ok: true;
      readonly expression: string;
      readonly converted: LegacyCandidate;
      readonly ambiguous: false;
    }
  | {
      readonly ok: true;
      readonly expression: string;
      readonly converted: null;
      readonly ambiguous: true;
      readonly candidates: readonly LegacyCandidate[];
      readonly overflow: LegacyCandidate | null;
      readonly why: string;
    }
  | { readonly ok: false; readonly expression: string; readonly why: string };

const NUM = String.raw`\d{1,3}(?:,\d{3})+|\d+`;
const num = (s: string) => Number(s.replace(/,/g, ''));

/** The pattern of the map's legacy eras ("1E", "2E", …), longest first. */
function legacyRe(map: readonly EraMapEntry[]): RegExp | null {
  const eras = [...new Set(map.map((m) => m.era))].sort((a, b) => b.length - a.length);
  if (eras.length === 0) return null;
  const era = `(?:${eras.map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`;
  return new RegExp(
    String.raw`(?<approx>\b(?:c\.|ca\.|circa|approximately|about)\s*)?(?<day>\b\p{Lu}[\p{L}'’-]+\s+\d{1,2}(?:st|nd|rd|th)?,\s*)?\b(?<era>${era})\s+(?<from>${NUM})(?<range>\s*[–—-]\s*(?:(?<era2>${era})\s+)?(?<to>${NUM}))?\b`,
    'gu',
  );
}

/** Every legacy era date in a text, in order. */
export function findLegacyDates(text: string, map: readonly EraMapEntry[]): LegacyExpression[] {
  const re = legacyRe(map);
  if (!re) return [];
  const out: LegacyExpression[] = [];
  for (const m of text.matchAll(re)) {
    const g = m.groups!;
    const era = g.era!;
    // A second end in another era is no range of this one: the first date alone.
    const to = g.to && (!g.era2 || g.era2 === era) ? num(g.to) : null;
    const whole = to !== null || !g.range ? m[0] : m[0].slice(0, m[0].length - g.range.length);
    out.push({
      text: whole.trim(),
      start: m.index,
      end: m.index + whole.trimEnd().length,
      era,
      from: num(g.from!),
      to,
      day: g.day ? g.day.trim().replace(/,$/, '') : null,
      approximate: Boolean(g.approx),
    });
  }
  return out;
}

const eraOf = (cal: Calendar, abbr: string): Era | null =>
  cal.engine.eras.find((e) => e.abbr.toLowerCase() === abbr.toLowerCase()) ?? null;

/** An age's length in years (its KCY range; the shared boundary year counted once). */
function ageLength(cal: Calendar, era: Era): number {
  const [a, b] = cal.engine.eraKcyRange(era);
  return b - a + (cal.engine.eras.indexOf(era) === cal.engine.eras.length - 1 ? 1 : 0);
}

/** The age and year a KCY is labelled with (the later age at a shared boundary). */
function labelOf(cal: Calendar, kcy: number): { era: Era; year: number } | null {
  try {
    const ys = cal.engine.yearsOfKcy(kcy);
    const y = ys[ys.length - 1];
    return y ? { era: y.era, year: y.year } : null;
  } catch {
    return null;
  }
}

const show = (era: string, year: number) => `${era} ${groupDigits(year, ',')}`;

function candidate(
  cal: Calendar,
  era: Era,
  from: number,
  to: number | null,
  x: LegacyExpression,
  beyond = false,
): LegacyCandidate {
  const k = (y: number) => {
    try {
      return cal.engine.kcyOf(cal.engine.yearStart(era, y));
    } catch {
      return cal.engine.eraKcyRange(era)[0] + y - 1;
    }
  };
  const body = `${show(era.abbr, from)}${to !== null ? `–${groupDigits(to, ',')}` : ''}`;
  return {
    text: `${x.approximate ? 'c. ' : ''}${x.day ? `${x.day}, ` : ''}${body}`,
    era: era.abbr,
    from,
    to,
    kcy: [k(from), k(to ?? from)],
    ...(beyond ? { beyondAge: true as const } : {}),
  };
}

/** Converts one legacy date through the engine (see the module's note). */
export function convertLegacy(cal: Calendar, map: readonly EraMapEntry[], x: LegacyExpression): Conversion {
  const entry = map.find((m) => m.era.toLowerCase() === x.era.toLowerCase());
  if (!entry)
    return { ok: false, expression: x.text, why: `${x.era} is not in the era map (LEGACY_ERA_MAP).` };
  const age = eraOf(cal, entry.age);
  if (!age) return { ok: false, expression: x.text, why: `The calendar has no age ${entry.age}.` };
  if (entry.backward) {
    // 1E N: N years before the age's first year, labelled by the age that holds that year.
    const first = cal.engine.eraKcyRange(age)[0];
    const at = (n: number) => labelOf(cal, first - n);
    const a = at(x.from);
    const b = x.to !== null ? at(x.to) : null;
    if (!a || (x.to !== null && !b))
      return { ok: false, expression: x.text, why: `${x.text} falls before the calendar begins.` };
    // Counting backwards, a range's later year is its smaller number: 1E 300–290 runs forwards in the new ages.
    const lo = b && b.year < a.year && b.era === a.era ? b : a;
    const hi = b && lo === b ? a : b;
    if (hi && hi.era !== lo.era)
      return {
        ok: true,
        expression: x.text,
        converted: null,
        ambiguous: true,
        candidates: [candidate(cal, lo.era, lo.year, null, x), candidate(cal, hi.era, hi.year, null, x)],
        overflow: null,
        why: `${x.text} spans two ages (${lo.era.abbr} and ${hi.era.abbr}): write each end on its own.`,
      };
    return {
      ok: true,
      expression: x.text,
      converted: candidate(
        cal,
        lo.era,
        Math.min(lo.year, hi?.year ?? lo.year),
        hi ? Math.max(lo.year, hi.year) : null,
        x,
      ),
      ambiguous: false,
    };
  }
  const len = ageLength(cal, age);
  const last = Math.max(x.from, x.to ?? x.from);
  if (last <= len)
    return {
      ok: true,
      expression: x.text,
      converted: candidate(cal, age, x.from, x.to, x),
      ambiguous: false,
    };
  const next = cal.engine.eras[cal.engine.eras.indexOf(age) + 1] ?? null;
  const over =
    next && x.from > len ? candidate(cal, next, x.from - len, x.to !== null ? x.to - len : null, x) : null;
  return {
    ok: true,
    expression: x.text,
    converted: null,
    ambiguous: true,
    candidates: [candidate(cal, age, x.from, x.to, x, true)],
    overflow: over,
    why: `${age.abbr} runs ${groupDigits(len, ',')} years: ${show(age.abbr, last)} does not exist${over ? `; carried past its end it would be ${over.text}` : ''}. Ask the owner.`,
  };
}

/**
 * The converted date against a canon date (a chronology row's or a fact's): `match` when their spans meet, `mismatch`
 * when they do not, `unreadable` when the canon text holds no date the calendar reads.
 */
export function canonCheck(
  cal: Calendar,
  converted: LegacyCandidate,
  canonText: string,
): { result: 'match' | 'mismatch' | 'unreadable'; canon: DateReading | null } {
  const r = readLeading(cal, canonText);
  if (!r.ok) return { result: 'unreadable', canon: null };
  const read = readLeading(cal, converted.text);
  const ours = read.ok
    ? spanOf(cal, read.reading, 0)
    : { from: kcyStartOf(cal, converted.kcy[0]), to: kcyStartOf(cal, converted.kcy[1] + 1) - 1 };
  return { result: overlaps(ours, spanOf(cal, r.reading, 0)) ? 'match' : 'mismatch', canon: r.reading };
}

function kcyStartOf(cal: Calendar, kcy: number): number {
  try {
    const ys = cal.engine.yearsOfKcy(kcy);
    return ys[ys.length - 1]!.from;
  } catch {
    return kcy < 0 ? cal.engine.minMinute : cal.engine.maxMinute;
  }
}

/** Words around a legacy date that make it provenance (where a text came from), not a claim about the world. */
const PROVENANCE = new RegExp(
  [
    String.raw`\b(?:formerly|originally|previously|once)\s+(?:dated|given|recorded|labelled|labeled|placed|written)\b`,
    String.raw`\b(?:was|were|is)\s+(?:dated|recorded|labelled|labeled|given)\s+(?:as|at|in)\b`,
    String.raw`\b(?:legacy|old|archive|archival|earlier|original|former|superseded|obsolete)\s+(?:date|dating|era|label|labelling|reading|chronology|canon|account|source|draft|design|version)s?\b`,
    String.raw`\b(?:the\s+)?(?:legacy|archive|archival)\s+(?:canon\s+)?(?:archive|record)s?\b`,
    String.raw`\bpre-rewrite\b`,
    String.raw`\bnot\s+(?:mechanically\s+)?(?:converted|relabelled|relabeled|adopted)\b`,
    String.raw`\bin\s+the\s+(?:old|legacy|archive['’]s)\s+(?:notation|eras?|dating)\b`,
  ].join('|'),
  'iu',
);

/**
 * Provenance or claim, by the sentence: provenance words anywhere in it, or the legacy date in brackets straight after
 * a current date ("4A 424 (3E 588)").
 */
export function classifyLegacy(
  sentence: string,
  x: Pick<LegacyExpression, 'start' | 'end'>,
): 'provenance' | 'claim' {
  if (PROVENANCE.test(sentence)) return 'provenance';
  const before = sentence.slice(0, x.start);
  const after = sentence.slice(x.end);
  if (/\d\s*\(\s*(?:\w+\s+){0,2}$/u.test(before) && /^\s*\)/u.test(after)) return 'provenance';
  return 'claim';
}

/** The sentence rewritten with the conversion (for a claim): the expression replaced in place. */
export function rewriteWith(sentence: string, x: LegacyExpression, c: LegacyCandidate): string {
  return `${sentence.slice(0, x.start)}${c.text}${sentence.slice(x.start + x.text.length)}`;
}
