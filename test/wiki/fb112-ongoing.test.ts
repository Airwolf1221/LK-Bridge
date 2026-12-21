import { call, toolsOf } from './w5a-tools.js';
import { expect, it } from 'vitest';
import { dateSpecSchema, spanBounds, describeDate, rangeOf, WikiCalendar } from '../../src/wiki/dates.js';
import { judgeEventDate } from '../../src/wiki/asof.js';
import { writtenDateSpec } from '../../src/wiki/written-dates.js';
import { formDate, readDateInput } from '../../src/wiki/owner-facts.js';
import { readDate } from '../../src/wiki/reader.js';
import { timelineView } from '../../src/wiki/timeline.js';
import { freshWiki, WIKI, ARKONA_CALENDAR } from './helpers.js';

const cal = new WikiCalendar(1, ARKONA_CALENDAR);
const from = { kind: 'month', year: 1250918, month: 'jan' } as const;
const confirmedThrough = { kind: 'exact', year: 1250918, month: 'feb', day: 3 } as const;
const spec = { kind: 'ongoing', from, confirmedThrough } as const;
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
