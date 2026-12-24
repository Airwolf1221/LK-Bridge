/**
 * CAL-1 (ADR 0163; the owner's decision of 23 December 2026): in the Kumikan Epochal calendar, Highsun and Redfall go
 * from 4 days to 30, so the year goes from 716 days to 768, exactly 96 eight-day weeks: every date keeps one weekday for
 * ever and every year begins on a Hielyth. Frostmoot stays at 4; nothing else about the calendar changes.
 *
 * A once-only start-up pass makes the change through `setCalendar` (the only route that writes positions), so dates are
 * kept exactly as written and only their derived positions move; each Age keeps the named day it begins on, and the
 * calendar's end keeps its own (`WikiCalendar`, CAL-1). The pass checks itself before it commits and throws if any check
 * fails, so nothing is kept: no question opened, no fact newly without a place, every dated fact in the same words, the
 * Ages and the end on the same named days, and the wiki's present unchanged.
 *
 * It also lists, reading only, the text that may now be wrong, for the owner's chat to correct by hand (uids only, never
 * words): a count of days or weeks equal to the old distance between two full dates in the same text where the new
 * distance differs (`counted`); a weekday named beside a full date whose weekday has changed (`weekday`); the old year's
 * own numbers (`year`); and any other count of five days or more, or of weeks, beside a full date (`look`, at most 150).
 */
import { CalendarError } from '../calendar/index.js';
import { DateProblem, describeDate, type DateSpec, type WikiCalendar } from './dates.js';
import { recurringWords, type RecurringSpec } from './recurring.js';
import type { WikiService } from './service.js';
import type { Upgrade, UpgradeCounts } from './upgrades.js';
import { cleanTextDate } from './written-dates.js';

export const KUMIKAN_YEAR_NAME = 'kumikan-768-day-year';

/** The two months that grow, and the one that stays. */
const GROWING = ['Highsun', 'Redfall'] as const;
const STAYING = 'Frostmoot';
const OLD_LENGTH = 4;
const NEW_LENGTH = 30;
const OLD_YEAR = 716;
const WEEK = 8;
/** The most uids the `look` list gives (its total is given beside it). */
export const LOOK_LIMIT = 150;

/** Whether a wiki's calendar is the one this pass changes (`old`), already has the change (`had`), or neither (`other`). */
export function kumikanShape(cal: WikiCalendar): 'old' | 'had' | 'other' {
  const def = cal.definition;
  const byName = (n: string) => def.months.filter((m) => m.name === n);
  const named = [...GROWING, STAYING].map(byName);
  if (named.some((m) => m.length !== 1)) return 'other';
  if ((def.weekdays ?? []).length !== WEEK || (def.leapDays ?? []).length > 0) return 'other';
  if (def.months.some((m) => (m.interval ?? 1) !== 1)) return 'other';
  const [highsun, redfall, frostmoot] = named.map((m) => m[0]!);
  const year = def.months.reduce((n, m) => n + m.length, 0);
  if (frostmoot!.length !== OLD_LENGTH) return 'other';
  if (highsun!.length === NEW_LENGTH && redfall!.length === NEW_LENGTH) return 'had';
  if (highsun!.length !== OLD_LENGTH || redfall!.length !== OLD_LENGTH || year !== OLD_YEAR) return 'other';
  return 'old';
}

/** A failed self-check: thrown, so the pass's transaction keeps nothing. */
class Refused extends Error {
  constructor(why: string) {
    super(`${KUMIKAN_YEAR_NAME}: ${why}; nothing was kept.`);
    this.name = 'Refused';
  }
}

