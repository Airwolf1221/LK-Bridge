/**
 * CAL-1 (ADR 0163; the owner's decision of 23 December 2026): in the Kumikan Epochal calendar, Highsun and Redfall go
 * from 4 days to 30, a year of 768 days, exactly 96 eight-day weeks. Dates are kept as written; only their positions
 * move. Every Age keeps the named day it begins on, and so does the calendar's end: a raw minute (`maxMinutes`) left as
 * it was would end the live calendar on Kusha 21st, 2A 68576 and turn every later date into a question.
 *
 * These tests use the live limits (the oracle fixture's calendar ends far beyond its dates, so a test on it proves
 * nothing): the Archon Age from minute −256227616800, the Ages from KCY 50,000 (Surion 21st), 124,999 (Jehet 6th),
 * 125,308 (Azah 18th) and 126,257 (Camue 1st), and the end at the world's present, Surion 17th, 5A 931.
 */
import { describe, expect, it } from 'vitest';
import { WikiService } from '../../src/wiki/service.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { describeDate, type DatePoint, type DateSpec, type WikiCalendar } from '../../src/wiki/dates.js';
import { cleanTextDate, writtenDateSpec } from '../../src/wiki/written-dates.js';
import { occurrences, readRecurring } from '../../src/wiki/recurring.js';
import { runUpgrades, UPGRADES } from '../../src/wiki/upgrades.js';
import { startupPasses } from '../../src/wiki/startup.js';
import { IMPORT_TYPES, type TypeDefinition } from '../../src/wiki/types.js';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import {
  countsIn,
  KUMIKAN_768_DAY_YEAR,
  KUMIKAN_YEAR_NAME,
  kumikanShape,
  LOOK_LIMIT,
  sortText,
  textMatchers,
  wordsNumber,
  type TextLists,
} from '../../src/wiki/kumikan-year.js';
import { ARKONA_CALENDAR, WIKI } from './helpers.js';
import { OWNER } from './w5a-tools.js';

/** The Kumikan definition with the live limits. */
const LIVE = {
  ...ARKONA_CALENDAR,
  maxMinutes: 163917754199,
  negativeEra: { ...(ARKONA_CALENDAR.negativeEra as object), startsAt: -256227616800 },
  ageStarts: {
    x6hnuzzi: { year: 50000, month: 'aug', day: 21 },
    xml69en9: { year: 124999, month: 'vnwpetjc', day: 6 },
    twjv1s1u: { year: 125308, month: 'apr', day: 18 },
    i9861p14: { year: 126257, month: 'dec', day: 1 },
  },
};

const PRESENT = 'Surion 17th, 5A 931';

/** One date in every Age up to the present, at each precision, on the months that grow and the one that stays. */
const DATES = [
  'Isar 3rd, AA 5000',
  'AA 120',
  'Selaphos 9th, 1A 4000',
  'Highsun 2nd, 1A 49999',
  'Redfall 4th, 2A 300',
  'Frostmoot 4th, 2A 74000',
  'Jehet 6th, 3A 1',
  'Highsun 3rd, 3A 200',
  'Azah 18th, 4A 1',
  'Redfall 1st, 4A 610',
  'Frostmoot 2nd, 4A 948',
  'Camue 1st, 5A 1',
  'Highsun 4th, 5A 930',
  'Zahras 5A 930',
  'Kumikas 19th, 5A 931 - Surion 1st, 5A 931',
  PRESENT,
];

function liveWiki(seed = 1, o: { liveChecks?: boolean } = {}) {
  let t = Date.UTC(2026, 11, 23);
  const w = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(seed),
    liveChecks: o.liveChecks ?? false,
  });
  w.createWiki(WIKI, 'Arkona', LIVE);
  w.setPresent(WIKI, read(w, PRESENT) as DatePoint);
  return w;
}

function read(w: WikiService, text: string): DateSpec {
  const r = writtenDateSpec(w.calendar(WIKI), text, null, { world: 'Arkona' });
  if ('why' in r) throw new Error(r.why);
  return r.date;
}

/** The events of {@link DATES}, created in one edit; their date facts' uids, in order. */
function withEvents(w: WikiService): string[] {
  const ops = DATES.flatMap((d, i) => [
    { op: 'create_entity' as const, ref: `$e${i}`, type: 'event', name: `Event ${i}`, distinct: true },
    {
      op: 'set_fact' as const,
      ref: `$d${i}`,
      subject: `$e${i}`,
      property: 'date',
      value: { date: read(w, d) },
    },
  ]);
  const refs = w.edit(WIKI, OWNER, ops).refs as Record<string, string>;
  return DATES.map((_, i) => refs[`$d${i}`]!);
}

