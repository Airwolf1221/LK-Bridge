/**
 * v3 F13 C7 (ADR 0078 amendment 1; owner-reported, live): `wrong_kcy` fixes every row the check flags. One decision,
 * `kcyTargetOf`, gives both the finding's "should be" value and the value the fix writes: a plain date of any precision
 * (a day, a month, a year) and a certain qualified reading (approximate included), by its start and end years; never an
 * open bound or an unclear KCY cell (the check flags neither). The fix keeps the KCY cell's words (only the numeric core
 * replaced) and never rewrites the Date cell. Against the mock chronology (the F10 world, never fetched), and pure.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatKcy, kcyCellFor, DEFAULT_KCY_STYLE } from '../../src/calendar/index.js';
import { kcyTargetOf } from '../../src/chronology/table.js';
import { CAL } from '../chronology/world.js';
import {
  approve,
  cellText,
  check,
  f10World,
  FOURTH,
  PROJECT,
  rowByDate,
  setCellInApp,
  type F10World,
} from '../f10/world.js';

let w: F10World;
const chronology = () => w.stack.runtime.chronology;
const style = () => chronology().config(PROJECT).style.kcy;
const findingsOf = async (kind: string) => (await check(w)).findings.filter((f) => f.kind === kind);

beforeAll(async () => {
  w = await f10World();
}, 120_000);
afterAll(async () => w.close());

/** Flags a row's KCY as wrong in the app, checks, fixes it as the owner would, and returns the cells after. */
async function flagAndFix(
  date: string,
  wrongKcy: string,
): Promise<{ finding: Record<string, unknown>; kcy: string; date: string }> {
  const row = rowByDate(w, FOURTH, date);
  setCellInApp(w, FOURTH, row, 2, wrongKcy);
  const f = (await findingsOf('wrong_kcy')).find((x) => x.detail?.date === date);
  expect(f, `a wrong_kcy finding for ${date}`).toBeDefined();
  const r = await chronology().proposeFix('owner', PROJECT, {
    kind: 'kcy',
    age: FOURTH,
    rowId: String(f!.detail!.rowId),
  });
  expect(r).toMatchObject({ status: 'proposal_captured' });
  const done = await approve(w, (r as { proposalId: string }).proposalId);
  expect(done.state).toBe('executed');
  const after = rowByDate(w, FOURTH, date);
  return {
    finding: f as unknown as Record<string, unknown>,
    kcy: cellText(after, 2),
    date: cellText(after, 1),
  };
}

describe('every row the check flags is fixed, to the value the finding shows', () => {
  it('a year alone (“Unknown, 4A 101”, a partial date): fixed; the check then finds nothing for it', async () => {
    const want = formatKcy(CAL.parser.parse('Unknown, 4A 101').kcy, style());
    const r = await flagAndFix(
      'Unknown, 4A 101',
      formatKcy({ start: CAL.parser.parse('Unknown, 4A 101').kcy.start + 3, end: null }, style()),
    );
    expect((r.finding.detail as { engine: string }).engine).toBe(want);
    expect(r.kcy).toBe(want);
    expect(r.date).toBe('Unknown, 4A 101');
    expect((await findingsOf('wrong_kcy')).filter((f) => f.detail?.date === 'Unknown, 4A 101')).toEqual([]);
  });

  it('a month range alone (“Kumikas - Azaakh, 4A 180”): fixed', async () => {
    const want = formatKcy(CAL.parser.parse('Kumikas - Azaakh, 4A 180').kcy, style());
    const r = await flagAndFix('Kumikas - Azaakh, 4A 180', '1');
    expect(r.kcy).toBe(want);
  });

  it('a qualified date with words in both cells: only the KCY’s number is replaced; the Date cell kept', async () => {
    const row = rowByDate(w, FOURTH, '4A 881');
    const date = 'Approximately 4A 881; exact harvest undated';
    setCellInApp(w, FOURTH, row, 1, date);
    const want = formatKcy(CAL.parser.parse('4A 881').kcy, style());
    const r = await flagAndFix(date, '1,000,000 (approximate)');
    expect((r.finding.detail as { engine: string }).engine).toBe(want);
    expect(r.kcy).toBe(`${want} (approximate)`);
    expect(r.date).toBe(date);
  });
});

describe('the shared decision and the cell writer (pure)', () => {
  const d = CAL.parser.parse('Unknown, 4A 101');
  const reading = (more: Record<string, unknown> = {}) => ({ date: d, ...more }) as never;

  it('kcyTargetOf: a plain date of any precision; a certain reading; never an open bound or an unclear cell', () => {
    expect(kcyTargetOf({ date: d, reading: null, kcyText: '' })).toMatchObject({ ok: true, value: d.kcy });
    expect(kcyTargetOf({ date: null, reading: reading(), kcyText: '1 (approximate)' })).toMatchObject({
      ok: true,
      qualified: true,
      value: d.kcy,
    });
    expect(kcyTargetOf({ date: null, reading: reading({ openEnd: true }), kcyText: '' })).toEqual({
      ok: false,
      why: 'open_bound',
    });
    expect(kcyTargetOf({ date: null, reading: reading(), kcyText: '1,250,870 or 1,250,871 and 3' })).toEqual({
      ok: false,
      why: 'unclear_cell',
    });
    expect(kcyTargetOf({ date: null, reading: null, kcyText: '' })).toEqual({ ok: false, why: 'unreadable' });
  });

  it('kcyCellFor: a bare value in the style, a one-year range kept either way, words kept around the number', () => {
    const s = DEFAULT_KCY_STYLE;
    expect(kcyCellFor('1,250,000', { start: 1250870, end: null }, s)).toBe('1,250,870');
    expect(kcyCellFor('1,250,918 - 1,250,918', { start: 1250918, end: 1250918 }, s)).toBe(
      '1,250,918 - 1,250,918',
    );
    expect(kcyCellFor('1,250,000 (approximate)', { start: 1250870, end: null }, s)).toBe(
      '1,250,870 (approximate)',
    );
    expect(kcyCellFor('1,250,900 onward', { start: 1250937, end: null }, s)).toBe('1,250,937 onward');
    expect(kcyCellFor('c.  1,250,000  (year only)', { start: 1250872, end: null }, s)).toBe(
      'c.  1,250,872  (year only)',
    );
    expect(kcyCellFor('1, 2 and 3', { start: 1250872, end: null }, s)).toBeNull();
  });
});