export const KUMIKAN_768_DAY_YEAR: Upgrade = {
  name: KUMIKAN_YEAR_NAME,
  words:
    'Highsun and Redfall given thirty days (a 768-day year), every position recalculated, and the text that may now be wrong listed',
  run(svc) {
    const began = Date.now();
    const wikis = svc.db
      .prepare<[], { id: number; slug: string; calendar_version: number | null }>(
        'SELECT id, slug, calendar_version FROM wikis ORDER BY id',
      )
      .all();
    let changed = 0;
    let had = 0;
    let other = 0;
    let recalculated = 0;
    let questions = 0;
    const lists: TextLists = { counted: [], weekday: [], year: [], look: [], lookTotal: 0 };
    for (const w of wikis) {
      if (w.calendar_version === null) {
        other++;
        continue;
      }
      const old = svc.store.calendar(w.id);
      const shape = kumikanShape(old);
      if (shape === 'had') had++;
      if (shape === 'other') other++;
      if (shape !== 'old') continue;
      const count = (sql: string) => svc.db.prepare<[number], { n: number }>(sql).get(w.id)!.n;
      const questionsBefore = count('SELECT COUNT(*) AS n FROM questions WHERE wiki_id = ?');
      const placelessBefore = count(
        'SELECT COUNT(*) AS n FROM facts WHERE wiki_id = ? AND deleted = 0 AND date_problem IS NOT NULL',
      );
      const presentBefore = svc.present(w.slug)?.text ?? null;
      const r = svc.setCalendar(
        w.slug,
        {
          ...old.definition,
          ageStarts: old.ageStarts,
          months: old.definition.months.map((m) =>
            (GROWING as readonly string[]).includes(m.name) ? { ...m, length: NEW_LENGTH } : m,
          ),
        },
        'Highsun and Redfall have thirty days: a year of 768 days, 96 eight-day weeks (CAL-1, the owner’s decision of 23 December 2026)',
      );
      const now = svc.store.calendar(w.id);
      // The checks, before anything is kept.
      if (
        r.questions.length ||
        count('SELECT COUNT(*) AS n FROM questions WHERE wiki_id = ?') !== questionsBefore
      )
        throw new Refused(
          `${r.questions.length} question(s) would have been opened (${r.questions.join(', ')})`,
        );
      const placeless = count(
        'SELECT COUNT(*) AS n FROM facts WHERE wiki_id = ? AND deleted = 0 AND date_problem IS NOT NULL',
      );
      if (placeless > placelessBefore)
        throw new Refused(`${placeless - placelessBefore} fact(s) would have lost their place`);
      checkWords(svc, w.id, old, now);
      checkAges(old, now);
      if (JSON.stringify(old.end) !== JSON.stringify(now.end))
        throw new Refused(`the calendar would end on ${describeEnd(now)}, not ${describeEnd(old)}`);
      const presentAfter = svc.present(w.slug)?.text ?? null;
      if (presentAfter !== presentBefore)
        throw new Refused(`the wiki’s present would read “${presentAfter}”, not “${presentBefore}”`);
      changed++;
      recalculated += r.recalculated;
      questions += r.questions.length;
      textToCheck(svc, w.id, old, now, lists);
    }
    const counts: UpgradeCounts = {
      wikis: changed,
      had,
      other,
      recalculated,
      questions,
      counted: lists.counted,
      weekday: lists.weekday,
      year: lists.year,
      look: lists.look,
      lookTotal: lists.lookTotal,
      ms: Date.now() - began,
    };
    return counts;
  },
};

const describeEnd = (cal: WikiCalendar) =>
  cal.end ? cal.format(cal.fromEngine(cal.calendar.engine.maxMinute), 4) : 'no end';

/** Every dated fact in the same words in both calendars, compared one fact at a time. */
function checkWords(svc: WikiService, wikiId: number, old: WikiCalendar, now: WikiCalendar): void {
  const name = (uid: string) => uid;
  const rows = svc.db
    .prepare<
      [number],
      {
        uid: string;
        value_kind: string;
        start_date: string | null;
        end_date: string | null;
        value_date: string | null;
      }
    >(
      'SELECT uid, value_kind, start_date, end_date, value_date FROM facts WHERE wiki_id = ? AND deleted = 0 AND (start_date IS NOT NULL OR end_date IS NOT NULL OR value_date IS NOT NULL) ORDER BY id',
    )
    .iterate(wikiId);
  for (const f of rows) {
    for (const [side, raw] of [
      ['start', f.start_date],
      ['end', f.end_date],
      ['value', f.value_date],
    ] as const) {
      if (raw === null) continue;
      const say = (cal: WikiCalendar) =>
        side === 'value' && f.value_kind === 'recurring'
          ? safely(() => recurringWords(cal, JSON.parse(raw) as RecurringSpec))
          : safely(() => describeDate(cal, JSON.parse(raw) as DateSpec, name));
      const before = say(old);
      const after = say(now);
      if (before !== after)
        throw new Refused(`fact ${f.uid}’s ${side} date would read “${after}”, not “${before}”`);
    }
  }
}

const safely = (f: () => string): string => {
  try {
    return f();
  } catch (e) {
    return `(unreadable: ${e instanceof Error ? e.message : String(e)})`;
  }
};

