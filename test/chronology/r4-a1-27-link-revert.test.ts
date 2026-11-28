/**
 * R4 A1-27 (ADR 0081 amendment 1, decision 3): the Revert of a chronology change that only recorded a link takes the
 * link off while it still pairs that row with that event. The check was made only when the Revert was planned: inside its
 * job, the record's completion removed whatever link the row had by then, so a re-link made in between was lost. Now the
 * removal itself names the event (`ChronologyStore.unlink` with the event id): a link to another event stays.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROJECT } from '../tools/helpers.js';
import { C, CAL, chronologyWorld, type ChronologyWorld } from './world.js';

type Obj = Record<string, unknown>;
const FOURTH = 'Fourth Arkonan Age';

let w: ChronologyWorld;
let writer: Client;
beforeAll(async () => {
  w = await chronologyWorld({
    env: { LK_TIER_LIMITS: JSON.stringify({ 'key-min': 5000, 'write-min': 2000 }) },
    limits: { 'key-min': 5000, 'write-min': 2000 },
  });
  writer = await w.stack.connect(w.stack.newToken('r4-a1-27-writer', 'write').token);
  // Two events tied with the row, so the agent chooses one (`event_id`), as in test/chronology/f12-link.test.ts.
  const tl = w.ages[FOURTH]!.timeline;
  const [harvest] = w.events(tl).filter((e: Obj) => e.name === 'The year of the long harvest');
  const list = w.liveEvents(tl);
  list.splice(
    list.findIndex((e) => e.id === (harvest as Obj).id),
    1,
  );
  const year = CAL.parser.parse('4A 881');
  for (const [i, name] of ['Harvest, one telling', 'Harvest, another telling'].entries())
    list.push({
      id: `a27lnk0${i}`,
      laneId: w.ages[FOURTH]!.lane,
      type: 'event',
      rank: `z${i}`,
      uri: `lk://resources/${C.resource}/docs/${w.ages[FOURTH]!.table}`,
      detail: 1,
      name,
      start: year.start,
    });
});
afterAll(() => w?.close());

const ROW = { date: '4A 881', description: 'The year of the long harvest' };
const store = () => w.stack.runtime.chronology.store;
const links = () => store().links(PROJECT, w.ages[FOURTH]!.table);

describe('the link-only Revert', () => {
  it('the store removes a link only while it still names the event', () => {
    const table = w.ages[FOURTH]!.table;
    const l = {
      age: FOURTH,
      tableDocumentId: table,
      rowId: 'a27row01',
      timelineDocumentId: 'tl',
      eventId: 'evA',
    };
    store().link(PROJECT, l);
    store().unlink(PROJECT, table, 'a27row01', 'evB');
    expect(links().find((x) => x.rowId === 'a27row01')?.eventId).toBe('evA');
    store().unlink(PROJECT, table, 'a27row01', 'evA');
    expect(links().find((x) => x.rowId === 'a27row01')).toBeUndefined();
  });

  it('a re-link made after the Revert was planned is kept', async () => {
    const r = await w.stack.call(writer, 'sync_timeline_event', {
      project: 'test',
      row: ROW,
      event_id: 'a27lnk00',
    });
    expect(r.body.status, r.text).toBe('linked');
    const jobId = String(r.body.jobId);
    expect((await w.stack.runtime.engine.wait(PROJECT, jobId, 20_000)).status).toBe('succeeded');
    const linked = links().find((l) => l.eventId === 'a27lnk00')!;
    expect(linked).toBeDefined();
    for (let i = 0; i < 100 && !w.stack.runtime.review.store.get(PROJECT, jobId); i++)
      await new Promise((res) => setTimeout(res, 20));
    // The Revert is planned (the row still linked to that event); before its job runs, the row is linked to the other.
    const engine = w.stack.runtime.engine;
    const submit = engine.submit.bind(engine);
    const spy = vi.spyOn(engine, 'submit').mockImplementation(async (req) => {
      if (req.origin.tool === 'job.revert') store().link(PROJECT, { ...linked, eventId: 'a27lnk01' });
      return submit(req);
    });
    try {
      const rv = await w.stack.runtime.reverts.revert('owner', PROJECT, jobId);
      expect(rv.status, JSON.stringify(rv)).toBe('submitted');
      if (rv.status !== 'submitted') return;
      const done = await engine.wait(PROJECT, rv.revertJobId, 20_000);
      expect(done.status, JSON.stringify(done.lastError)).toBe('succeeded');
    } finally {
      spy.mockRestore();
    }
    expect(links().find((l) => l.rowId === linked.rowId)?.eventId).toBe('a27lnk01');
  });
});