const longer = (cal: WikiCalendar) =>
  cal.definition.months.map((m) => (m.name === 'Highsun' || m.name === 'Redfall' ? { ...m, length: 30 } : m));

const endOf = (cal: WikiCalendar) => cal.format(cal.fromEngine(cal.calendar.engine.maxMinute), 3);

/** Each dated fact as its words say it, in timeline order. */
function wordsInOrder(w: WikiService): string[] {
  const cal = w.calendar(WIKI);
  return w.db
    .prepare<[], { value_date: string }>(
      "SELECT value_date FROM facts WHERE property = 'date' AND deleted = 0 ORDER BY value_lo, value_hi, id",
    )
    .all()
    .map((r) => describeDate(cal, JSON.parse(r.value_date) as DateSpec, (u) => u));
}

const questionCount = (w: WikiService) =>
  w.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM questions').get()!.n;

describe('CAL-1: the calendar’s end keeps its named day', () => {
  it('CAL-1 a longer year keeps the calendar’s end on its named day', () => {
    const w = liveWiki();
    const facts = withEvents(w);
    const before = w.calendar(WIKI);
    expect(endOf(before)).toBe(PRESENT);
    const words = wordsInOrder(w);
    const r = w.setCalendar(WIKI, {
      ...before.definition,
      ageStarts: before.ageStarts,
      months: longer(before),
    });
    const after = w.calendar(WIKI);
    expect(r.questions).toEqual([]);
    expect(endOf(after)).toBe(PRESENT);
    expect(after.end).toEqual(before.end);
    expect(after.end).toEqual({ year: 127187, month: 'aug', day: 17, minute: 30 * 60 - 1 });
    expect(wordsInOrder(w)).toEqual(words);
    for (const f of facts) expect(w.store.fact(f).date_problem).toBeNull();
    expect(w.present(WIKI)!.text).toBe(PRESENT);
    // The day after the present is still refused, and the present itself is not.
    expect(writtenDateSpec(after, 'Surion 18th, 5A 931', null, { world: 'Arkona' })).toMatchObject({
      why: expect.stringMatching(/past the end of the calendar .*Surion 17th, 5A 931/) as unknown,
    });
    expect(writtenDateSpec(after, PRESENT, null, { world: 'Arkona' })).not.toHaveProperty('why');
  });

  it('CAL-1 a shorter year keeps it too, and a new calendar without that day is refused', () => {
    const w = liveWiki();
    withEvents(w);
    const before = w.calendar(WIKI);
    const words = wordsInOrder(w);
    const shorter = before.definition.months.map((m) => (m.name === 'Kusha' ? { ...m, length: 30 } : m));
    expect(w.setCalendar(WIKI, { ...before.definition, months: shorter }).questions).toEqual([]);
    const after = w.calendar(WIKI);
    expect(endOf(after)).toBe(PRESENT);
    expect(after.calendar.engine.maxMinute).toBeLessThan(before.calendar.engine.maxMinute);
    expect(wordsInOrder(w)).toEqual(words);
    // Surion of 16 days has no 17th: refused, the Ages given their own days so that only the end is in question.
    const version = w.wiki(WIKI).calendar_version;
    const noDay = after.definition.months.map((m) => (m.name === 'Surion' ? { ...m, length: 16 } : m));
    expect(() =>
      w.setCalendar(WIKI, {
        ...after.definition,
        ageStarts: { ...after.ageStarts, x6hnuzzi: { year: 50000, month: 'aug', day: 1 } },
        months: noDay,
      }),
    ).toThrow(/The calendar ends on day 17 of month “aug”, KCY 127187, which this calendar does not have/);
    expect(w.wiki(WIKI).calendar_version).toBe(version);
    // An explicit new end wins; a definition without one has none.
    const later = after.calendar.engine.maxMinute + 30 * 60 * 10;
    w.setCalendar(WIKI, { ...after.definition, maxMinutes: later });
    expect(endOf(w.calendar(WIKI))).toBe('Surion 27th, 5A 931');
    const { maxMinutes: _gone, ...open } = w.calendar(WIKI).definition;
    w.setCalendar(WIKI, open);
    expect(w.calendar(WIKI).end).toBeNull();
  });
});

