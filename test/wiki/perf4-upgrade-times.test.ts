/**
 * PERF-4 (issue #279, part 4): each start-up pass says how long it took, in whole milliseconds, in its report, its
 * stored report (beside its counts) and its start-up log line, so the owner can decide whether passes should ever move
 * to after the bridge is serving. Its counts are unchanged.
 */
import { describe, expect, it } from 'vitest';
import { startupPasses } from '../../src/wiki/startup.js';
import { runUpgrades, type Upgrade } from '../../src/wiki/upgrades.js';
import { freshWiki } from './helpers.js';

/** Two passes of the shape of UPGRADES': one that takes a measurable while, one that takes none. */
const SLOW: Upgrade = {
  name: 'perf4-slow',
  words: 'a pass that takes a while',
  run: () => {
    const until = performance.now() + 25;
    let spins = 0;
    while (performance.now() < until) spins++;
    return { spun: spins > 0 ? 1 : 0 };
  },
};
const QUICK: Upgrade = { name: 'perf4-quick', words: 'a pass with nothing to do', run: () => ({ done: 0 }) };

describe('PERF-4: start-up passes and their time', () => {
  it('PERF-4 each start-up pass reports its time', () => {
    const w = freshWiki();
    const reports = runUpgrades(w, [SLOW, QUICK]);
    expect(reports.map((r) => [r.name, r.counts])).toEqual([
      ['perf4-slow', { spun: 1 }],
      ['perf4-quick', { done: 0 }],
    ]);
    const [slow, quick] = reports;
    expect(slow!.ms).toBeGreaterThanOrEqual(25);
    expect(Number.isInteger(slow!.ms)).toBe(true);
    expect(quick!.ms).toBeGreaterThanOrEqual(0);
    expect(quick!.ms).toBeLessThan(25);
    // The stored report: the counts, and the time beside them.
    const stored = (name: string) =>
      JSON.parse(
        w.db
          .prepare<[string], { report: string }>('SELECT report FROM wiki_upgrades WHERE name = ?')
          .get(name)!.report,
      ) as Record<string, unknown>;
    expect(stored('perf4-slow')).toEqual({ spun: 1, ms: slow!.ms });
    expect(stored('perf4-quick')).toEqual({ done: 0, ms: quick!.ms });
    // Recorded: a second start runs neither.
    expect(runUpgrades(w, [SLOW, QUICK])).toEqual([]);
    w.close();
  });

  it('PERF-4 each start-up pass logs its time on its line', () => {
    const w = freshWiki();
    const lines: { obj: Record<string, unknown>; msg: string }[] = [];
    const log = {
      info: (obj: object, msg: string) => lines.push({ obj: obj as Record<string, unknown>, msg }),
      warn: (obj: object, msg: string) => lines.push({ obj: obj as Record<string, unknown>, msg }),
    };
    const r = startupPasses(w, log);
    expect(r.upgrades.length).toBeGreaterThan(0);
    for (const u of r.upgrades) {
      const line = lines.find((l) => l.obj.upgrade === u.name)!;
      expect(line, u.name).toBeDefined();
      expect(line.obj).toMatchObject({ ...u.counts, ms: u.ms });
      expect(line.msg).toBe(`wiki upgrade: ${u.words}`);
    }
    w.close();
  });
});
