/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed JSON tool results */
/**
 * ADR 0038 amendment 1: a planned calendar migration. The owner shortens the early ages of the calendar (the eras
 * edited, their ids kept) and confirms the chronology again: every event after the first changed age now reads at
 * another date than its row. `update_timeline_event` with a new date goes ahead when the row and its event differ ONLY
 * in the date (row, KCY, event and counts in step, the event's id kept), and says so; an event whose name was edited in
 * the app still refuses; a call that gives no new date keeps the old rule; a dry run reports the same plan; and a row
 * whose old Date cell the shorter calendar cannot read (an Archon Age year now before the calendar begins) does not
 * block a call that gives a readable new date.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCalendar, formatKcy, DEFAULT_KCY_STYLE } from '../../src/calendar/index.js';
import { C, CAL, ORACLE, chronologyWorld, confirmChronology, type ChronologyWorld } from './world.js';

type Obj = Record<string, unknown>;
let w: ChronologyWorld;
let client: Client;
const call = (tool: string, args: Record<string, unknown>) =>
  w.stack.call(client, tool, { project: 'test', ...args });
const FOURTH = 'Fourth Arkonan Age';
const ARCHON = 'Archon Age';

// The shorter calendar: the First Arkonan Age 100,000 years shorter (every later era starts earlier) and the Archon Age
// 1,500,000 years shorter (it now begins at AA 488,119).
const YEAR = CAL.parser.parse('1A 2').start - CAL.parser.parse('1A 1').start;
const SHORTER = (() => {
  const def = structuredClone(ORACLE.calendar) as Obj & { positiveEras: Obj[]; negativeEra: Obj };
  def.positiveEras = def.positiveEras.map((e) =>
    (e.startsAt as number) > 0 ? { ...e, startsAt: (e.startsAt as number) - 100_000 * YEAR } : e,
  );
  def.negativeEra = { ...def.negativeEra, startsAt: (def.negativeEra.startsAt as number) + 1_500_000 * YEAR };
  def.version = 'shorter-early-ages';
  return def;
})();
const NEW = createCalendar(SHORTER);
const kcy = (date: string) => formatKcy(NEW.parser.parse(date).kcy, DEFAULT_KCY_STYLE);

const textOf = (c: Obj) =>
  (((c.children as Obj[])[0]?.content ?? []) as Obj[])
    .map((r) => (typeof r.text === 'string' ? r.text : ''))
    .join('');
/** A row's block id, by its description. */
const rowId = (age: string, description: string): string => {
  const table = (w.repo.blocks.get(w.ages[age]!.table)!.blocks as Obj[]).find((b) => b.kind === 'table')!;
  const row = (table.children as Obj[])
    .slice(1)
    .find((r) => textOf((r.children as Obj[])[0]!) === description)!;
  return row.id as string;
};
const eventNamed = (age: string, name: string) =>
  w.events(w.ages[age]!.timeline).find((e) => e.name === name);

beforeAll(async () => {
  w = await chronologyWorld({
    env: { LK_TIER_LIMITS: JSON.stringify({ 'key-min': 5000, 'write-min': 2000 }) },
    limits: { 'key-min': 5000, 'write-min': 2000 },
  });
  client = await w.stack.connect();
  // Events the bridge made (linked, their names in its records), synced under the old calendar.
  for (const [date, name, description] of [
    ['Kumikas 5th, 4A 700', 'Glass Tower', 'The Glass Tower is raised over the harbour'],
    ['Kumikas 9th, 4A 710', 'Copper Gate', 'The Copper Gate is closed against the east'],
    ['Kumikas 2nd, 4A 720', 'Salt Road', 'The Salt Road is paved to the coast'],
  ] as const) {
    const r = await call('create_timeline_event', { date, name, description });
    expect(r.body.status, r.text).toBe('written');
  }
  // The owner edits the calendar's eras in LegendKeeper and confirms the chronology again.
  for (const k of [...w.overrides.keys()]) if (k.source === '\\/calendars$') w.overrides.delete(k);
  w.overrides.set(/\/calendars$/, (req) =>
    req.method === 'GET'
      ? { status: 200, body: { data: [SHORTER], hasMore: false, nextCursor: null } }
      : undefined,
  );
  await confirmChronology(w);
});
afterAll(async () => w?.close());

