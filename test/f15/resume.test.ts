/**
 * v3 F15 (ADR 0090): a split stopped at every step resumes with nothing lost and nothing doubled. Each case is a fresh
 * world: the split stops after one of its phases (the test's hook), or part-way through one (a LegendKeeper write that
 * fails: an event's link, a Main row, a row's delete), is resumed by the owner, and ends complete with the same rows,
 * each once in its part, every event pointing to its row's part, the Main rows and counts right, and a clean check.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SPLIT_PHASES } from '../../src/chronology/split-run.js';
import { partsOf } from '../../src/chronology/parts.js';
import { f15World, FOURTH, intact, PROJECT, type F15World } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

let w: F15World | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const finish = async (world: F15World, stop: (world: F15World) => void) => {
  const ch = world.stack.runtime.chronology;
  const before = world.rowsOf(world.ages[FOURTH]!.table);
  const mainBefore = world.mainRows().length;
  stop(world);
  const stopped = await world.split();
  delete ch.splitHooks.afterPhase;
  expect(stopped.state, stopped.error ?? '').toBe('stopped');
  expect(ch.splitting(PROJECT).has(FOURTH)).toBe(true);
  // Every document stays readable meanwhile: the chronology is still ready (the age waits).
  expect(ch.readiness(PROJECT).ok).toBe(true);
  const done = await world.resume(stopped.id);
  expect(done.state, done.error ?? '').toBe('complete');
  expect(partsOf(world.age())).toHaveLength(3);
  expect(intact(world, before)).toEqual([]);
  // Exactly two new Main rows, and two new documents (a create retried never makes a second).
  expect(world.mainRows()).toHaveLength(mainBefore + 2);
  const named = [...world.repo.docs.values()].filter(
    (d) => d.deletedAt === null && d.name.startsWith(`${FOURTH} - Table`),
  );
  expect(named.map((d) => d.name).sort()).toEqual([
    'Fourth Arkonan Age - Table (4A 1 to 4A 100)',
    'Fourth Arkonan Age - Table (4A 101 to 4A 423)',
    'Fourth Arkonan Age - Table (4A 424 onwards)',
  ]);
  expect(await world.check()).toEqual([]);
  return { stopped, done };
};

describe('a split stopped after each phase resumes with no loss and no duplicate', () => {
  for (const phase of SPLIT_PHASES.filter((p) => p !== 'done')) {
    it(`stopped after “${phase}”`, async () => {
      w = await f15World();
      const { stopped } = await finish(w, (world) => {
        world.stack.runtime.chronology.splitHooks.afterPhase = (p) => {
          if (p === phase) throw new Error(`stopped by the test after ${phase}`);
        };
      });
      expect(stopped.error).toContain(phase);
    });
  }
});

describe('a split stopped part-way through a phase resumes with no loss and no duplicate', () => {
  it('an event’s link that failed (some events already repointed)', async () => {
    w = await f15World();
    await finish(w, (world) => {
      world.stack.runtime.chronology.splitHooks.batch = 2;
      world.failAt('updateEvent', 3);
    });
  });

  it('a Main row that failed to insert (the other already in)', async () => {
    w = await f15World();
    await finish(w, (world) => world.failAt('insertBlock', 1));
  });

  it('a row’s delete from the original that failed (some already gone)', async () => {
    w = await f15World();
    await finish(w, (world) => {
      world.stack.runtime.chronology.splitHooks.batch = 2;
      world.failAt('deleteBlock', 3);
    });
  });

  it('the Main count of the original that failed to update', async () => {
    w = await f15World();
    await finish(w, (world) => world.failAt('updateBlock', 0));
  });
});

describe('a resumed split that has nothing left to do', () => {
  it('a complete split resumed again changes nothing', async () => {
    w = await f15World();
    const rec = await w.split();
    expect(rec.state).toBe('complete');
    const snapshot = JSON.stringify([...w.repo.blocks.entries()]);
    expect(() => w!.stack.runtime.chronology.resumeSplit('owner', PROJECT, rec.id)).toThrow(/complete/);
    expect(JSON.stringify([...w.repo.blocks.entries()])).toBe(snapshot);
  });
});
