import { call, toolsOf } from './w5a-tools.js';
import { expect, it } from 'vitest';
import { dateSpecSchema, spanBounds, describeDate, rangeOf, WikiCalendar } from '../../src/wiki/dates.js';
import { judgeEventDate } from '../../src/wiki/asof.js';
import { writtenDateSpec } from '../../src/wiki/written-dates.js';
import { formDate, readDateInput } from '../../src/wiki/owner-facts.js';
import { readDate } from '../../src/wiki/reader.js';
import { timelineScale, timelineView } from '../../src/wiki/timeline.js';
import { freshWiki, WIKI, ARKONA_CALENDAR } from './helpers.js';

const cal = new WikiCalendar(1, ARKONA_CALENDAR);
const from = { kind: 'month', year: 1250918, month: 'jan' } as const;
const confirmedThrough = { kind: 'exact', year: 1250918, month: 'feb', day: 3 } as const;
const spec = { kind: 'ongoing', from: { ...from, age: 'twjv1s1u' }, confirmedThrough } as const;
const none = () => null;

it('FB-112 retains the start and the last confirmation of an ongoing duration', () => {
  const d = dateSpecSchema.parse(spec);
  const words = describeDate(cal, d, () => '');
  expect(words).toBe('ongoing from Kumikas 4A 611, confirmed through Isar 3rd, 4A 611');
  expect(writtenDateSpec(cal, words)).toEqual({ date: spec });
  const whole = rangeOf(cal, d, none);
  const last = rangeOf(cal, confirmedThrough, none);
  expect(whole).toEqual({ lo: rangeOf(cal, from, none).lo, hi: last.hi });
  expect(judgeEventDate(cal, d, whole, last)).toBe('true');
  expect(judgeEventDate(cal, d, whole, { lo: last.hi, hi: last.hi + 1 })).toBe('false');
  expect(dateSpecSchema.safeParse({ ...spec, to: confirmedThrough }).success).toBe(false);
  expect(dateSpecSchema.safeParse({ kind: 'ongoing', from }).success).toBe(false);
  expect(() =>
    rangeOf(cal, dateSpecSchema.parse({ ...spec, from: confirmedThrough, confirmedThrough: from }), none),
  ).toThrow(/before/);
});

it('retains the part of a month or year in the written Age, across the mid-month change', () => {
  for (const last of ['4A 1', 'Azah 4A 1']) {
    const words = 'ongoing from Azah 17th, 3A 310, confirmed through ' + last;
    const read = writtenDateSpec(cal, words);
    expect(read).toMatchObject({
      date: {
        kind: 'ongoing',
        confirmedThrough: { age: 'twjv1s1u', kind: last === '4A 1' ? 'year' : 'month' },
      },
    });
    if (!('date' in read) || read.date.kind !== 'ongoing') throw new Error('missing duration');
    expect(describeDate(cal, read.date, () => '')).toBe(words);
    const bounds = spanBounds(cal, read.date);
    expect(bounds.through.lo).toBe(bounds.start.hi);
    expect(bounds.through.hi).toBe(rangeOf(cal, read.date.confirmedThrough, none).hi);
  }
});

