/**
 * v3 F14.2 (ADR 0084 amendment 2): the pure parts. The structural reader's new forms (C1: ranges joined by `to`,
 * `until` or `through`; C3: a decade; B1: an abbreviated range end, and a range that still ends before it starts), the
 * event-word comparison's margin on each side (A1), and `planProseFix`'s refusal to write into a table (D1).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createCalendar,
  readDateShape,
  readDateShapeWhy,
  rewriteShape,
  RANGE_REVERSED,
} from '../../src/calendar/index.js';
import {
  contentWords,
  eventScore,
  eventVerdict,
  EVENT_WORDS_MARGIN,
  shortEvent,
  stem,
  WordWeights,
} from '../../src/chronology/event-words.js';
import { planProseFix, type LiveProsePage, type ProseFixFinding } from '../../src/chronology/prose-fix.js';
import type { ProjectDeps } from '../../src/mcp/tools/shape.js';

const ORACLE = JSON.parse(
  readFileSync(new URL('../fixtures/calendar/oracle.json', import.meta.url), 'utf8'),
) as { calendar: Record<string, unknown> };
const cal = createCalendar(ORACLE.calendar);
const month = (name: string) => cal.engine.definition.months.findIndex((m) => m.name === name);

describe('C1: ranges joined by “to”, “until” or “through” read as the dash forms do', () => {
  const cases: [string, [string, number, number], [string, number, number]][] = [
    ['Azah 23rd to Malakh 28th, 4A 182', ['Azah', 23, 182], ['Malakh', 28, 182]],
    ['Attina 35th to Attina 40th, 4A 80', ['Attina', 35, 80], ['Attina', 40, 80]],
    ['Azaakh 5th to Pahan 18th, 4A 645', ['Azaakh', 5, 645], ['Pahan', 18, 645]],
    ['Camue 33rd to Kusha 17th, 4A 5', ['Camue', 33, 5], ['Kusha', 17, 5]],
    ['Jehet 11th to Jehet 18th, 4A 424', ['Jehet', 11, 424], ['Jehet', 18, 424]],
    ['Isar 5th, 4A 80 through Kumikas 3rd, 4A 81', ['Isar', 5, 80], ['Kumikas', 3, 81]],
    ['Kumikas 3rd until Isar 5th, 4A 81', ['Kumikas', 3, 81], ['Isar', 5, 81]],
  ];
  for (const [text, a, b] of cases)
    it(`reads “${text}” with its start and its end`, () => {
      const s = readDateShape(cal.parser, `${text}, the chronicle says.`)!;
      expect(s.text).toBe(text);
      expect(s.precision).toBe('day');
      expect(s.start).toMatchObject({ era: '4A', year: a[2], month: month(a[0]), day: a[1] });
      expect(s.end).toMatchObject({ era: '4A', year: b[2], month: month(b[0]), day: b[1] });
      // The engine reads the canonical text (the dash form): the same two days.
      const dash = readDateShape(cal.parser, s.canonical!)!;
      expect(dash.start).toEqual(s.start);
      expect(dash.end).toEqual(s.end);
      expect(() => cal.parser.parse(s.canonical!)).not.toThrow();
    });
  it('a bare second year joined by a word too (`4A 640 to 645`); “to” before a word is no range', () => {
    expect(readDateShape(cal.parser, '4A 640 to 645 the walls stood')!.end).toMatchObject({ year: 645 });
    const s = readDateShape(cal.parser, 'Camue 3rd, 4A 400 to the river')!;
    expect(s.text).toBe('Camue 3rd, 4A 400');
    expect(s.end).toBeNull();
  });
  it('a rewrite keeps the word', () => {
    const s = readDateShape(cal.parser, 'Jehet 11th to Jehet 18th, 4A 424')!;
    expect(
      rewriteShape(cal.parser, s, { start: { ...s.start, year: 300 }, end: { ...s.end!, year: 300 } }),
    ).toBe('Jehet 11th to Jehet 18th, 4A 300');
  });
});

describe('C3: a decade is a year range', () => {
  it('`4A 130s` is 4A 130 to 4A 139 at year precision, its form a decade', () => {
    const s = readDateShape(cal.parser, '4A 130s, when the archive grew')!;
    expect(s.text).toBe('4A 130s');
    expect(s.form).toBe('decade');
    expect(s.precision).toBe('year');
    expect(s.start).toMatchObject({ era: '4A', year: 130, month: null });
    expect(s.end).toMatchObject({ era: '4A', year: 139, month: null });
    expect(s.canonical).toBe('4A 130–139');
  });
  it('moves as a decade only (its start a multiple of ten); a year ending in 00 is not guessed', () => {
    const s = readDateShape(cal.parser, '2A 9,410s')!;
    expect(
      rewriteShape(cal.parser, s, { start: { ...s.start, year: 820 }, end: { ...s.end!, year: 829 } }),
    ).toBe('2A 820s');
    expect(
      rewriteShape(cal.parser, s, { start: { ...s.start, year: 825 }, end: { ...s.end!, year: 834 } }),
    ).toBeNull();
    expect(readDateShape(cal.parser, '4A 600s')).toBeNull();
    expect(readDateShapeWhy(cal.parser, '4A 600s')).toMatchObject({ text: '4A 600s' });
  });
});

describe('B1: an abbreviated range end shares the start’s leading digits', () => {
  const ends: [string, number, number][] = [
    ['2A 74,488–493', 74_488, 74_493],
    ['2A 74,552-570', 74_552, 74_570],
    ['2A 74,776-789', 74_776, 74_789],
    ['2A 74,812-840', 74_812, 74_840],
    ['2A 1,239–45', 1239, 1245],
    ['2A 74488–4,493', 74_488, 74_493],
  ];
  for (const [text, a, b] of ends)
    it(`reads “${text}” as ${a} to ${b}`, () => {
      const s = readDateShape(cal.parser, `${text}.`)!;
      expect(s.text).toBe(text);
      expect(s.abbreviated).toBe(true);
      expect(s.start.year).toBe(a);
      expect(s.end!.year).toBe(b);
      expect(() =>
        cal.parser.parse(s.canonical!.replace(/[–-](\d[\d,]*)$/u, ` - ${text.slice(0, 3)}$1`)),
      ).not.toThrow();
    });
  it('an end with as many digits is read as written (`4A 640–645`: not abbreviated)', () => {
    const s = readDateShape(cal.parser, '4A 640–645')!;
    expect(s.abbreviated).toBeUndefined();
    expect(s.end!.year).toBe(645);
  });
  it('a range that still ends before it starts is unreadable, and says so', () => {
    expect(readDateShape(cal.parser, '4A 645–640')).toBeNull();
    expect(readDateShapeWhy(cal.parser, '4A 645–640 in the stone')).toEqual({
      problem: RANGE_REVERSED,
      text: '4A 645–640',
    });
    expect(RANGE_REVERSED).toBe('range ends before it starts');
  });
  it('a rewrite keeps the end abbreviated where it still reads back, and writes it whole where not', () => {
    const s = readDateShape(cal.parser, '2A 74,488–493')!;
    expect(
      rewriteShape(cal.parser, s, { start: { ...s.start, year: 37_244 }, end: { ...s.end!, year: 37_249 } }),
    ).toBe('2A 37,244–249');
    expect(
      rewriteShape(cal.parser, s, { start: { ...s.start, year: 37_244 }, end: { ...s.end!, year: 38_002 } }),
    ).toBe('2A 37,244–38,002');
  });
});

describe('A1: the event words and the margin', () => {
  it('content words leave out stop words, numbers, the calendar’s months and eras, and calendar words', () => {
    const w = contentWords('Mehrana departed Binbir on Selyros 40th, 4A 605, one Epochal Week later.', cal);
    expect([...w].sort()).toEqual(['binbir', 'depart', 'mehran']);
    expect(stem('departure')).toBe(stem('departs'));
    expect(stem('emancipated')).toBe(stem('emancipation'));
  });
  it('rarer words weigh more', () => {
    const ws = new WordWeights();
    for (let i = 0; i < 9; i++) ws.add(new Set(['city']));
    ws.add(new Set(['mehran', 'city']));
    expect(ws.idf('mehran')).toBeGreaterThan(ws.idf('city'));
    const ctx = new Set(['mehran', 'city']);
    expect(eventScore(ctx, new Set(['mehran']), ws)).toBeGreaterThan(eventScore(ctx, new Set(['city']), ws));
  });
  it(`a side wins clearly at ${EVENT_WORDS_MARGIN} times the other’s score, and not just below it`, () => {
    expect(EVENT_WORDS_MARGIN).toBe(2);
    expect(eventVerdict(1, 2)).toBe('current');
    expect(eventVerdict(1, 1.99)).toBe('tie');
    expect(eventVerdict(2, 1)).toBe('old');
    expect(eventVerdict(1.99, 1)).toBe('tie');
    expect(eventVerdict(0, 0.5)).toBe('current');
    expect(eventVerdict(0, 0)).toBe('tie');
  });
  it('an event is shortened to about 60 characters, from its end', () => {
    expect(shortEvent('… the household has been told of the impending return.')).toBe(
      'the household has been told of the impending return',
    );
    const long = shortEvent(
      'Mehrana completes her apprenticeship and departs Binbir Kemal Ocagi, reaching Sarayi Halid one Epochal Week later, on Sarias 6th, 4A 605.',
    );
    expect(long.startsWith('… ')).toBe(true);
    expect(long.endsWith('on Sarias 6th, 4A 605')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(62);
  });
});

describe('D1: planProseFix never writes into a table', () => {
  it('refuses a finding on the chronology page (an age table document) before any step', () => {
    const pd = {
      project: { id: 'p1' },
      services: {
        chronology: {
          config: () => ({ resourceId: 'chronpg1', ages: [{ tableDocumentId: 'tabdoc01' }] }),
        },
      },
    } as unknown as ProjectDeps;
    const page: LiveProsePage = {
      pageId: 'chronpg1',
      pageName: 'Universal Chronology',
      now: { name: 'Universal Chronology', parentId: null, tags: [] },
      resource: null,
      documents: new Map([['tabdoc01', []]]),
      history: null,
      reads: 2,
    };
    const f: ProseFixFinding = {
      id: 7,
      code: 'chronology_prose_old_date',
      pageId: 'chronpg1',
      pageName: 'Universal Chronology',
      documentId: 'tabdoc01',
      blockId: 'row00001',
      field: null,
      from: 'Camue 5th, 2A 18,000',
      to: 'Camue 5th, 2A 2,000',
      occurrence: 0,
      evidence: {},
    };
    const plan = planProseFix(pd, page, [f], { tool: 'chronology_prose_fix' });
    expect(plan.spec).toBeNull();
    expect(plan.writes).toBe(0);
    expect(plan.outcomes).toEqual([
      expect.objectContaining({
        findingId: 7,
        outcome: 'refused',
        why: expect.stringMatching(/never writes into a table/) as unknown as string,
      }),
    ]);
  });
});