/** Each Age begins on the same named day in both calendars, by the engines themselves. */
function checkAges(old: WikiCalendar, now: WikiCalendar): void {
  const startDay = (cal: WikiCalendar, id: string) => {
    const era = cal.calendar.engine.eras.find((e) => e.id === id);
    return era ? JSON.stringify(cal.dayAt(cal.fromEngine(era.startsAt))) : null;
  };
  for (const era of old.calendar.engine.eras) {
    const before = startDay(old, era.id);
    const after = startDay(now, era.id);
    if (before !== after || JSON.stringify(old.ageStarts[era.id]) !== JSON.stringify(now.ageStarts[era.id]))
      throw new Refused(`the Age “${era.name}” would begin on ${after ?? 'no day'}, not ${before}`);
  }
}

// ----------------------------------------------------------------------------------------- text that may be wrong

export interface TextLists {
  counted: string[];
  weekday: string[];
  year: string[];
  look: string[];
  lookTotal: number;
}

const UNITS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000 };
const NUMBER_WORD = `(?:${[...UNITS, ...TENS.filter(Boolean), 'hundred', 'thousand', 'a', 'an'].join('|')})`;
/** A count of days or weeks, in digits (a thousands separator or not) or in words: “41 days”, “a 41-day siege”, “six weeks”. */
const COUNT = new RegExp(
  `(?<![\\p{L}\\p{N}])(\\d{1,3}(?:,\\d{3})+|\\d+|${NUMBER_WORD}(?:(?:[\\s-]+|\\s+and\\s+)${NUMBER_WORD})*)[\\s-]+(days?|weeks?)(?![\\p{L}\\p{N}])`,
  'giu',
);

/** A number written in words (“forty-one”, “a hundred and twenty”, “two thousand”), or null for none. */
export function wordsNumber(text: string): number | null {
  const parts = text
    .toLowerCase()
    .split(/[\s-]+/)
    .filter((p) => p && p !== 'and');
  if (!parts.length) return null;
  let total = 0;
  let current = 0;
  let seen = false;
  for (const p of parts) {
    const unit = UNITS.indexOf(p);
    const tens = TENS.indexOf(p);
    if (p === 'a' || p === 'an') current += 1;
    else if (unit >= 0) current += unit;
    else if (tens >= 2) current += tens * 10;
    else if (SCALES[p] === 100) current = (current || 1) * 100;
    else if (SCALES[p] === 1000) {
      total += (current || 1) * 1000;
      current = 0;
    } else return null;
    seen = true;
  }
  return seen ? total + current : null;
}