it('keeps confirmation in the revision, why response and timeline only while there is evidence', () => {
  const svc = freshWiki();
  const refs = svc.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$e', type: 'event', name: 'Survey of the Lagoon' },
    { op: 'create_entity', ref: '$c', type: 'character', name: 'River Guide', firstLife: '$life' },
    { op: 'set_fact', ref: '$d', subject: '$e', property: 'date', value: { date: spec } },
    { op: 'set_fact', subject: '$e', property: 'participant', value: { entity: '$c' } },
  ]).refs;
  const words = describeDate(cal, spec, () => '');
  expect(svc.why(refs.$d!).fact.value).toEqual({ date: spec, text: words });
  const form = formDate(svc, WIKI, spec);
  expect(readDateInput(svc, WIKI, form.input)).toEqual({ date: spec, words });
  const c = svc.calendar(WIKI);
  const last = rangeOf(c, confirmedThrough, none);
  const later = { ...confirmedThrough, day: 4 };
  expect(svc.asOf(WIKI, refs.$c!, confirmedThrough).events).toMatchObject([
    { uid: refs.$e, date: words, truth: 'true' },
  ]);
  expect(svc.asOf(WIKI, refs.$c!, later).events).toEqual([]);
  const marks = (lo: number, hi: number) =>
    timelineView(svc, WIKI, {
      lanes: [{ kind: 'all' }],
      lo,
      hi,
      list: true,
      asOf: readDate(svc, WIKI, '4A 611'),
    }).lanes.flatMap((l) => l.rows.flatMap((r) => r.marks));
  expect(marks(last.lo, last.hi)).toMatchObject([
    { date: words, precision: 'ongoing duration', shape: { kind: 'span', open: 'unknown', to: last } },
  ]);
  expect(marks(last.hi, last.hi + c.perDay)).toEqual([]);
  for (const property of ['born', 'died'])
    expect(() =>
      svc.edit(WIKI, { author: 'owner' }, [
        { op: 'set_fact', subject: refs.$life!, property, value: { date: spec } },
      ]),
    ).toThrow(/moment/);
  expect(writtenDateSpec(c, 'unknown after Isar 3rd, 4A 611')).toEqual({
    date: { kind: 'unknown', after: confirmedThrough },
  });
  expect(writtenDateSpec(c, 'between Kumikas 4A 611 and Isar 3rd, 4A 611')).toEqual({
    date: { kind: 'bounded', from, to: confirmedThrough },
  });
});

it('FB-112 accepts the written duration in wiki_set_facts and rejects a reversed confirmation', async () => {
  const svc = freshWiki();
  const tools = toolsOf(svc);
  const entity = 'Southern Gauge Survey';
  svc.edit(WIKI, { author: 'owner' }, [{ op: 'create_entity', type: 'event', name: entity }]);
  const write = (date: string) =>
    call(tools, 'wiki_set_facts', { entity, facts: [{ property: 'date', value: { date } }] });
  const bad = await write('ongoing from Isar 4th, 4A 611, confirmed through Isar 3rd, 4A 611');
  expect(bad.isError).toBe(true);
  expect(bad.text).toMatch(/before the start/);
  const ok = await write('ongoing from Kumikas 4A 611, confirmed through Isar 3rd, 4A 611');
  expect(ok.isError, ok.text).toBe(false);
  const read = await call(tools, 'wiki_entity', { entity, asOf: '4A 611' });
  expect(read.isError, read.text).toBe(false);
  expect(read.text).toContain('ongoing from Kumikas 4A 611, confirmed through Isar 3rd, 4A 611');
});

it('reads a fully written closed month-to-day span at the precision of each endpoint', () => {
  const r = writtenDateSpec(cal, 'Kumikas 4A 611 - Isar 3rd, 4A 611');
  expect(r).toEqual({ date: { kind: 'span', from, to: confirmedThrough } });
  expect(writtenDateSpec(cal, 'Surion 17th - 27th, 5A 910')).toMatchObject({
    date: { kind: 'span', from: { day: 17 }, to: { day: 27 } },
  });
  expect(writtenDateSpec(cal, 'Isar 3rd, 4A 611 - Kumikas 4A 611')).toMatchObject({
    why: 'A span’s end is before its start.',
  });
});

