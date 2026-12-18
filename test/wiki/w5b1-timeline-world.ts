/**
 * W5b.1 (ADR 0140): a small world for the timeline's tests, on top of the reader's (test/wiki/reader-world.ts), with
 * every kind of date a lane draws and the lanes the brief names:
 *
 * - Kael Dorn, a person with two lives: the first born 5A 800, dead 5A 850 and back 5A 851 (a death that ended), dead
 *   for good 5A 870; the second born 5A 880. Kael holds the office of Warden of Red Ford 5A 820 – 5A 860 and the title
 *   “Lord of the Ford” from 5A 822 with no end; resides in Ashar City from “unknown (by 5A 830)”; is Human (lifelong,
 *   undated) and has an undated culture (listed, not placed).
 * - Red Ford Keep, a fortress (a type with a garrison and a festival) controlled by the Kingdom of Ashar 5A 880 – 5A 905, then by the Salahad Republic from 5A 905.
 * - Events with each kind of date, all with Kael: a day (the Founding of the Ward, Azah 16th, 5A 821), a month, a year,
 *   an approximate one (c. 5A 840 ± 5 years), a bounded one (between 5A 841 and 5A 845), a span (the Siege of the Ford,
 *   5A 846 – 5A 848), a relative one (after the siege), one with an unknown date, and one with two contested dates.
 * - A festival kept every year on Azah 16th from 5A 900, and the keep's garrison (a number) of 300 at 5A 890.
 */
