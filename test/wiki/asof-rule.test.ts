/**
 * W1 (ADR 0104 decision 8; design 2D): the as-of interval rule. True only when certain, false only when certain,
 * possibly otherwise: uncertainty is never rounded away.
 */
import { describe, expect, it } from 'vitest';
import { judgeInterval } from '../../src/wiki/asof.js';
import { POS_MAX, POS_MIN } from '../../src/wiki/dates.js';

const fact = (start: [number, number], end: [number, number]) => ({
  start_lo: start[0],
  start_hi: start[1],
  end_lo: end[0],
  end_hi: end[1],
});
const OPEN_START: [number, number] = [POS_MIN, POS_MIN];
const OPEN_END: [number, number] = [POS_MAX, POS_MAX];
const UNKNOWN: [number, number] = [POS_MIN, POS_MAX];

describe('judgeInterval', () => {
  const day = (n: number) => ({ lo: n * 100, hi: n * 100 + 100 });
  it('exact dates decide: before, during, after; both ends count as held', () => {
    const f = fact([1000, 1100], [2000, 2100]); // day 10 to day 20
    expect(judgeInterval(f, day(5))).toBe('false');
    expect(judgeInterval(f, day(10))).toBe('true'); // the first day
    expect(judgeInterval(f, day(15))).toBe('true');
    expect(judgeInterval(f, day(20))).toBe('true'); // the last day: held during it
    expect(judgeInterval(f, day(21))).toBe('false');
  });

  it('an imprecise start or end gives possibly where it cannot decide', () => {
    const yearStart = fact([1000, 4000], OPEN_END); // began some time in days 10 to 39
    expect(judgeInterval(yearStart, day(5))).toBe('false');
    expect(judgeInterval(yearStart, day(20))).toBe('possibly');
    expect(judgeInterval(yearStart, day(45))).toBe('true');
  });

  it('an unknown end is never rounded to alive or dead', () => {
    const life = fact([1000, 1100], UNKNOWN);
    expect(judgeInterval(life, day(5))).toBe('false');
    expect(judgeInterval(life, day(50))).toBe('possibly');
  });

  it('open ends hold for ever; a query of a whole year is held if any moment of it is', () => {
    expect(judgeInterval(fact(OPEN_START, OPEN_END), day(1))).toBe('true');
    expect(judgeInterval(fact([1000, 1100], OPEN_END), { lo: 0, hi: 5000 })).toBe('true');
  });
});