it('excludes an unplaceable confirmation from participant queries and restores it with the calendar', () => {
  const svc = freshWiki();
  const day = { ...confirmedThrough, day: 40, hour: 14, minute: 3, second: 7 };
  const date = { ...spec, confirmedThrough: day };
  const { refs } = svc.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$e', type: 'event', name: 'Coastal Survey' },
    { op: 'create_entity', ref: '$c', type: 'character', name: 'Survey Witness' },
    { op: 'set_fact', ref: '$d', subject: '$e', property: 'date', value: { date } },
    { op: 'set_fact', subject: '$e', property: 'participant', value: { entity: '$c' } },
  ]);
  const shorter = structuredClone(ARKONA_CALENDAR) as { months: { id: string; length: number }[] };
  shorter.months.find((m) => m.id === 'feb')!.length = 30;
  expect(svc.setCalendar(WIKI, shorter, 'shorten Isar').questions).toHaveLength(1);
  const later = { ...confirmedThrough, year: day.year + 5 };
  expect(svc.asOf(WIKI, refs.$c!, later).events).toEqual([]);
  expect(svc.store.fact(refs.$d!)).toMatchObject({ value_lo: null, value_hi: null });
  const input = formDate(svc, WIKI, date).input;
  if (input.kind !== 'ongoing') throw new Error('missing duration');
  expect(input.confirmedThrough).toBe('Isar 40th, 4A 611, 14:03:07 (not in this calendar)');
  expect(svc.why(refs.$d!).fact.value).toEqual({
    date,
    text: 'ongoing from Kumikas 4A 611, confirmed through ' + input.confirmedThrough,
  });
  svc.setCalendar(WIKI, ARKONA_CALENDAR, 'restore Isar');
  expect(svc.openQuestions(WIKI).filter((q) => q.kind === 'calendar_date')).toEqual([]);
  expect(svc.asOf(WIKI, refs.$c!, day).events.map((e) => e.uid)).toEqual([refs.$e]);
  expect(svc.asOf(WIKI, refs.$c!, later).events).toEqual([]);
});

it('clips the last partial month and day to the final supported minute', () => {
  const c = freshWiki().calendar(WIKI);
  const max = c.calendar.engine.maxMinute;
  const hi = c.fromEngine(max + 1);
  const day = c.dayAt(hi - 1);
  for (const text of ['Surion 5A 931', 'Surion 17th, 5A 931', 'Surion 17th, 5A 931, 00:00:59']) {
    const read = writtenDateSpec(c, 'ongoing from 5A 930, confirmed through ' + text);
    if (!('date' in read)) throw new Error(read.why);
    expect(rangeOf(c, read.date, none).hi).toBe(hi);
  }
  for (const text of ['Surion 17th, 5A 931, 00:01', 'Surion 17th, 5A 931, 01:00'])
    expect(writtenDateSpec(c, 'ongoing from 5A 930, confirmed through ' + text)).toHaveProperty('why');
  expect(() => rangeOf(c, { ...spec, confirmedThrough: { ...day, day: 18 } }, none)).toThrow(/outside/);
  const mixed = writtenDateSpec(c, 'Surion 1st, 5A 931 - Surion 5A 931');
  if (!('date' in mixed)) throw new Error(mixed.why);
  expect(rangeOf(c, mixed.date, none).hi).toBe(hi);
});

it('reindexes a stored month when a calendar correction ends partway through it', () => {
  const svc = freshWiki();
  const c = svc.calendar(WIKI);
  const last = c.dayAt(c.fromEngine(c.calendar.engine.maxMinute));
  const month = { kind: 'month', year: last.year - 1, month: last.month } as const;
  const date = { ...spec, confirmedThrough: month };
  const { refs } = svc.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$e', type: 'event', name: 'Winter Survey' },
    { op: 'set_fact', ref: '$d', subject: '$e', property: 'date', value: { date } },
  ]);
  const limit = c.toEngine(c.dayRange(month.year, month.month, last.day).lo);
  const hi = c.fromEngine(limit + 1);
  expect(svc.store.fact(refs.$d!).value_hi).toBeGreaterThan(hi);
  expect(
    svc.setCalendar(
      WIKI,
      { ...ARKONA_CALENDAR, maxMinutes: limit },
      'end the calendar within the confirmation month',
    ).questions,
  ).toEqual([]);
  expect(svc.store.fact(refs.$d!).value_hi).toBe(hi);
  const maximum = svc.db
    .prepare<[number], { max_pos: number }>('SELECT max_pos FROM timeline_maxima WHERE wiki_id = ?')
    .get(svc.wiki(WIKI).id);
  expect(maximum?.max_pos).toBe(hi);
  expect(timelineScale(svc, WIKI).info.end).toBe(hi);
});

