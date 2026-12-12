/**
 * I1.4 (ADR 0103): the lessons of the first full sweep, as unit checks on the live cases (owner review, 11 Dec).
 *
 * - part 3: identity never-values ("Not applicable – Kulu Menkhet is an indivisible sacred divine name", any value that
 *   reads as a sentence) and a name never matching inside a hyphenated compound or a longer proper name ("Azar" in
 *   "Azar-Shahr", "Azar-Aman").
 * - part 4: a day and month without a year, the two range shapes and the missing comma.
 * - parts 1 and 9: the drop-in test and the shared limits.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createCalendar, DEFAULT_DATE_STYLE } from '../../src/calendar/index.js';
import { DEFAULT_LEGACY_ERA_MAP, parseEraMap } from '../../src/config/canon-defaults.js';
import type { World } from '../../src/consistency/service.js';
import { nameValuePredicate } from '../../src/consistency/service.js';
import { datesOf } from '../../src/inconsistencies/evidence.js';
import { viewBlocks, viewCut } from '../../src/inconsistencies/blocks-view.js';
import { proposalText } from '../../src/cleanup/service.js';
import {
  isDropIn,
  NOT_APPLICABLE,
  readsAsSentence,
  REPLACEMENT_TERM_MAX_CHARS,
} from '../../src/inconsistencies/limits.js';
import { findNames, findTerms, phraseKey } from '../../src/inconsistencies/retired.js';

const O = JSON.parse(readFileSync(new URL('../fixtures/calendar/oracle.json', import.meta.url), 'utf8')) as {
  calendar: Parameters<typeof createCalendar>[0];
};
const cal = createCalendar(O.calendar);
const w = { cal, style: DEFAULT_DATE_STYLE } as unknown as World;
const MAP = parseEraMap(DEFAULT_LEGACY_ERA_MAP);
const dates = (t: string) => datesOf(w, t, MAP);

describe('I1.4 part 3: identity never-values', () => {
  const usable = nameValuePredicate(() => true, new Set());
  it('Kulu Menkhet’s “Not applicable” alias is no name', () => {
    const v = 'Not applicable – Kulu Menkhet is an indivisible sacred divine name';
    expect(NOT_APPLICABLE.test(v)).toBe(true);
    expect(usable(v)).toBe(false);
    expect(usable('Not applicable')).toBe(false);
  });
  it('a value that reads as a sentence is no name; a name, or a titled alias, is', () => {
    expect(readsAsSentence('She was known in the south as the Weaver of Storms')).toBe(true);
    expect(readsAsSentence('Called this by her rivals; never by her kin')).toBe(true);
    expect(readsAsSentence('Unknown – disputed by the scholars')).toBe(true);
    expect(readsAsSentence('Nobody knows her name.')).toBe(true);
    expect(usable('Kulu Menkhet')).toBe(true);
    expect(usable('Azar al-Nafir')).toBe(true);
    expect(usable('Mehrana al-Azraq')).toBe(true);
    expect(usable('Lady of the Blue Veil')).toBe(true);
    expect(usable('St. Kamil')).toBe(true);
    expect(usable('Azar-Shahr')).toBe(true);
  });
});

describe('I1.4 part 3: a name never matches inside a compound or a longer proper name', () => {
  // The live case: ~80 of Azar al-Nafir's 88 passages were the places Azar-Shahr and Azar-Aman.
  const places = ['Azar-Shahr', 'Azar-Aman', 'Azar Gate'];
  const longer = (first: string) =>
    places.filter((p) => phraseKey(p).split(' ')[0] === phraseKey(first)).map((p) => phraseKey(p));
  const hits = (t: string) => findNames(t, ['Azar'], longer).map((m) => t.slice(m.start, m.end));

  it('the old matcher found Azar inside Azar-Shahr (the defect)', () => {
    expect(findTerms('The court moved to Azar-Shahr.', ['Azar']).length).toBe(1);
  });
  it('Azar-Shahr, Azar-Aman and Qal-Azar are places, not Azar', () => {
    expect(hits('The court moved to Azar-Shahr in the spring.')).toEqual([]);
    expect(hits('Azar-Aman fell before the winter.')).toEqual([]);
    expect(hits('The fortress of Qal-Azar held.')).toEqual([]);
    expect(hits('They met at the Azar Gate at dawn.')).toEqual([]);
  });
  it('Azar himself still matches, also beside a place of his name', () => {
    expect(hits('Azar rode out from Azar-Shahr at dawn.')).toEqual(['Azar']);
    expect(hits('In Azar-Aman, Azar swore the oath.')).toEqual(['Azar']);
    expect(hits('The heir, Azar, was crowned.')).toEqual(['Azar']);
  });
  it('a longer name the subject goes by itself still matches', () => {
    const t = 'Azar al-Nafir returned.';
    expect(findNames(t, ['Azar', 'Azar al-Nafir'], () => ['azar al nafir']).length).toBeGreaterThan(0);
  });
});

describe('I1.4 part 4: dates', () => {
  it('a day and month without a year takes the year of the nearest earlier date (inferred)', () => {
    const d = dates('In 4A 5 they left; on Camue 33rd they arrived.');
    expect(d).toContainEqual(
      expect.objectContaining({
        text: 'Camue 33rd',
        status: 'valid',
        read: 'Camue 33rd, 4A 5',
        yearFrom: 'inferred',
      }),
    );
    expect(d.some((m) => m.status === 'invalid')).toBe(false);
  });
  it('with no earlier date it is partial, never invalid', () => {
    const d = dates('On Kusha 3rd the fleet sailed.');
    expect(d).toEqual([expect.objectContaining({ text: 'Kusha 3rd', status: 'partial' })]);
  });
  it('a range to another date: “Camue 33rd to Kusha 17th, 4A 5”', () => {
    const d = dates('Camue 33rd to Kusha 17th, 4A 5 the siege ran.');
    expect(d[0]).toMatchObject({
      text: 'Camue 33rd',
      status: 'valid',
      read: 'Camue 33rd, 4A 5',
      yearFrom: 'range',
    });
    expect(d[1]).toMatchObject({ text: 'Kusha 17th, 4A 5', status: 'valid' });
    expect(d.some((m) => m.status === 'invalid')).toBe(false);
  });
  it('a range of days: “Jehet 11th–18th, 4A 424”', () => {
    const d = dates('Jehet 11th–18th, 4A 424 the fair.');
    expect(d).toEqual([
      expect.objectContaining({
        text: 'Jehet 11th–18th, 4A 424',
        status: 'valid',
        read: 'Jehet 11th, 4A 424 to Jehet 18th, 4A 424',
        yearFrom: 'range',
      }),
    ]);
  });
  it('the missing comma: “Azaakh 22nd 4A 518” is valid, with a style note', () => {
    const d = dates('Azaakh 22nd 4A 518 she died.');
    expect(d).toEqual([
      expect.objectContaining({
        text: 'Azaakh 22nd 4A 518',
        status: 'valid',
        style: 'no comma before the year',
      }),
    ]);
  });
  it('a date read whole is listed once (its year is not read again)', () => {
    expect(dates('Azaakh 22nd, 4A 518 she died.')).toEqual([
      { text: 'Azaakh 22nd, 4A 518', status: 'valid' },
    ]);
  });
  it('a day the month does not have is still invalid, with or without its year', () => {
    expect(dates('On Camue 51st, 4A 5 it ended.')[0]!.status).toBe('invalid');
    expect(dates('In 4A 5, on Camue 51st, it ended.').some((m) => m.status === 'invalid')).toBe(true);
    expect(dates('Jehet 11th–99th, 4A 424 the fair.')[0]!.status).toBe('invalid');
  });
});

describe('I1.4 parts 1 and 9: drop-ins and the shared limits', () => {
  it('a drop-in is a short name-like term', () => {
    expect(isDropIn('Mehrana al-Azraq')).toBe(true);
    expect(isDropIn('Qishen')).toBe(true);
    // The live case: an explanation pasted in as a replacement.
    expect(isDropIn('Second-life birth as … younger sister of Leyla–527 life')).toBe(false);
    expect(isDropIn('She is Leyla’s sister, not her daughter.')).toBe(false);
    expect(isDropIn('one two three four five')).toBe(false);
    expect(isDropIn('x'.repeat(REPLACEMENT_TERM_MAX_CHARS + 1))).toBe(false);
  });
});

describe('I1.4 part 11: blocks as the owner reads them', () => {
  const p = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });
  const list = {
    id: 'l1',
    kind: 'orderedList',
    children: [
      { id: 'i1', kind: 'listItem', children: [p('p1', 'a temple')] },
      { id: 'i2', kind: 'listItem', children: [p('p2', 'a library')] },
    ],
  };
  const page = [
    { id: 'h1', kind: 'heading', level: 3, content: [{ text: 'Earlier drafts' }] },
    list,
    { id: 't1', kind: 'table', rows: [] },
    { id: 'u1', kind: 'unsupported', raw: {} },
  ];

  it('a list whose every item goes is a list; one with some items going lists only those; nothing is dropped', () => {
    expect(viewBlocks(page, new Set(['h1', 'p1', 'p2', 't1', 'u1']))).toEqual([
      { kind: 'heading', level: 3, text: 'Earlier drafts', blockId: 'h1' },
      {
        kind: 'list',
        ordered: true,
        blockId: 'l1',
        items: [
          { blocks: [{ kind: 'paragraph', text: 'a temple', blockId: 'p1' }] },
          { blocks: [{ kind: 'paragraph', text: 'a library', blockId: 'p2' }] },
        ],
      },
      { kind: 'other', label: 'a table', blockId: 't1' },
      { kind: 'other', label: 'a block the bridge cannot show', blockId: 'u1' },
    ]);
    expect(viewBlocks(page, new Set(['p2']))).toEqual([
      {
        kind: 'list',
        ordered: true,
        blockId: 'l1',
        items: [{ blocks: [{ kind: 'paragraph', text: 'a library', blockId: 'p2' }] }],
      },
    ]);
  });

  it('a cut is its block before and after', () => {
    expect(
      viewCut(
        'b1',
        'The Voices sing. Originally they chanted, per the drafts.',
        'Originally they chanted, per the drafts.',
      ),
    ).toEqual({
      kind: 'cut',
      blockId: 'b1',
      before: 'The Voices sing. Originally they chanted, per the drafts.',
      removed: 'Originally they chanted, per the drafts.',
      after: 'The Voices sing.',
    });
  });

  it('a proposal’s own account: one sentence each, at most 200 and 300 characters; a short legacy reason is the context', () => {
    expect(proposalText({ summary: ' Removes the notes. ', reason: 'Design history.' })).toEqual({
      summary: 'Removes the notes.',
      question: '',
      context: 'Design history.',
    });
    const code = (f: () => unknown) => {
      try {
        f();
        return null;
      } catch (e) {
        return (e as { code?: string }).code;
      }
    };
    expect(code(() => proposalText({ summary: 'One. Two.' }))).toBe('SUMMARY_TOO_LONG');
    expect(code(() => proposalText({ question: `${'Why '.repeat(60)}?` }))).toBe('QUESTION_TOO_LONG');
    expect(code(() => proposalText({ context: 'x'.repeat(301) }))).toBe('CONTEXT_TOO_LONG');
    expect(code(() => proposalText({ reason: 'x'.repeat(301) }))).toBe('REASON_TOO_LONG');
    expect(code(() => proposalText({ context: 'x'.repeat(300) }))).toBeNull();
  });
});
