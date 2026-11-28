/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- the service's seams */
/**
 * R4 A1-09 (docs/reviews/r4.md): a requested run joins a run in progress only when that run's codes cover the request
 * (ADR 0068 amendment 2.5: "Run automation now" still joins a pausing run that covers it). A request the run in
 * progress does not cover (the nightly run, or "Run automation now", during the chronology-only run an edit started)
 * runs once the current run ends, with every code, and records its own summary; requests that arrive meanwhile share
 * that one run.
 *
 * F10's world: the real stack, the Universal Chronology and the Arkona pack's governance against the mock LegendKeeper;
 * the chronology's repair is held at a gate so a run stays in progress.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { check, f10World, FOURTH, PROJECT, type F10World } from '../f10/world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let w: F10World;
beforeAll(async () => {
  w = await f10World();
  // A row of the Fourth Age without its event: the chronology codes have one finding to act on.
  const list = w.liveEvents(w.ages[FOURTH]!.timeline);
  list.splice(
    list.findIndex((e: any) => e.name === 'The Week of Lanterns'),
    1,
  );
  await check(w);
}, 120_000);
afterAll(async () => w.close());

const a = () => w.stack.runtime.automation;
const d = () => (a() as any).d;
afterEach(() => {
  vi.restoreAllMocks();
  a().store.setMode(PROJECT, 'out_of_order', 'off', 'owner');
  w.stack.db.prepare("DELETE FROM automation_run_items WHERE code LIKE 'chronology_%'").run();
});

/** The chronology's repair held until `release`: the run that makes it stays in progress. */
function holdRepair() {
  const chron = d().chronology as { repair: (...x: unknown[]) => Promise<unknown> };
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let held = 0;
  vi.spyOn(chron, 'repair').mockImplementation(async () => {
    held++;
    await gate;
    return { status: 'nothing_to_do', message: 'held by the test' };
  });
  return { release: () => release(), held: () => held };
}

describe('R4 A1-09: a run joins only a run that covers it', () => {
  it('"Run automation now" during a chronology-only run is not joined: it runs after it, with every code', async () => {
    a().store.setMode(PROJECT, 'out_of_order', 'propose', 'owner'); // a code outside the chronology's
    const h = holdRepair();
    const chronology = a().runChronology(PROJECT);
    await vi.waitFor(() => expect(h.held()).toBe(1), { timeout: 30_000, interval: 10 });
    const manual = a().run(PROJECT, 'manual');
    h.release();
    const [c, m] = await Promise.all([chronology, manual]);
    expect(c.trigger).toBe('chronology');
    expect(m.trigger).toBe('manual');
    expect(m.id).not.toBe(c.id);
    expect(m.startedAt).toBeGreaterThanOrEqual(c.finishedAt!);
    // The summary's line of out_of_order itself (not chronology_row_out_of_order's).
    expect(m.summary).toMatch(/(^|; )out_of_order: /);
    expect(c.summary).not.toMatch(/(^|; )out_of_order: /);
  });

  it('requests arriving during the narrower run share the one run made after it', async () => {
    a().store.setMode(PROJECT, 'out_of_order', 'propose', 'owner');
    const h = holdRepair();
    const chronology = a().runChronology(PROJECT);
    await vi.waitFor(() => expect(h.held()).toBe(1), { timeout: 30_000, interval: 10 });
    const nightly = a().run(PROJECT, 'nightly');
    const manual = a().run(PROJECT, 'manual');
    h.release();
    const [c, n, m] = await Promise.all([chronology, nightly, manual]);
    expect(n.id).not.toBe(c.id);
    expect(m.id).toBe(n.id);
  });

  it('a request the run in progress covers is joined: the chronology asked again, or "Run automation now" twice', async () => {
    const h = holdRepair();
    const first = a().run(PROJECT, 'manual');
    await vi.waitFor(() => expect(h.held()).toBe(1), { timeout: 30_000, interval: 10 });
    expect(a().run(PROJECT, 'manual')).toBe(first);
    const chronology = a().runChronology(PROJECT);
    h.release();
    const [r1, r2] = await Promise.all([first, chronology]);
    expect(r2.id).toBe(r1.id);
    expect(h.held()).toBe(1);
  });
});
