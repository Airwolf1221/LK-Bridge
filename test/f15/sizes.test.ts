/**
 * v3 F15 (ADR 0090): the size findings (a table past the warning size, then past the split size, with its size, rows
 * and threshold, as the audit codes), the split plan's own cuts (aiming for the target rows or bytes, whichever comes
 * first, at year boundaries, never past a row that cannot be copied), and the settings migration (an age stored before
 * F15 reads as one part; the parts round-trip; a split's parts are checked).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CAL } from '../chronology/world.js';
import { chronologyCheck } from '../../src/audits/checks/lifecycle.js';
import type { AuditContext } from '../../src/audits/context.js';
import { planSplit } from '../../src/chronology/split.js';
import { documentBytes, partsOf } from '../../src/chronology/parts.js';
import {
  chronologyConfigFrom,
  chronologySchema,
  normaliseAge,
  partsProblem,
  storedAge,
} from '../../src/chronology/settings.js';
import { f15World, FOURTH, PROJECT, type F15World, type Obj } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

let w: F15World;
beforeAll(async () => {
  // The smallest sizes the registry allows, so the fixture's few rows can reach them.
  w = await f15World({}, { chronologyTableWarnBytes: 10_240, chronologyTableSplitBytes: 20_480 });
});
afterAll(async () => {
  await w?.close();
});

/** An edit in the app: the table's closing paragraph grown to `n` characters. */
const pad = (n: number) => {
  const doc = w.repo.blocks.get(w.ages[FOURTH]!.table)!;
  const last = (doc.blocks as Obj[]).find((b) => b.id === 'bfour')!;
  last.content = [{ text: 'x'.repeat(n) }];
  doc.version++;
};

describe('the size findings', () => {
  it('none while the tables are small; the sizes are on the check', async () => {
    expect(await w.check()).toEqual([]);
    const ages = w.stack.runtime.chronology.store.lastCheck(PROJECT)!.ages as unknown as Obj[];
    for (const a of ages) expect(a.bytes).toBeGreaterThan(0);
  });

  it('a table past the warning size: table_size_warning with its size, rows and threshold', async () => {
    pad(12_000);
    const findings = await w.check();
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: 'table_size_warning',
      age: FOURTH,
      detail: {
        tableDocumentId: w.ages[FOURTH]!.table,
        rows: 9,
        threshold: 10240,
        warnBytes: 10240,
        splitBytes: 20480,
      },
    });
    const bytes = (findings[0]!.detail as Obj).bytes as number;
    expect(bytes).toBeGreaterThan(12_000);
    // Measured as LegendKeeper's limit applies: the blocks as a whole-document write sends them.
    const blocks = w.repo.blocks.get(w.ages[FOURTH]!.table)!.blocks;
    expect(bytes).toBe(documentBytes(blocks));
  });

  it('past the split size: table_split_due, and the audit codes carry both', async () => {
    pad(25_000);
    const findings = await w.check();
    expect(findings.map((f) => f.kind)).toEqual(['table_split_due']);
    expect(findings[0]!.message).toContain('Plan its split');
    // The audit's fold-in of the last check (as a run does, with no LegendKeeper request).
    const drafts = chronologyCheck({
      chronologyConfigured: true,
      chronology: w.stack.runtime.chronology.store.lastCheck(PROJECT),
    } as unknown as AuditContext);
    const codes = drafts.map((f) => f.code);
    expect(codes).toEqual(['chronology_table_split_due']);
    expect(drafts[0]!.evidence).toMatchObject({ rows: 9, threshold: 20480 });
  });
});

