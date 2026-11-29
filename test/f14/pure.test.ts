/**
 * v3 F14 (ADR 0084): the pure parts. The structural reader (`readDateShape`) and its rewrite, the map's join and
 * look-ups, the shared run editor's locate, and E6's Last Major Revision exemptions.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createCalendar, readDateShape, rewriteShape, shapeKey } from '../../src/calendar/index.js';
import { chronologyConfigFrom } from '../../src/chronology/settings.js';
import { countsOf, joinRows, lookupsOf } from '../../src/chronology/migration-map.js';
import { locate, oneRun, applyRunEdits, partsOf } from '../../src/text/runs.js';
import { measureText, textUnits, isNumberOnly, isRestyle, verdictFor } from '../../src/lmr/measure.js';
import { AFTER, BEFORE, tableBlocks } from './world.js';

const ORACLE = JSON.parse(
  readFileSync(new URL('../fixtures/calendar/oracle.json', import.meta.url), 'utf8'),
) as {
  calendar: Record<string, unknown>;
};
const cal = createCalendar(ORACLE.calendar);

describe('readDateShape: the calendar’s grammar without its era bounds', () => {
  it('reads a date the current engine refuses (an Archon year above its range)', () => {
    expect(() => cal.parser.parse('Kumikas 1st, AA 2,500,000')).toThrow();
    const s = readDateShape(cal.parser, 'Kumikas 1st, AA 2,500,000, the Archon woke')!;
    expect(s.text).toBe('Kumikas 1st, AA 2,500,000');
    expect(s.precision).toBe('day');
    expect(s.start).toMatchObject({ era: 'AA', year: 2_500_000, month: 0, day: 1, negative: true });
    expect(s.end).toBeNull();
  });
  it('reads "Kumikas 1st, AA 1,988,119" and "AA 1988119" (either grouping) to the same key', () => {
    const a = readDateShape(cal.parser, 'Kumikas 1st, AA 1,988,119')!;
    const b = readDateShape(cal.parser, 'Kumikas 1st, AA 1988119')!;
    expect(shapeKey(a.start, 'day')).toBe(shapeKey(b.start, 'day'));
    expect(shapeKey(a.start, 'year')).toBe('aa|1988119');
  });
  it('reads ranges (a compressed day range, a bare second year) and the qualifier words', () => {
    const r = readDateShape(cal.parser, 'Jehet 11th - 18th, 4A 424')!;
    expect(r.end).toMatchObject({ year: 424, month: r.start.month, day: 18 });
    const b = readDateShape(cal.parser, 'c. 4A 640–645')!;
    expect(b.qualifiers).toEqual(['c.']);
    expect(b.form).toBe('bare-year-range');
    expect(b.end).toMatchObject({ year: 645 });
  });
  it('refuses junk: an unknown month, a year that is not a number, words', () => {
    expect(readDateShape(cal.parser, 'Foomonth 4A 100')).toBeNull();
    expect(readDateShape(cal.parser, '4A 1,23 in old letters')).toBeNull();
    expect(readDateShape(cal.parser, 'the archive')).toBeNull();
  });
  it('rewrites token by token in the original’s own form', () => {
    const s = readDateShape(cal.parser, 'Kumikas 1st, AA 2,500,000')!;
    expect(rewriteShape(cal.parser, s, { start: { ...s.start, year: 1_988_119 }, end: null })).toBe(
      'Kumikas 1st, AA 1,988,119',
    );
    const u = readDateShape(cal.parser, 'Kumikas 1st, AA 2500000')!;
    expect(rewriteShape(cal.parser, u, { start: { ...u.start, year: 198_811 }, end: null })).toBe(
      'Kumikas 1st, AA 198811',
    );
    const d = readDateShape(cal.parser, 'Camue 3rd, 4A 400')!;
    expect(rewriteShape(cal.parser, d, { start: { ...d.start, year: 200, day: 2 }, end: null })).toBe(
      'Camue 2nd, 4A 200',
    );
    // A compressed range whose ends would fall in different years cannot be written in its form.
    const r = readDateShape(cal.parser, 'Jehet 11th - 18th, 4A 424')!;
    expect(
      rewriteShape(cal.parser, r, { start: { ...r.start, year: 10 }, end: { ...r.end!, year: 11 } }),
    ).toBeNull();
  });
});

describe('the map: rows joined by row id, never by document id', () => {
  const config = chronologyConfigFrom({});
  const before = [{ age: 'Fourth Age', documentId: 'jhk6xcal', blocks: tableBlocks(BEFORE) }];
  const now = [{ age: 'Fourth Age', documentId: 'pwezhnyw', blocks: tableBlocks(AFTER) }];
  const rows = joinRows(cal, config, before, now);
  it('joins across a changed document id', () => {
    const m1 = rows.find((r) => r.rowId === 'm1')!;
    expect(m1).toMatchObject({ oldDocumentId: 'jhk6xcal', newDocumentId: 'pwezhnyw' });
    expect(m1.oldDateText).toBe('Camue 1st, 4A 100');
    expect(m1.newDateText).toBe('Camue 1st, 4A 50');
    expect(m1.newKcy).toEqual({ start: 1_250_357, end: null });
    expect(rows.find((r) => r.rowId === 'm10')!.oldShape!.start.year).toBe(2_500_000);
  });
  it('counts mapped, moved, KCY-only, deleted, added and re-described rows', () => {
    expect(countsOf(rows)).toEqual({
      mapped: 10,
      dateChanged: 7,
      kcyOnly: 1,
      onlyBefore: 1,
      onlyNow: 2,
      descriptionChanged: 1,
      oldUnreadable: 0,
    });
  });
  it('looks up by old key at each precision, by new key and by old KCY', () => {
    const l = lookupsOf(rows);
    expect(
      l.byOldKey
        .get('4a|600')!
        .map((h) => h.row.rowId)
        .sort(),
    ).toEqual(['m5', 'm6']);
    expect(l.byOldKey.get('4a|400|m11|d3')!.map((h) => h.row.rowId)).toEqual(['m2']);
    expect(l.byNewKey.get('4a|200|m11|d3')!.map((h) => h.row.rowId)).toEqual(['m2']);
    expect(l.byOldKcy.get(-2_500_000)!.map((h) => h.row.rowId)).toEqual(['m10']);
  });
});

describe('the shared run editor (src/text/runs.ts)', () => {
  const block = {
    id: 'b',
    kind: 'paragraph',
    content: [
      { text: 'On ' },
      { text: 'Camue 3rd, 4A 400', bold: true },
      { text: ' and Camue 3rd, 4A 400.' },
    ],
  };
  it('locates the n-th whole occurrence, in its one run, and edits only it', () => {
    const parts = partsOf(block);
    const hit = locate(parts, 'Camue 3rd, 4A 400', 1)!;
    const one = oneRun(hit.origin, hit.at, 'Camue 3rd, 4A 400'.length)!;
    const out = applyRunEdits(parts[0]!.runs, [{ ...one, to: 'Camue 3rd, 4A 200' }]);
    expect(out).toEqual([
      { text: 'On ' },
      { text: 'Camue 3rd, 4A 400', bold: true },
      { text: ' and Camue 3rd, 4A 200.' },
    ]);
    expect(locate(parts, 'Camue 3rd, 4A 400', 2)).toBeNull();
    // "4A 40" never stands in "4A 400".
    expect(locate(parts, '4A 40', 0)).toBeNull();
  });
  it('reads a table row as its cells’ paragraphs, in order', () => {
    const row = {
      id: 'r',
      kind: 'tableRow',
      children: [
        {
          id: 'c1',
          kind: 'tableCell',
          children: [{ id: 'p1', kind: 'paragraph', content: [{ text: 'A' }] }],
        },
        {
          id: 'c2',
          kind: 'tableCell',
          children: [{ id: 'p2', kind: 'paragraph', content: [{ text: '4A 400' }] }],
        },
      ],
    };
    expect(partsOf(row).map((p) => p.blockId)).toEqual(['p1', 'p2']);
    expect(locate(partsOf(row), '4A 400', 0)!.part).toBe(1);
  });
});

describe('E6: Last Major Revision measured per block, with its stated exemptions', () => {
  const cell = (text: string) => ({ kind: 'paragraph', content: [{ text }] });
  it('245 KCY-only cell edits are not a major revision (the 522-word miscount)', () => {
    const before = Array.from({ length: 245 }, (_, i) =>
      cell(`1,25${String(i).padStart(1, '0')},${String(100 + i)}`),
    );
    const after = Array.from({ length: 245 }, (_, i) =>
      cell(`1,25${String(i).padStart(1, '0')},${String(300 + i)}`),
    );
    const m = measureText(textUnits(before), textUnits(after));
    expect(m.major).toBe(false);
    expect(m.words).toBe(0);
    expect(m.reason).toMatch(/245 number-only substitutions/);
  });
  it('a number-only substitution, a KCY alone and a date-cell restyle are exempt; a real change is not', () => {
    expect(
      isNumberOnly(
        'founded on Camue 1st, 4A 100 (1,250,407 KCY)',
        'founded on Camue 1st, 4A 50 (1,250,357 KCY)',
      ),
    ).toBe(true);
    expect(isNumberOnly('founded on Camue 1st', 'founded on Isar 1st')).toBe(false);
    expect(isRestyle('Kumikas 1, AA 1988119', 'Kumikas 1st, AA 1,988,119')).toBe(true);
    expect(isRestyle('Kumikas 1, AA 1988119', 'Kumikas 2, AA 1988119')).toBe(false);
    const real = measureText(
      textUnits([cell('The archive was founded on the river by the first council of scribes.')]),
      textUnits([cell('The archive was raised from the ruins of the old citadel by later kings of men.')]),
    );
    expect(real.major).toBe(true);
  });
  it('a batch made only of exempt changes is not major; a fact’s number-only change is minor too', () => {
    expect(
      verdictFor([
        {
          kind: 'text',
          before: textUnits([cell('KCY 1,300,000')]),
          after: textUnits([cell('KCY 1,251,212')]),
        },
        {
          kind: 'fact',
          key: 'Temporal Scope',
          before: 'Founded Camue 1st, 4A 100',
          after: 'Founded Camue 1st, 4A 50',
        },
      ]).major,
    ).toBe(false);
    // A chronology row's date is its event: a changed date still counts there.
    expect(
      verdictFor([
        {
          kind: 'chronologyRow',
          before: { description: 'x', date: 'Camue 1st, 4A 100', kcy: '1' },
          after: { description: 'x', date: 'Camue 1st, 4A 50', kcy: '1' },
        },
      ]).major,
    ).toBe(true);
  });
});

describe('v3 F14: one read of a page for its own check and its whole-sidebar check', () => {
  it('counts a sidebar check beside its page’s check as no read of its own', async () => {
    const { internalReads, EXPECT_STEP } = await import('../../src/jobs/internal-steps.js');
    const page = { label: 'page', kind: 'resource', resourceId: 'p1', parentId: null };
    const sidebar = {
      label: 'sidebar',
      kind: 'sidebar',
      resourceId: 'p1',
      factsVersion: 'f',
      properties: [],
    };
    const rows = { label: 'kv', kind: 'propertyRows', resourceId: 'p1', propertyId: 'k', rows: [] };
    expect(internalReads(EXPECT_STEP, { body: { checks: [page, sidebar, rows] } })).toBe(2);
    expect(internalReads(EXPECT_STEP, { body: { checks: [sidebar, rows] } })).toBe(2);
    expect(internalReads(EXPECT_STEP, { body: { checks: [{ ...page, resourceId: 'p2' }, sidebar] } })).toBe(
      2,
    );
  });
});

describe('v3 F14.1: readDateShape reads a date with its comma left out', () => {
  it('reads `Camue 20th 4A 90` as the calendar writes it, and keeps the text as written', () => {
    const s = readDateShape(cal.parser, 'Camue 20th 4A 90 to copy it')!;
    expect(s.text).toBe('Camue 20th 4A 90');
    expect(s.canonical).toBe('Camue 20th, 4A 90');
    expect(s.start).toMatchObject({ era: '4A', year: 90, month: 11, day: 20 });
    const old = readDateShape(cal.parser, 'Azah 2nd 2A 6,000 at the river')!;
    expect(rewriteShape(cal.parser, old, { start: { ...old.start, year: 3000 }, end: null })).toBe(
      'Azah 2nd 2A 3,000',
    );
  });
  it('keeps the comma-written form as it was (no canonical), and still refuses what is no date', () => {
    expect(readDateShape(cal.parser, 'Camue 20th, 4A 90')!.canonical).toBeUndefined();
    expect(readDateShape(cal.parser, 'Pahan 1st, 3E 139')).toBeNull();
    expect(readDateShape(cal.parser, 'Selaphos 636')).toBeNull();
    expect(readDateShape(cal.parser, 'Sarias 25th of the same year')).toBeNull();
  });
});