it('FB-112 keeps a closed span readable when a calendar correction removes both endpoints', () => {
  const svc = freshWiki();
  const c = svc.calendar(WIKI);
  const words = 'Surion 1st, 5A 931 – Surion 5A 931';
  const read = writtenDateSpec(c, words);
  if (!('date' in read) || read.date.kind !== 'span') throw new Error('expected a closed span');
  const { refs } = svc.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$e', type: 'event', name: 'Shore Survey' },
    { op: 'set_fact', ref: '$d', subject: '$e', property: 'date', value: { date: read.date } },
  ]);
  const limit = c.toEngine(rangeOf(c, read.date.from, none).lo) - 1;
  expect(
    svc.setCalendar(WIKI, { ...ARKONA_CALENDAR, maxMinutes: limit }, 'move the cutoff before Surion')
      .questions,
  ).toHaveLength(1);
  const expected = 'Surion 1st, 5A 931 (not in this calendar) – Surion 5A 931 (not in this calendar)';
  expect(svc.why(refs.$d!).fact.value).toEqual({ date: read.date, text: expected });
  const form = formDate(svc, WIKI, read.date);
  expect(form.words).toBe(expected);
  expect(form.input).toEqual({
    kind: 'span',
    from: 'Surion 1st, 5A 931 (not in this calendar)',
    to: 'Surion 5A 931 (not in this calendar)',
  });
  svc.setCalendar(WIKI, ARKONA_CALENDAR, 'restore Surion');
  expect(svc.why(refs.$d!).fact.value).toEqual({ date: read.date, text: words });
  expect(readDateInput(svc, WIKI, formDate(svc, WIKI, read.date).input).date).toEqual(read.date);
});

it.each(['month', 'year'] as const)(
  'FB-112 retains an explicit Age through an unsplit %s and editor round trip',
  (precision) => {
    const svc = freshWiki();
    const c = svc.calendar(WIKI);
    const age = 'twjv1s1u';
    const starts = c.ageStarts;
    const text =
      'ongoing from Isar 3A 309, confirmed through ' + (precision === 'month' ? 'Azah 4A 1' : '4A 1');
    const r = writtenDateSpec(c, text);
    if (!('date' in r) || r.date.kind !== 'ongoing') throw new Error('expected an ongoing duration');
    expect(r.date.confirmedThrough).toMatchObject({ kind: precision, age });
    const { refs } = svc.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', type: 'event', ref: '$e', name: 'Boundary Survey' },
      { op: 'set_fact', subject: '$e', ref: '$d', property: 'date', value: { date: r.date } },
    ]);
    const original = rangeOf(c, r.date, none);
    svc.setCalendar(
      WIKI,
      {
        ...ARKONA_CALENDAR,
        ageStarts: {
          ...starts,
          [age]: {
            ...starts[age]!,
            month: precision === 'month' ? starts[age]!.month : c.definition.months[0]!.id,
            day: 1,
          },
        },
      },
      'start the Age on the first day of the named period',
    );
    const form = formDate(svc, WIKI, r.date);
    expect(form.words).toBe(text);
    const edited = readDateInput(svc, WIKI, form.input);
    expect(edited.date).toEqual(r.date);
    svc.edit(WIKI, { author: 'owner' }, [{ op: 'set_fact', fact: refs.$d!, value: { date: edited.date } }]);
    expect(writtenDateSpec(svc.calendar(WIKI), form.words)).toEqual({ date: r.date });
    svc.setCalendar(WIKI, { ...ARKONA_CALENDAR, ageStarts: starts }, 'restore the original Age start');
    expect(rangeOf(svc.calendar(WIKI), edited.date, none)).toEqual(original);
    expect(svc.store.fact(refs.$d!)).toMatchObject({
      value_lo: original.lo,
      value_hi: original.hi,
      date_problem: null,
    });
    expect(svc.why(refs.$d!).fact.value).toEqual({ date: r.date, text });
  },
);