describe('the split plan’s own cuts', () => {
  /** A table of `n` rows, three a year from 4A 1, each a row of `chars` characters. */
  const table = (n: number, chars = 40, icon?: number) => {
    const cell = (id: string, content: Obj[], header = false) => ({
      id: `${id}c`,
      kind: 'tableCell',
      ...(header ? { header: true } : {}),
      children: [{ id: `${id}p`, kind: 'paragraph', content }],
    });
    const rows = Array.from({ length: n }, (_, i) => {
      const year = 1 + Math.floor(i / 3);
      const kcy = CAL.parser.parse(`4A ${year}`).kcy.start;
      return {
        id: `row${String(i).padStart(4, '0')}`,
        kind: 'tableRow',
        children: [
          cell(`row${i}a`, [
            { text: `Event ${i} `.padEnd(chars, '.') },
            ...(i === icon ? [{ icon: { glyph: 'star' } }] : []),
          ]),
          cell(`row${i}b`, [{ text: `4A ${year}` }]),
          cell(`row${i}c`, [{ text: kcy.toLocaleString('en-GB') }]),
        ],
      };
    });
    return {
      id: 'big',
      version: 'v7',
      blocks: [
        { id: 'hbig', kind: 'heading', level: 1, content: [{ text: 'Fourth Arkonan Age - Table' }] },
        {
          id: 'tbig',
          kind: 'table',
          children: [
            {
              id: 'hdr',
              kind: 'tableRow',
              children: [
                cell('h0', [{ text: 'Historical Event' }], true),
                cell('h1', [{ text: 'Date' }], true),
                cell('h2', [{ text: 'KCY' }], true),
              ],
            },
            ...rows,
          ],
        },
      ],
    };
  };
  const plan = (read: unknown, sizes: { splitBytes: number; targetBytes: number; targetRows: number }) => {
    const c = w.stack.runtime.chronology.config(PROJECT);
    const age = c.ages.find((a) => a.name === FOURTH)!;
    return planSplit({ config: c, calendar: CAL, age, part: partsOf(age)[0]!, read, sizes });
  };

  it('aims for the target rows, cutting only where a year begins', () => {
    const p = plan(table(40), { splitBytes: 512_000, targetBytes: 307_200, targetRows: 10 });
    expect(p.problems).toEqual([]);
    expect(p.proposed).toBe(true);
    // Three rows a year: 9 rows (three years) fit, the tenth would start a year that overflows.
    expect(p.parts.map((x) => x.rows)).toEqual([9, 9, 9, 9, 4]);
    expect(p.cuts.map((x) => x.year)).toEqual(['4A 4', '4A 7', '4A 10', '4A 13']);
    expect(p.parts.at(-1)!.range).toBe('4A 13 onwards');
    expect(p.parts[0]!.range).toBe('4A 1 to 4A 3');
  });

  it('aims for the target bytes when that comes first (the smaller of the target and the split size)', () => {
    const p = plan(table(40, 2_000), { splitBytes: 30_000, targetBytes: 307_200, targetRows: 350 });
    expect(p.problems).toEqual([]);
    for (const x of p.parts) expect(x.bytes).toBeLessThanOrEqual(30_000 + 7_000);
    expect(p.parts.length).toBeGreaterThan(2);
  });

  it('never moves a row that cannot be copied (an inline icon): it stays in the first part', () => {
    const p = plan(table(40, 40, 14), { splitBytes: 512_000, targetBytes: 307_200, targetRows: 10 });
    expect(p.kept).toEqual([expect.objectContaining({ rowId: 'row0014' })]);
    expect(p.parts[0]!.rowIds).toContain('row0014');
    expect(p.cuts[0]!.kcy).toBeGreaterThan(CAL.parser.parse('4A 5').kcy.start);
    // An owner's cut before it is refused, with the reason.
    const c = w.stack.runtime.chronology.config(PROJECT);
    const age = c.ages.find((a) => a.name === FOURTH)!;
    const refused = planSplit({
      config: c,
      calendar: CAL,
      age,
      part: partsOf(age)[0]!,
      read: table(40, 40, 14),
      sizes: { splitBytes: 512_000, targetBytes: 307_200, targetRows: 10 },
      cuts: ['4A 3'],
    });
    expect(refused.problems.join(' ')).toContain('cannot be copied');
  });

  it('says when a table fits in one part', () => {
    const p = plan(table(6), { splitBytes: 512_000, targetBytes: 307_200, targetRows: 10 });
    expect(p.problems.join(' ')).toContain('nothing to split');
  });
});

describe('the settings migration', () => {
  const legacy = {
    name: FOURTH,
    eraId: 'era4',
    tableDocumentId: 'doc4tab1',
    timelineDocumentId: 'doc4tl01',
    laneId: 'lane4',
    laneName: 'Historical Events',
    mainRowId: 'mainrow4',
  };

  it('an age stored before F15 reads as one part and is stored back exactly as it was', () => {
    const a = normaliseAge(legacy);
    expect(partsOf(a)).toEqual([
      { tableDocumentId: 'doc4tab1', mainRowId: 'mainrow4', fromKcy: null, toKcy: null, range: null },
    ]);
    expect(storedAge(a)).toEqual(legacy);
    const c = chronologyConfigFrom({ confirmed: true, ages: [legacy] });
    expect(c.problem).toBeFalsy();
    expect(partsOf(c.ages[0]!)).toHaveLength(1);
  });

  it('a split age round-trips its parts; the schema refuses gaps, overlaps and a closed last part', () => {
    const parts = [
      {
        tableDocumentId: 'doc4tab1',
        mainRowId: 'mainrow4',
        fromKcy: null,
        toKcy: 1250687,
        range: '4A 1 to 4A 380',
      },
      {
        tableDocumentId: 'doc4tab2',
        mainRowId: 'mainrow5',
        fromKcy: 1250688,
        toKcy: null,
        range: '4A 381 onwards',
      },
    ];
    const a = normaliseAge({ ...legacy, parts });
    expect(storedAge(a)).toEqual({ ...legacy, parts });
    expect(chronologySchema.safeParse({ ages: [{ ...legacy, parts }] }).success).toBe(true);
    expect(partsProblem([parts[0]!, { ...parts[1]!, fromKcy: 1250690 }])).toContain('no gap');
    expect(partsProblem([parts[0]!, { ...parts[1]!, toKcy: 1250999 }])).toContain('open-ended');
    expect(partsProblem([parts[0]!, { ...parts[1]!, tableDocumentId: 'doc4tab1' }])).toContain(
      'share a table',
    );
    expect(
      chronologySchema.safeParse({
        ages: [{ ...legacy, parts: [{ ...parts[0]!, tableDocumentId: 'other111' }, parts[1]] }],
      }).success,
    ).toBe(false);
  });
});