describe('update_timeline_event during a calendar migration (ADR 0038 amendment 1)', () => {
  it('a call that gives no new date is still refused (CHRONOLOGY_DRIFT): sync_timeline_event repairs that', async () => {
    const r = await call('update_timeline_event', {
      event: { date: 'Kumikas 5th, 4A 700', description: 'The Glass Tower is raised over the harbour' },
      name: 'The Glass Tower',
    });
    expect(r.body.error?.code, r.text).toBe('CHRONOLOGY_DRIFT');
  });

  it('a new date: the dry run and the write report the same plan; row, KCY, event and counts in step, the id kept', async () => {
    const before = eventNamed(FOURTH, 'Glass Tower')!;
    const count = w.count(FOURTH);
    const args = {
      event: { date: 'Kumikas 5th, 4A 700', description: 'The Glass Tower is raised over the harbour' },
      date: 'Kumikas 6th, 4A 700',
    };
    const dry = await call('update_timeline_event', { ...args, dryRun: true });
    expect(dry.body.status, dry.text).toBe('dry_run');
    expect(dry.body.dateDrift).toMatchObject({ rowDate: 'Kumikas 5th, 4A 700' });
    expect(dry.body.dateDrift.note).toMatch(
      /^The event’s earlier date \(.+\) differed from its row \(Kumikas 5th, 4A 700\); both are now set from the new date\.$/,
    );
    // Nothing written by the dry run.
    expect(eventNamed(FOURTH, 'Glass Tower')!.start).toBe(before.start);

    const r = await call('update_timeline_event', args);
    expect(r.body.status, r.text).toBe('written');
    expect(r.body.verified).toBe(true);
    for (const k of ['steps', 'changes', 'dateDrift', 'event']) expect(r.body[k], k).toEqual(dry.body[k]);

    expect(w.rows(FOURTH)).toContain(
      `Kumikas 6th, 4A 700 | The Glass Tower is raised over the harbour | ${kcy('Kumikas 6th, 4A 700')}`,
    );
    expect(kcy('Kumikas 6th, 4A 700')).not.toBe(formatKcy(CAL.parser.parse('4A 700').kcy, DEFAULT_KCY_STYLE));
    const after = eventNamed(FOURTH, 'Glass Tower')!;
    expect(after.id).toBe(before.id);
    expect(after).toMatchObject({ start: NEW.parser.parse('Kumikas 6th, 4A 700').start, detail: 3 });
    expect(w.count(FOURTH)).toBe(count);
  });

  it('the row’s own date with a KCY the calendar no longer gives is written, the KCY recomputed', async () => {
    const before = eventNamed(FOURTH, 'Salt Road')!;
    const r = await call('update_timeline_event', {
      event: { date: 'Kumikas 2nd, 4A 720', description: 'The Salt Road is paved to the coast' },
      date: 'Kumikas 2nd, 4A 720',
    });
    expect(r.body.status, r.text).toBe('written');
    expect(w.rows(FOURTH)).toContain(
      `Kumikas 2nd, 4A 720 | The Salt Road is paved to the coast | ${kcy('Kumikas 2nd, 4A 720')}`,
    );
    const after = eventNamed(FOURTH, 'Salt Road')!;
    expect(after.id).toBe(before.id);
    expect(after.start).toBe(NEW.parser.parse('Kumikas 2nd, 4A 720').start);
  });

  it('an event whose name was edited in the app still refuses, a dry run too: nothing is written', async () => {
    const live = w.liveEvents(w.ages[FOURTH]!.timeline).find((e) => e.name === 'Copper Gate')!;
    live.name = 'The Brass Door';
    const rows = w.rows(FOURTH);
    for (const dryRun of [true, false]) {
      const r = await call('update_timeline_event', {
        event: { date: 'Kumikas 9th, 4A 710', description: 'The Copper Gate is closed against the east' },
        date: 'Kumikas 10th, 4A 710',
        dryRun,
      });
      expect(r.body.error?.code, r.text).toBe('CHRONOLOGY_DRIFT');
      expect(r.body.error.fields).toEqual(['name']);
      expect(r.body.error.message).toContain('the bridge wrote “Copper Gate”');
    }
    expect(w.rows(FOURTH)).toEqual(rows);
    expect(eventNamed(FOURTH, 'The Brass Door')!.start).toBe(live.start);
  });

  it('an event whose link was changed in the app still refuses', async () => {
    const tl = w.ages[FOURTH]!.timeline;
    const live = w.liveEvents(tl).find((e) => e.name === 'The Week of Lanterns')!;
    const uri = live.uri;
    live.uri = `lk://resources/${C.plans}/docs/${w.planTimeline}`;
    try {
      const r = await call('update_timeline_event', {
        event: { date: 'Jehet 11th - 18th, 4A 424', description: 'The Week of Lanterns' },
        date: 'Jehet 12th - 19th, 4A 424',
      });
      expect(r.body.error?.code, r.text).toBe('CHRONOLOGY_DRIFT');
      expect(r.body.error.fields).toEqual(['link']);
    } finally {
      live.uri = uri;
    }
  });

  it('an event the app made, paired by its name, goes ahead with a new date', async () => {
    const before = eventNamed(FOURTH, 'The Week of Lanterns')!;
    const r = await call('update_timeline_event', {
      event: { date: 'Jehet 11th - 18th, 4A 424', description: 'The Week of Lanterns' },
      date: 'Jehet 12th - 19th, 4A 424',
    });
    expect(r.body.status, r.text).toBe('written');
    const after = eventNamed(FOURTH, 'The Week of Lanterns')!;
    expect(after.id).toBe(before.id);
    const want = NEW.parser.parse('Jehet 12th - 19th, 4A 424');
    expect(after).toMatchObject({ start: want.start, end: want.end, detail: 3 });
  });

  it('a row whose old date the shorter calendar cannot read does not block a readable new date', async () => {
    const id = rowId(ARCHON, 'The Archon Concord is sealed');
    const before = eventNamed(ARCHON, 'The Archon Concord is sealed')!;
    const count = w.count(ARCHON);
    // No new date: refused as before.
    const no = await call('update_timeline_event', {
      event: { row_id: id, age: ARCHON },
      name: 'The Concord',
    });
    expect(no.body.error?.code, no.text).toBe('CHRONOLOGY_DRIFT');
    const r = await call('update_timeline_event', { event: { row_id: id, age: ARCHON }, date: 'AA 400,000' });
    expect(r.body.status, r.text).toBe('written');
    expect(r.body.dateDrift).toMatchObject({ rowDate: 'AA 1,000,000' });
    expect(w.rows(ARCHON)).toContain(`AA 400,000 | The Archon Concord is sealed | ${kcy('AA 400,000')}`);
    const after = eventNamed(ARCHON, 'The Archon Concord is sealed')!;
    expect(after.id).toBe(before.id);
    expect(after).toMatchObject({ start: NEW.parser.parse('AA 400,000').start, detail: 1 });
    expect(w.count(ARCHON)).toBe(count);
  });
});