it('FB-112 round-trips previously unqualified KCY years and months without introducing an Age', () => {
  const svc = freshWiki();
  for (const start of [from, { kind: 'year', year: from.year } as const]) {
    const date = { ...spec, from: start };
    const form = formDate(svc, WIKI, date);
    expect(form.words).toContain('KCY ' + from.year);
    expect(readDateInput(svc, WIKI, form.input).date).toEqual(date);
    expect(writtenDateSpec(svc.calendar(WIKI), form.words)).toEqual({ date });
  }
});

it.each(['year', 'month'] as const)(
  'FB-112 distinguishes an Age abbreviated KCY from an absolute %s',
  (kind) => {
    const svc = freshWiki();
    const def = structuredClone(ARKONA_CALENDAR) as { positiveEras: { id: string; abbr: string }[] };
    const fourth = 'twjv1s1u';
    def.positiveEras.find((e) => e.id === fourth)!.abbr = 'KCY';
    svc.setCalendar(WIKI, def, 'rename the Fourth Age abbreviation');
    const c = svc.calendar(WIKI);
    const words = kind === 'year' ? 'KCY 611' : 'Isar KCY 611';
    const parsed = c.calendar.parser.parse(words);
    expect(parsed.writtenAge).toBe(fourth);
    const point = kind === 'year' ? { kind, year: 1250918 } : { kind, year: 1250918, month: 'feb' };
    for (const endpoint of [{ ...point, age: fourth }, point]) {
      const date = { kind: 'ongoing' as const, from: endpoint, confirmedThrough };
      const form = formDate(svc, WIKI, date);
      if (form.input.kind !== 'ongoing') throw new Error('missing duration');
      if ('age' in endpoint) expect(form.input.from).toBe(words);
      else expect(form.input.from).toBe(words.replace('KCY 611', 'KCY=1250918'));
      expect(readDateInput(svc, WIKI, form.input).date).toEqual(date);
      expect(writtenDateSpec(c, form.words)).toEqual({ date });
    }
    expect(
      writtenDateSpec(
        c,
        'ongoing from ' + words.replace('611', '1250918') + ', confirmed through Isar 3rd, KCY 611',
      ),
    ).toHaveProperty('why');
  },
);

it('FB-112 reports the absolute year of an unplaceable timed endpoint in a split Age year', () => {
  const svc = freshWiki();
  const c = svc.calendar(WIKI);
  const words = 'ongoing from Isar 3A 309, confirmed through Azah 20th, 4A 1, 14:03:07';
  const r = writtenDateSpec(c, words);
  if (!('date' in r) || r.date.kind !== 'ongoing') throw new Error('missing duration');
  const saved = r.date;
  const { refs } = svc.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$e', type: 'event', name: 'Tidal Survey' },
    { op: 'set_fact', subject: '$e', ref: '$d', property: 'date', value: { date: saved } },
  ]);
  const def = structuredClone(ARKONA_CALENDAR) as { months: { name: string; length: number }[] };
  def.months.find((m) => m.name === 'Azah')!.length = 19;
  expect(svc.setCalendar(WIKI, def, 'shorten Azah to nineteen days').questions).toHaveLength(1);
  const historical = 'Azah 20th, KCY ' + saved.confirmedThrough.year + ', 14:03:07 (not in this calendar)';
  expect(formDate(svc, WIKI, saved).input).toMatchObject({ kind: 'ongoing', confirmedThrough: historical });
  expect(svc.why(refs.$d!).fact.value).toEqual({
    date: saved,
    text: 'ongoing from Isar 3A 309, confirmed through ' + historical,
  });
  svc.setCalendar(WIKI, ARKONA_CALENDAR, 'restore Azah');
  expect(svc.openQuestions(WIKI).filter((q) => q.kind === 'calendar_date')).toEqual([]);
  expect(svc.why(refs.$d!).fact.value).toEqual({ date: saved, text: words });
  expect(readDateInput(svc, WIKI, formDate(svc, WIKI, saved).input).date).toEqual(saved);
});
