/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- the service's seams and the governor's spy */
/**
 * R4 B24 (the owner's): a run's summary names its pauses per code, on that code's own line, summed per cause
 * ("paused 104 times for the minute tier, 3 min 40 s in all; longest 4 s"); each single pause is in the run's log only.
 * F5b.1 appended one note per pause to the end of the summary: one live manual run listed more than 100 of them, all
 * after the last code's line although they happened during another code.
 *
 * The real stack against the mock LegendKeeper (F5b's automation world); the governor's estimate and the sleep are the
 * seams.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fmtSpan, pauseNotes } from '../../src/automation/service.js';
import { automationWorld, PROJECT, type AutomationWorld } from './world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

describe('R4 B24: a code’s pauses in one note per cause', () => {
  it('one pause as it was; many summed, with the total and the longest', () => {
    expect(pauseNotes([{ what: 'the minute tier', ms: 42_000 }])).toEqual([
      'paused 42 s for the minute tier',
    ]);
    const many = Array.from({ length: 104 }, (_, i) => ({
      what: 'the minute tier',
      ms: i === 7 ? 4_000 : 2_100,
    }));
    expect(pauseNotes(many)).toEqual([
      'paused 104 times for the minute tier, 3 min 40 s in all; longest 4 s',
    ]);
    expect(
      pauseNotes([
        { what: 'the minute tier', ms: 20_000 },
        { what: 'a job waiting for budget', ms: 5_000 },
        { what: 'the minute tier', ms: 20_000 },
      ]),
    ).toEqual([
      'paused 2 times for the minute tier, 40 s in all; longest 20 s',
      'paused 5 s for a job waiting for budget',
    ]);
    expect([fmtSpan(40_000), fmtSpan(120_000), fmtSpan(220_000), fmtSpan(3_900_000)]).toEqual([
      '40 s',
      '2 min',
      '3 min 40 s',
      '1 h 5 min',
    ]);
  });
});

describe('R4 B24: the run’s summary puts each code’s pauses on its own line', () => {
  let w: AutomationWorld;
  beforeAll(async () => {
    w = await automationWorld();
    await w.snapshot();
  });
  afterAll(async () => w?.close());
  const a = () => w.stack.runtime.automation;
  const d = () => (a() as any).d;
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const code of ['out_of_order', 'blank_paragraphs']) await a().setMode('owner', PROJECT, code, 'off');
  });

  it('ten pauses during the first code, none during the last: one summed note, on the first code’s line', async () => {
    await a().setMode('owner', PROJECT, 'out_of_order', 'propose');
    await a().setMode('owner', PROJECT, 'blank_paragraphs', 'propose');
    const dd = d();
    const before = dd.sleep;
    const slept: number[] = [];
    dd.sleep = (ms: number) => (slept.push(ms), Promise.resolve());
    try {
      // The minute tier says wait 4 s ten times while the first page of the first code waits, then clears.
      const gov = w.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
      vi.spyOn(gov, 'estimate').mockImplementation(() => ({
        tiers: slept.length < 10 ? [{ tier: 'write-min', windowMs: 60_000, timeMs: 4_000 }] : [],
        operationTiers: [],
      }));
      const logged = vi.spyOn(dd.log, 'info');
      const run = await a().run(PROJECT, 'manual', { codes: new Set(['out_of_order', 'blank_paragraphs']) });
      expect(slept).toHaveLength(10);
      const s = run.summary ?? '';
      // The order of the registry: out_of_order first, blank_paragraphs last.
      expect(s).toMatch(
        /^out_of_order: \d+ pages? (\([^)]*\) )?\(paused 10 times for the minute tier, 40 s in all; longest 4 s\); blank_paragraphs: \d+ pages?$/,
      );
      expect(s.match(/paused/g) ?? []).toHaveLength(1);
      // Each single pause is in the run's log.
      expect(logged.mock.calls.filter((c) => String(c[1]).startsWith('automation: paused 4 s'))).toHaveLength(
        10,
      );
    } finally {
      dd.sleep = before;
    }
  });
});