describe('CAL-1: the once-only pass', () => {
  it('CAL-1 the pass gives Highsun and Redfall thirty days', () => {
    const w = liveWiki();
    // Recurring facts: a festival every year, a market every month and one every week.
    const event = IMPORT_TYPES.event as TypeDefinition;
    w.defineType(
      WIKI,
      'event',
      { ...event, fields: [...event.fields, { key: 'observed', label: 'Observed', value: 'recurring' }] },
      { approved: true },
    );
    const facts = withEvents(w);
    const cal0 = w.calendar(WIKI);
    const recurring = ['every year on Redfall 3rd', 'every month on the 2nd', 'every week on Naelia'];
    const rec = w.edit(
      WIKI,
      OWNER,
      recurring.map((words, i) => ({
        op: 'set_fact' as const,
        ref: `$r${i}`,
        subject: w.store.entity(w.store.fact(facts[0]!).subject_id).uid,
        property: 'observed',
        value: { recurring: readRecurring(cal0, words) } as never,
      })),
    ).refs as Record<string, string>;
    const words = wordsInOrder(w);
    const ageStarts = cal0.ageStarts;
    const eraDays = cal0.calendar.engine.eras.map((e) => cal0.dayAt(cal0.fromEngine(e.startsAt)));
    const report = runUpgrades(w, [KUMIKAN_768_DAY_YEAR])[0]!;
    expect(report.counts).toMatchObject({ wikis: 1, had: 0, other: 0, questions: 0 });
    expect(report.counts.recalculated).toBeGreaterThanOrEqual(DATES.length);
    const cal = w.calendar(WIKI);
    expect(kumikanShape(cal)).toBe('had');
    // Labels, order and Ages the same; the end and the present too.
    expect(wordsInOrder(w)).toEqual(words);
    expect(cal.ageStarts).toEqual(ageStarts);
    expect(cal.calendar.engine.eras.map((e) => cal.dayAt(cal.fromEngine(e.startsAt)))).toEqual(eraDays);
    expect(endOf(cal)).toBe(PRESENT);
    expect(w.present(WIKI)!.text).toBe(PRESENT);
    expect(questionCount(w)).toBe(0);
    // A year of 768 days, exactly 96 weeks of eight.
    const y = cal.yearRange(126300);
    expect((y.hi - y.lo) / cal.perDay).toBe(768);
    expect(cal.definition.months.find((m) => m.name === 'Frostmoot')!.length).toBe(4);
    // Highsun 30th and Redfall 30th exist; Highsun 31st and Frostmoot 5th don't.
    for (const d of ['Highsun 30th, 4A 610', 'Redfall 30th, 4A 610', 'Highsun 30th, 2A 300'])
      expect(cleanTextDate(cal, d)).toMatchObject({ kind: 'exact' });
    for (const d of ['Highsun 31st, 4A 610', 'Frostmoot 5th, 4A 610'])
      expect(cleanTextDate(cal, d)).toBeNull();
    // Kumikas 1st is a Hielyth in several years of each Age.
    const weekdayOf = (text: string) => {
      const d = cleanTextDate(cal, text)!;
      if (d.kind !== 'exact') throw new Error(text);
      const m = cal.calendar.engine.resolve(cal.toEngine(cal.dayRange(d.year, d.month, d.day).lo));
      return cal.definition.weekdays![cal.calendar.engine.weekdayIndex(m)!]!.name;
    };
    for (const year of [
      'AA 198810',
      'AA 5000',
      'AA 1',
      '1A 1',
      '1A 2',
      '1A 49999',
      '2A 2',
      '2A 74000',
      '3A 2',
      '3A 309',
      '4A 2',
      '4A 610',
      '5A 2',
      '5A 931',
    ])
      expect(weekdayOf(`Kumikas 1st, ${year}`), year).toBe('Hielyth');
    // The recurring facts still fall on their named days.
    const spec = (uid: string) =>
      JSON.parse(w.store.fact(uid).value_date!) as Parameters<typeof occurrences>[1];
    const span = { lo: cal.yearRange(126866).lo, hi: cal.yearRange(126868).hi };
    const days = (uid: string) =>
      occurrences(cal, spec(uid), span.lo, span.hi, 1000)!.map((p) => cal.dayAt(p));
    const yearly = days(rec.$r0!);
    expect(yearly).toHaveLength(3);
    for (const d of yearly) expect(d).toMatchObject({ month: 'ksq17gud', day: 3 });
    const monthly = days(rec.$r1!);
    expect(monthly).toHaveLength(3 * 21);
    for (const d of monthly) expect(d.day).toBe(2);
    const weekly = occurrences(cal, spec(rec.$r2!), span.lo, span.hi, 1000)!;
    expect(weekly).toHaveLength((3 * 768) / 8);
    for (const p of weekly)
      expect(cal.calendar.engine.weekdayIndex(cal.calendar.engine.resolve(cal.toEngine(p)))).toBe(2);
  });

  it('CAL-1 the pass keeps nothing if a check fails', () => {
    for (const [why, trigger] of [
      [
        /question\(s\) would have been opened/,
        `INSERT INTO questions (uid, wiki_id, kind, text, created_at) VALUES ('q_injected', NEW.wiki_id, 'open', 'injected', 0)`,
      ],
      [/the wiki’s present would read/, `UPDATE wikis SET present = '{"kind":"year","year":127000}'`],
    ] as const) {
      const w = liveWiki();
      const facts = withEvents(w);
      const state = () => ({
        version: w.wiki(WIKI).calendar_version,
        calendars: w.db.prepare('SELECT COUNT(*) AS n FROM calendars').get(),
        revisions: w.db.prepare('SELECT COUNT(*) AS n FROM revisions').get(),
        questions: questionCount(w),
        present: w.wiki(WIKI).present,
        positions: facts.map((f) => [w.store.fact(f).value_lo, w.store.fact(f).value_hi]),
      });
      const before = state();
      w.db.exec(`CREATE TEMP TRIGGER cal1_spoils AFTER INSERT ON calendars BEGIN ${trigger}; END`);
      expect(() => runUpgrades(w, [KUMIKAN_768_DAY_YEAR])).toThrow(why);
      expect(() => runUpgrades(w, [KUMIKAN_768_DAY_YEAR])).toThrow(/nothing was kept/);
      expect(state()).toEqual(before);
      expect(
        w.db.prepare('SELECT 1 FROM wiki_upgrades WHERE name = ?').get(KUMIKAN_YEAR_NAME),
      ).toBeUndefined();
      // At start (every other pass already had), the failure is logged and nothing of it is kept.
      for (const u of UPGRADES)
        if (u.name !== KUMIKAN_YEAR_NAME)
          w.db
            .prepare("INSERT INTO wiki_upgrades (name, applied_at, report) VALUES (?, 0, '{}')")
            .run(u.name);
      const warned: string[] = [];
      startupPasses(w, { info: () => {}, warn: (o, m) => warned.push(`${m}: ${JSON.stringify(o)}`) });
      expect(warned.join('\n')).toMatch(/an upgrade failed \(nothing of it was kept\).*kumikan-768-day-year/);
      expect(state()).toEqual(before);
    }
  });

  it('CAL-1 another calendar is left alone, and a second start does nothing', () => {
    const other = WikiService.open(':memory:');
    other.createWiki(WIKI, 'Elsewhere', {
      ...LIVE,
      months: (ARKONA_CALENDAR.months as { name: string }[]).map((m) =>
        m.name === 'Highsun' ? { ...m, name: 'Midsummer' } : m,
      ),
    });
    const v = other.wiki(WIKI).calendar_version;
    expect(runUpgrades(other, [KUMIKAN_768_DAY_YEAR])[0]!.counts).toMatchObject({
      wikis: 0,
      had: 0,
      other: 1,
    });
    expect(other.wiki(WIKI).calendar_version).toBe(v);
    const w = liveWiki();
    withEvents(w);
    expect(runUpgrades(w, [KUMIKAN_768_DAY_YEAR])[0]!.counts).toMatchObject({ wikis: 1 });
    const after = { version: w.wiki(WIKI).calendar_version, words: wordsInOrder(w) };
    expect(runUpgrades(w, [KUMIKAN_768_DAY_YEAR])).toEqual([]);
    // Run again as if never recorded: the calendar already has thirty days, so nothing changes.
    w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(KUMIKAN_YEAR_NAME);
    expect(runUpgrades(w, [KUMIKAN_768_DAY_YEAR])[0]!.counts).toMatchObject({
      wikis: 0,
      had: 1,
      recalculated: 0,
      counted: [],
      lookTotal: 0,
    });
    expect({ version: w.wiki(WIKI).calendar_version, words: wordsInOrder(w) }).toEqual(after);
  });

  it('CAL-1 the pass makes no page due and raises no finding', async () => {
    const w = liveWiki(7, { liveChecks: true });
    for (const [key, def] of Object.entries(IMPORT_TYPES)) w.defineType(WIKI, key, def, { approved: true });
    const facts = withEvents(w);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$c', type: 'character', name: 'Asha', firstLife: '$c1' },
      { op: 'set_fact', ref: '$t', subject: '$c1', property: 'title', value: { text: 'Warden' } },
      {
        op: 'set_fact',
        subject: '$c1',
        property: 'title',
        value: { text: 'Marshal' },
        start: read(w, 'Redfall 2nd, 4A 610'),
        end: read(w, 'Highsun 4th, 4A 612'),
      },
      {
        op: 'set_fact',
        ref: '$d',
        subject: '$c1',
        property: 'culture',
        value: { text: 'Ayullid' },
        status: 'deduction',
        sources: ['$t', facts[9]!],
      },
    ]).refs as Record<string, string>;
    // A finished page: an enrichment record for the character (as the inferred records hold one).
    w.db
      .prepare(
        `INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,
         author,recorded_at,workstream_id,outcome,note,revisions,inferred,inference)
         SELECT e.id,(SELECT max(application_seq) FROM revisions),e.type_key,v.checklist_version,v.fields_version,'mcp',0,NULL,
           'enriched','finished',?,1,'enriched'
         FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key WHERE e.uid=?`,
      )
      .run('[]', r.$c!);
    const index = dueIndex(w);
    const snapshot = async () => {
      await index.drain();
      return {
        due: w.db
          .prepare('SELECT entity_id, state, reasons, mask, priority FROM enrichment_due ORDER BY entity_id')
          .all(),
        pending: w.db.prepare('SELECT COUNT(*) AS n FROM enrichment_pending').get(),
        dirty: w.db.prepare('SELECT COUNT(*) AS n FROM enrichment_dirty').get(),
        findings: w.db.prepare('SELECT id, kind, state, text FROM findings ORDER BY id').all(),
        stale: w.db.prepare('SELECT COUNT(*) AS n FROM facts WHERE stale = 1').get(),
        deduction: w.store.fact(r.$d!).stale,
      };
    };
    const before = await snapshot();
    expect(before.deduction).toBe(0);
    expect(before.due.length).toBeGreaterThan(0);
    const counts = runUpgrades(w, [KUMIKAN_768_DAY_YEAR])[0]!.counts;
    expect(counts).toMatchObject({ wikis: 1, questions: 0 });
    // The calendar's revision is housekeeping, by `calendar`: never a page's edit.
    expect(
      w.db
        .prepare<[], { author: string; housekeeping: number }>(
          'SELECT author, housekeeping FROM revisions ORDER BY id DESC LIMIT 1',
        )
        .get(),
    ).toEqual({ author: 'calendar', housekeeping: 1 });
    expect(await snapshot()).toEqual(before);
    await index.rebuild();
    expect(await snapshot()).toEqual(before);
    await index.close();
  });
});