/** The counts of days and weeks a text writes. */
export function countsIn(text: string): { n: number; unit: 'day' | 'week' }[] {
  const out: { n: number; unit: 'day' | 'week' }[] = [];
  for (const m of text.matchAll(COUNT)) {
    const raw = m[1]!;
    const n = /^\d/.test(raw) ? Number(raw.replace(/,/g, '')) : wordsNumber(raw);
    if (n === null || !Number.isFinite(n)) continue;
    out.push({ n, unit: m[2]!.toLowerCase().startsWith('week') ? 'week' : 'day' });
  }
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The full dates (to the day) a text writes, as the calendar reads them: “Surion 17th, 5A 931”, “17th of Surion, 5A 931”. */
function fullDatesRegex(cal: WikiCalendar): RegExp | null {
  const eras = cal.calendar.engine.eras.map((e) => esc(e.abbr)).filter(Boolean);
  if (!eras.length) return null;
  const era = `(?:${eras.join('|')})\\s+(?:\\d{1,3}(?:,\\d{3})+|\\d+)`;
  const month = `(?:${cal.definition.months.map((m) => esc(m.name)).join('|')})`;
  const day = `\\d{1,2}(?:st|nd|rd|th)?`;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:(${month})\\s+(${day}),?\\s+(${era})|(${day})\\s+of\\s+(${month}),?\\s+(${era}))(?![\\p{L}\\p{N}])`,
    'gu',
  );
}

interface FullDate {
  readonly year: number;
  readonly month: string;
  readonly day: number;
}

function fullDatesIn(cal: WikiCalendar, re: RegExp, text: string): FullDate[] {
  const out: FullDate[] = [];
  for (const m of text.matchAll(re)) {
    const written = m[1] ? `${m[1]} ${m[2]}, ${m[3]}` : `${m[5]} ${m[4]}, ${m[6]}`;
    const d = cleanTextDate(cal, written);
    if (d?.kind === 'exact') out.push({ year: d.year, month: d.month, day: d.day });
  }
  return out;
}

/** A named day's place, in days from the epoch, and its weekday, in a calendar (null: the calendar lacks it). */
function dayOf(cal: WikiCalendar, d: FullDate): { day: number; weekday: number | null } | null {
  try {
    const lo = cal.dayRange(d.year, d.month, d.day).lo;
    const m = cal.calendar.engine.resolve(cal.toEngine(lo));
    return { day: Math.floor(lo / cal.perDay), weekday: cal.calendar.engine.weekdayIndex(m) };
  } catch (e) {
    if (e instanceof CalendarError || e instanceof DateProblem) return null;
    throw e;
  }
}

/** The old year's own numbers: 716 or 704 days, 88 weeks, 179 days. */
const yearNumber = (c: { n: number; unit: 'day' | 'week' }) =>
  c.unit === 'week' ? c.n === 88 : c.n === 716 || c.n === 704 || c.n === 179;

/**
 * Sorts one text into the lists (reading only). Exported for its tests: `uid` is the passage's or the fact's.
 */
export function sortText(
  uid: string,
  text: string,
  old: WikiCalendar,
  now: WikiCalendar,
  re: RegExp | null,
  weekdayNames: RegExp | null,
  lists: TextLists,
): void {
  const counts = countsIn(text);
  const names = weekdayNames ? weekdayNames.test(text) : false;
  if (!counts.length && !names) return;
  if (counts.some(yearNumber)) {
    lists.year.push(uid);
    return;
  }
  const dates = re ? fullDatesIn(old, re, text) : [];
  if (!dates.length) return;
  const placed = dates
    .map((d) => ({ before: dayOf(old, d), after: dayOf(now, d) }))
    .filter((p) => p.before !== null && p.after !== null) as {
    before: { day: number; weekday: number | null };
    after: { day: number; weekday: number | null };
  }[];
  // A count equal to the old distance between two of its dates (either way of counting the days), now different.
  const used = new Set<number>();
  counts.forEach((c, i) => {
    for (let a = 0; a < placed.length; a++)
      for (let b = a + 1; b < placed.length; b++) {
        const was = Math.abs(placed[a]!.before.day - placed[b]!.before.day);
        const is = Math.abs(placed[a]!.after.day - placed[b]!.after.day);
        for (const extra of [0, 1]) {
          const per = c.unit === 'week' ? WEEK : 1;
          if ((was + extra) % per !== 0 || (was + extra) / per !== c.n) continue;
          if (was !== is) used.add(i);
        }
      }
  });
  if (used.size) {
    lists.counted.push(uid);
    return;
  }
  if (names && placed.some((p) => p.before.weekday !== p.after.weekday)) {
    lists.weekday.push(uid);
    return;
  }
  if (counts.some((c) => c.unit === 'week' || c.n >= 5)) {
    lists.lookTotal++;
    if (lists.look.length < LOOK_LIMIT) lists.look.push(uid);
  }
}

/** The patterns {@link sortText} reads a text with: its full dates, its weekdays, and a quick test worth sorting it. */
export function textMatchers(cal: WikiCalendar): {
  re: RegExp | null;
  weekdayNames: RegExp | null;
  quick: RegExp;
} {
  const days = (cal.definition.weekdays ?? []).map((w) => esc(w.name));
  return {
    re: fullDatesRegex(cal),
    weekdayNames: days.length
      ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${days.join('|')})(?![\\p{L}\\p{N}])`, 'u')
      : null,
    quick: new RegExp(`day|week${days.length ? '|' + days.join('|') : ''}`, 'iu'),
  };
}

/** Lists a wiki's passages and text facts that may now be wrong (reading only; uids, never words). */
export function textToCheck(
  svc: WikiService,
  wikiId: number,
  old: WikiCalendar,
  now: WikiCalendar,
  lists: TextLists,
): void {
  const { re, weekdayNames, quick } = textMatchers(old);
  const passages = svc.db
    .prepare<[number], { uid: string; text: string }>(
      `SELECT b.uid, b.text FROM blocks b JOIN documents d ON d.id = b.document_id
        WHERE d.wiki_id = ? AND b.deleted = 0 AND d.deleted = 0 ORDER BY b.id`,
    )
    .iterate(wikiId);
  for (const p of passages)
    if (quick.test(p.text)) sortText(p.uid, p.text, old, now, re, weekdayNames, lists);
  const facts = svc.db
    .prepare<[number], { uid: string; text: string }>(
      "SELECT uid, value_text AS text FROM facts WHERE wiki_id = ? AND deleted = 0 AND value_kind = 'text' AND value_text IS NOT NULL ORDER BY id",
    )
    .iterate(wikiId);
  for (const f of facts) if (quick.test(f.text)) sortText(f.uid, f.text, old, now, re, weekdayNames, lists);
}