import { textDate } from '../../src/wiki/written-dates.js';
import type { DateSpec, DatePoint } from '../../src/wiki/dates.js';
import type { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';

export interface TimelineWorld extends ReaderWorld {
  readonly kael: string;
  readonly kael1: string;
  readonly kael2: string;
  readonly keep: string;
  readonly republic: string;
  readonly warden: string;
  readonly founding: string;
  readonly monthEvent: string;
  readonly yearEvent: string;
  readonly approx: string;
  readonly bounded: string;
  readonly siege: string;
  readonly after: string;
  readonly undated: string;
  readonly contested: string;
  readonly festival: string;
}

export function buildTimelineWorld(svc: WikiService, slug: string): TimelineWorld {
  return addTimelineWorld(svc, slug, buildReaderWorld(svc, slug, { create: false }));
}

/** The timeline's additions on top of a reader world already written (the browser tests add them to theirs). */
export function addTimelineWorld(svc: WikiService, slug: string, base: ReaderWorld): TimelineWorld {
  const cal = svc.calendar(slug);
  const d = (text: string): DateSpec => {
    const r = textDate(cal, text);
    if ('why' in r) throw new Error(r.why);
    return r.date;
  };
  const y = (text: string) => (d(text) as DatePoint & { year: number }).year;
  const author = { author: 'importer' };
  // A fortress: a place with a garrison (a number) and a festival (a recurring date).
  svc.defineType(
    slug,
    'fortress',
    {
      label: 'Fortress',
      fields: [
        { key: 'controlled_by', label: 'Under the effective control of', value: 'entity' },
        { key: 'garrison', label: 'Garrison', value: 'number' },
        { key: 'festival', label: 'Festival', value: 'recurring' },
      ],
    },
    { approved: true },
  );
  const r = svc.edit(slug, author, [
    { op: 'create_entity', ref: '$k', type: 'character', name: 'Kael Dorn', firstLife: '$k1' },
    { op: 'create_entity', ref: '$k2', type: 'incarnation', person: '$k', name: 'Kael the Returned' },
    { op: 'set_fact', subject: '$k1', property: 'born', value: { date: d('5A 800') } },
    { op: 'set_fact', subject: '$k1', property: 'died', value: { date: d('5A 850') }, end: d('5A 851') },
    { op: 'set_fact', subject: '$k1', property: 'died', value: { date: d('5A 870') } },
    { op: 'set_fact', subject: '$k2', property: 'born', value: { date: d('5A 880') } },
    { op: 'set_fact', subject: '$k1', property: 'species', value: { text: 'Human' } },
    { op: 'set_fact', subject: '$k1', property: 'culture', value: { text: 'Ashari' } },
    { op: 'create_entity', ref: '$warden', type: 'office', name: 'Warden of Red Ford' },
    { op: 'link', from: '$k1', property: 'office', to: '$warden', start: d('5A 820'), end: d('5A 860') },
    {
      op: 'set_fact',
      subject: '$k1',
      property: 'title',
      value: { text: 'Lord of the Ford' },
      start: d('5A 822'),
    },
    {
      op: 'link',
      from: '$k1',
      property: 'residence',
      to: base.city,
      start: { kind: 'unknown', by: d('5A 830') as DatePoint },
    },
    { op: 'create_entity', ref: '$keep', type: 'fortress', name: 'Red Ford Keep' },
    { op: 'create_entity', ref: '$rep', type: 'polity', name: 'Salahad Republic' },
    {
      op: 'link',
      from: '$keep',
      property: 'controlled_by',
      to: base.ashar,
      start: d('5A 880'),
      end: d('5A 905'),
    },
    { op: 'link', from: '$keep', property: 'controlled_by', to: '$rep', start: d('5A 905') },
    { op: 'set_fact', subject: '$keep', property: 'garrison', value: { number: 300 }, start: d('5A 890') },
    {
      op: 'set_fact',
      subject: '$keep',
      property: 'festival',
      value: { recurring: { every: 'year', month: 'jan', day: 16 } },
      start: d('5A 900'),
    },
    // Events, one of each kind of date.
    { op: 'create_entity', ref: '$e1', type: 'event', name: 'Founding of the Ward' },
    { op: 'set_fact', subject: '$e1', property: 'date', value: { date: d('Isar 3rd, 5A 821') } },
    { op: 'link', from: '$e1', property: 'participant', to: '$k1', role: 'founder' },
    { op: 'create_entity', ref: '$e2', type: 'event', name: 'Muster of Isar' },
    { op: 'set_fact', subject: '$e2', property: 'date', value: { date: d('Isar 5A 825') } },
    { op: 'link', from: '$e2', property: 'participant', to: '$k1' },
    { op: 'create_entity', ref: '$e3', type: 'event', name: 'Year of the Flood' },
    { op: 'set_fact', subject: '$e3', property: 'date', value: { date: d('5A 830') } },
    { op: 'link', from: '$e3', property: 'participant', to: '$k1' },
    { op: 'create_entity', ref: '$e4', type: 'event', name: 'The Long Ride' },
    {
      op: 'set_fact',
      subject: '$e4',
      property: 'date',
      value: { date: { kind: 'approximate', year: y('5A 840'), tolerance: { amount: 5, unit: 'years' } } },
    },
    { op: 'link', from: '$e4', property: 'participant', to: '$k1' },
    { op: 'create_entity', ref: '$e5', type: 'event', name: 'The Quiet Treaty' },
    {
      op: 'set_fact',
      subject: '$e5',
      property: 'date',
      value: { date: { kind: 'bounded', from: d('5A 841') as DatePoint, to: d('5A 845') as DatePoint } },
    },
    { op: 'link', from: '$e5', property: 'participant', to: '$k1' },
    { op: 'create_entity', ref: '$e6', type: 'event', name: 'Siege of the Ford' },
    { op: 'set_fact', subject: '$e6', property: 'date', value: { date: d('5A 846 - 5A 848') } },
    {
      op: 'set_fact',
      subject: '$e6',
      property: 'participant',
      value: { entity: '$k1' },
      role: 'defender',
      side: { text: 'the Ward' },
    },
    {
      op: 'set_fact',
      subject: '$e6',
      property: 'participant',
      value: { entity: base.tarek },
      role: 'besieger',
      side: { text: 'Voss' },
    },
    { op: 'create_entity', ref: '$e7', type: 'event', name: 'The Reckoning' },
    {
      op: 'set_fact',
      subject: '$e7',
      property: 'date',
      value: { date: { kind: 'relative', after: ['$e6'] } },
    },
    { op: 'link', from: '$e7', property: 'participant', to: '$k1' },
    { op: 'create_entity', ref: '$e8', type: 'event', name: 'A Night Unremembered' },
    { op: 'link', from: '$e8', property: 'participant', to: '$k1' },
    { op: 'create_entity', ref: '$e9', type: 'event', name: 'The Disputed Duel' },
    { op: 'set_fact', ref: '$d9a', subject: '$e9', property: 'date', value: { date: d('5A 852') } },
    { op: 'set_fact', ref: '$d9b', subject: '$e9', property: 'date', value: { date: d('5A 853') } },
    {
      op: 'open_contest',
      subject: '$e9',
      property: 'date',
      description: 'The chronicles disagree on the year.',
      facts: ['$d9a', '$d9b'],
    },
    { op: 'link', from: '$e9', property: 'participant', to: '$k1' },
  ]).refs;
  return {
    ...base,
    kael: r.$k!,
    kael1: r.$k1!,
    kael2: r.$k2!,
    keep: r.$keep!,
    republic: r.$rep!,
    warden: r.$warden!,
    founding: r.$e1!,
    monthEvent: r.$e2!,
    yearEvent: r.$e3!,
    approx: r.$e4!,
    bounded: r.$e5!,
    siege: r.$e6!,
    after: r.$e7!,
    undated: r.$e8!,
    contested: r.$e9!,
    festival: r.$keep!,
  };
}