describe('CAL-1: the text that may now be wrong', () => {
  it('reads counts in digits, with or without a thousands separator, and in words', () => {
    expect(countsIn('a siege of 1,746 days, then 41 days, a 12-day march and six weeks')).toEqual([
      { n: 1746, unit: 'day' },
      { n: 41, unit: 'day' },
      { n: 12, unit: 'day' },
      { n: 6, unit: 'week' },
    ]);
    expect(countsIn('forty-one days; a hundred and twenty days; two thousand days; a week')).toEqual([
      { n: 41, unit: 'day' },
      { n: 120, unit: 'day' },
      { n: 2000, unit: 'day' },
      { n: 1, unit: 'week' },
    ]);
    expect(wordsNumber('seven hundred and sixteen')).toBe(716);
    expect(countsIn('Sundays, weekdays and holidays')).toEqual([]);
  });

  it('CAL-1 the list of text to check', () => {
    const w = liveWiki();
    const old = w.calendar(WIKI);
    w.setCalendar(WIKI, { ...old.definition, ageStarts: old.ageStarts, months: longer(old) });
    const now = w.calendar(WIKI);
    // Sarias 20th to Surion 10th crosses Highsun: 24 days before, 50 after.
    const weekday = (cal: WikiCalendar, text: string) => {
      const d = cleanTextDate(cal, text)!;
      if (d.kind !== 'exact') throw new Error(text);
      return cal.calendar.engine.weekdayIndex(
        cal.calendar.engine.resolve(cal.toEngine(cal.dayRange(d.year, d.month, d.day).lo)),
      );
    };
    expect(weekday(old, 'Surion 10th, 4A 610')).not.toBe(weekday(now, 'Surion 10th, 4A 610'));
    expect(weekday(old, 'Kumikas 3rd, 1A 1')).toBe(weekday(now, 'Kumikas 3rd, 1A 1'));
    const texts: Record<string, string> = {
      counted: 'From Sarias 20th, 4A 610 to Surion 10th, 4A 610, twenty-four days passed.',
      countedWeeks: 'The muster ran from Sarias 20th, 4A 610 to Surion 10th, 4A 610: 3 weeks.',
      weekday: 'On Hielyth, Surion 10th, 4A 610, the council met.',
      year: 'Her year has 716 days.',
      yearWeeks: 'Eighty-eight weeks make the Kumikan year.',
      look: 'On 3rd of Kumikas, 4A 610 the march began; it took twelve days.',
      lookWeeks: 'The fleet sailed on Azah 18th, 4A 1 and was a week at sea.',
      // Not listed: the same distance in both calendars, a short count, a count with no full date, a weekday that has
      // not changed, a count of months.
      sameDistance: 'Kumikas 3rd, 4A 610 and Kumikas 6th, 4A 610: three days apart.',
      short: 'Four days after Kumikas 3rd, 4A 610.',
      noDate: 'The 41-day siege of the Reed Ford.',
      unchanged: 'On Naelia, Kumikas 3rd, 1A 1, the first stone was laid.',
      months: 'Six months after Azah 18th, 4A 1.',
    };
    const lists: TextLists = { counted: [], weekday: [], year: [], look: [], lookTotal: 0 };
    const { re, weekdayNames: names } = textMatchers(old);
    for (const [uid, text] of Object.entries(texts)) sortText(uid, text, old, now, re, names, lists);
    expect(lists).toEqual({
      counted: ['counted', 'countedWeeks'],
      weekday: ['weekday'],
      year: ['year', 'yearWeeks'],
      look: ['look', 'lookWeeks'],
      lookTotal: 2,
    });
  });

  it('CAL-1 the pass lists passages and text facts by uid, never their words, at most 150 to look at', () => {
    const w = liveWiki();
    const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    const nth = (n: number) =>
      `${n}${n === 1 || n === 21 ? 'st' : n === 2 || n === 22 ? 'nd' : n === 3 || n === 23 ? 'rd' : 'th'}`;
    const look = Array.from(
      { length: LOOK_LIMIT + 3 },
      (_, i) => `On Azah ${nth((i % 30) + 1)}, 4A 610 they rode ${i + 5} days.`,
    );
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'place', name: 'The Reed Ford' },
      { op: 'create_entity', ref: '$c', type: 'character', name: 'Asha', firstLife: '$c1' },
      { op: 'create_document', ref: '$doc', entity: '$p', name: 'History' },
      {
        op: 'insert_block',
        ref: '$counted',
        document: '$doc',
        content: para('The siege ran from Sarias 20th, 4A 610 to Surion 10th, 4A 610: twenty-four days.'),
      },
      { op: 'insert_block', ref: '$quiet', document: '$doc', content: para('Nothing here counts days.') },
      ...look.map((text, i) => ({
        op: 'insert_block' as const,
        ref: `$l${i}`,
        document: '$doc',
        content: para(text),
      })),
      {
        op: 'set_fact',
        ref: '$year',
        subject: '$c1',
        property: 'title',
        value: { text: 'A year of 716 days.' },
      },
      {
        op: 'set_fact',
        ref: '$weekday',
        subject: '$c1',
        property: 'culture',
        value: { text: 'Founded on a Hielyth, Surion 10th, 4A 610.' },
      },
    ]).refs as Record<string, string>;
    const text = () => ({
      blocks: w.db.prepare('SELECT uid, text, content, version FROM blocks ORDER BY id').all(),
      facts: w.db.prepare('SELECT uid, value_text, version FROM facts ORDER BY id').all(),
    });
    const textBefore = text();
    const counts = runUpgrades(w, [KUMIKAN_768_DAY_YEAR])[0]!.counts;
    expect(counts).toMatchObject({
      wikis: 1,
      counted: [r.$counted],
      year: [r.$year],
      weekday: [r.$weekday],
      lookTotal: LOOK_LIMIT + 3,
    });
    expect(counts.look).toHaveLength(LOOK_LIMIT);
    expect(counts.look).toEqual(look.slice(0, LOOK_LIMIT).map((_, i) => r[`$l${i}`]));
    // Reading only: no text changed, and the report holds no words of it.
    expect(text()).toEqual(textBefore);
    expect(JSON.stringify(counts)).not.toMatch(/siege|Founded|year of|rode/);
  });
});
