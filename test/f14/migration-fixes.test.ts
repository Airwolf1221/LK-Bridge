/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- tool results and LK blocks are untyped JSON */
/**
 * v3 F14 (ADR 0084, Part E): the small chronology fixes from the 28 to 29 November migration, each on the chronology
 * world (the real stack, the Universal Chronology against the mock LegendKeeper):
 *
 * - E1: a confirmed chronology whose age's table document changed (a copied table, its row ids kept): its links and
 *   table-only marks move to the new document for every row id there, in the confirmation's transaction; the screen
 *   says how many moved and how many had no row.
 * - E2: a table document that cannot be read is "gone, or not yet in the tree", never "has no table".
 * - E3: "This is row N's event": candidates by name and date; confirming records the link; the next check pairs them
 *   and the date mismatch is the existing fix's.
 * - E4: updateEvent with end: null is refused with the supported way; the supported way makes a single day.
 * - E5: a single-day row and a same-day range event are a shape mismatch, and the fix makes the event a single day.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildModels } from '../discover/world.js';
import { C, chronologyWorld, type ChronologyWorld } from '../chronology/world.js';
import { ownerClient } from '../consistency/world.js';
import { PROJECT } from '../tools/helpers.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

type Obj = Record<string, any>;
const FOURTH = 'Fourth Arkonan Age';
let w: ChronologyWorld;
let client: Awaited<ReturnType<ChronologyWorld['stack']['connect']>>;
const call = (tool: string, args: Record<string, unknown>) => w.stack.call(client, tool, args);
const ch = () => w.stack.runtime.chronology;
const rowsOf = (doc: string): Obj[] => {
  const table = (w.repo.blocks.get(doc)!.blocks as Obj[]).find((b) => b.kind === 'table')!;
  return (table.children as Obj[]).slice(1);
};
const lastFindings = () => ch().store.lastCheck(PROJECT)!.findings;

beforeAll(async () => {
  w = await chronologyWorld();
  client = await w.stack.connect();
});
afterAll(async () => {
  await w?.close();
});

describe('E4: an event’s end cannot be cleared with updateEvent', () => {
  it('lk_api_write and lk_api_batch refuse end: null with the supported way, before any request', async () => {
    const tl = w.ages[FOURTH]!.timeline;
    const ev = w.events(tl).find((e) => e.end !== undefined && e.end !== null)!;
    const n = w.stack.mock.calls.length;
    const path = { resourceId: C.resource, documentId: tl, eventId: String(ev.id) };
    const one = await call('lk_api_write', {
      project: 'test',
      operationId: 'updateEvent',
      params: { path, body: { end: null } },
    });
    expect(one.isError).toBe(true);
    expect((one.body as Obj).error.code).toBe('EVENT_END_NOT_CLEARABLE');
    expect((one.body as Obj).error.message).toMatch(/sync_timeline_event|deleteEvent then createEvent/);
    const batch = await call('lk_api_batch', {
      project: 'test',
      calls: [{ operationId: 'updateEvent', params: { path, body: { end: null } } }],
    });
    expect((batch.body as Obj).error.code).toBe('EVENT_END_NOT_CLEARABLE');
    expect(w.stack.mock.calls.length).toBe(n);
  });
});

describe('E5: a same-day range is not a single day', () => {
  it('is reported as a shape mismatch, and the fix makes the event a single day', async () => {
    const tl = w.ages[FOURTH]!.timeline;
    const live = w.liveEvents(tl);
    const ev = live.find((e) => String(e.name).startsWith('The Divine System'))!;
    ev.end = ev.start; // a range from that day to that same day, as the app can store it
    await ch().check(PROJECT, 'manual', 'P1');
    const f = lastFindings().find(
      (x) => x.kind === 'date_mismatch' && (x.detail as Obj)?.sameDayRange === true,
    );
    expect(f, JSON.stringify(lastFindings().map((x) => x.message))).toBeDefined();
    expect((f!.detail as Obj).shapeChange).toBe('range → single day');
    const r = await ch().proposeFix(
      'owner',
      PROJECT,
      { age: FOURTH, rowId: String((f!.detail as Obj).rowId), confirmShapeChange: true },
      { ownerConfirmed: true },
    );
    expect(r.status).toBe('job_submitted');
    const job = await w.stack.runtime.engine.wait(PROJECT, (r as { jobId: string }).jobId, 30_000);
    expect(job.status, JSON.stringify(job)).toBe('succeeded');
    const after = w.liveEvents(tl).find((e) => String(e.name).startsWith('The Divine System'))!;
    expect(after.end === undefined || after.end === null).toBe(true);
    await ch().check(PROJECT, 'manual', 'P1');
    expect(lastFindings().some((x) => (x.detail as Obj)?.sameDayRange === true)).toBe(false);
  });
});

describe('E3: “This is row N’s event”', () => {
  it('offers the rows nearest by name and date; confirming records the link; the check then pairs them', async () => {
    const tl = w.ages[FOURTH]!.timeline;
    const lane = w.ages[FOURTH]!.lane;
    const cal = ch().calendar(PROJECT)!;
    const start = cal.parser.parse('Kumikas 5th, 4A 700').start;
    w.liveEvents(tl).push({
      id: 'orphan01',
      laneId: lane,
      type: 'event',
      name: 'Lanterns lit across the harbour',
      start,
      detail: 3,
      formattedStart: cal.engine.format(start, 3),
    });
    await ch().check(PROJECT, 'manual', 'P1');
    const f = lastFindings().find(
      (x) => x.kind === 'event_without_row' && (x.detail as Obj)?.eventId === 'orphan01',
    );
    expect(f).toBeDefined();
    const owner = ownerClient(w);
    const c = await owner.get(
      `/chronology/event-rows?project=${PROJECT}&age=${encodeURIComponent(FOURTH)}&eventId=orphan01`,
    );
    expect(c.status, JSON.stringify(c.json)).toBe(200);
    const first = c.json.candidates[0];
    expect(first.description).toBe('The Week of Lanterns');
    expect(first.sharedWords).toContain('lanterns');
    const r = await owner.post('/chronology/event-row', {
      confirm: true,
      project: PROJECT,
      age: FOURTH,
      eventId: 'orphan01',
      rowId: first.rowId,
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(
      ch()
        .store.links(PROJECT)
        .some((l) => l.eventId === 'orphan01' && l.rowId === first.rowId),
    ).toBe(true);
    await ch().check(PROJECT, 'manual', 'P1');
    expect(
      lastFindings().some((x) => (x.detail as Obj)?.eventId === 'orphan01' && x.kind === 'event_without_row'),
    ).toBe(false);
    const mismatch = lastFindings().find(
      (x) => x.kind === 'date_mismatch' && (x.detail as Obj)?.eventId === 'orphan01',
    );
    expect(mismatch).toBeDefined();
    expect((mismatch!.detail as Obj).pairedBy).toBe('link');
  });
});

describe('E1 and E2: a replaced table document', () => {
  it('E1: links and table-only marks follow the copy, row by row; the confirm screen says how many', async () => {
    const age = w.ages[FOURTH]!;
    const old = age.table;
    const rows = rowsOf(old);
    const r0 = String(rows[0]!.id);
    const r1 = String(rows[1]!.id);
    const store = ch().store;
    store.link(PROJECT, {
      age: FOURTH,
      tableDocumentId: old,
      rowId: r0,
      timelineDocumentId: age.timeline,
      eventId: 'evcopy01',
    });
    store.link(PROJECT, {
      age: FOURTH,
      tableDocumentId: old,
      rowId: 'nosuchrow',
      timelineDocumentId: age.timeline,
      eventId: 'evcopy02',
    });
    store.markTableOnly(PROJECT, {
      tableDocumentId: old,
      rowId: r1,
      age: FOURTH,
      texts: { description: 'x', date: 'y', kcy: 'z' },
      reason: 'test',
      by: 'owner',
    });
    // The table copied to a new document (its row ids kept), the old one removed: as the 29 November copy.
    const copy = w.repo.outside.addDocument(C.resource, `${FOURTH} - Table`, 'page');
    w.repo.blocks.set(copy.id, structuredClone(w.repo.blocks.get(old)!));
    w.repo.outside.deleteDocument(old);
    // E2: while the tree is stale (it still lists the old document), the check reads it: gone, not "has no table".
    await ch().check(PROJECT, 'manual', 'P1');
    const nf = lastFindings().find((x) => x.kind === 'not_found' && x.age === FOURTH);
    expect(nf, JSON.stringify(lastFindings().filter((x) => x.kind === 'not_found'))).toBeDefined();
    expect(nf!.message).toMatch(/could not be read: it is gone, or not yet in the repository tree/);
    expect(nf!.message).not.toMatch(/has no table with the columns/);
    buildModels(w.stack, w.repo, w.assets);
    // The owner points the Main row's table link at the copy (E2's advice), then reads and confirms again.
    const main = w.repo.blocks.get(w.mainDoc)!;
    w.repo.blocks.set(w.mainDoc, {
      version: main.version + 1,
      blocks: JSON.parse(JSON.stringify(main.blocks).split(old).join(copy.id)),
    });
    const found = await ch().lookup(PROJECT);
    expect(found.proposed, JSON.stringify(found.problems)).not.toBeNull();
    let moved: Obj[] = [];
    // As the confirm route does: the new document's row ids (one read), then the confirmation.
    const ids = await ch().tableRowIds(PROJECT, [copy.id]);
    expect(ids.get(copy.id)?.has(r0)).toBe(true);
    ch().update('owner', PROJECT, found.proposed, {
      rowIds: ids as Map<string, ReadonlySet<string>>,
      moved: (m) => {
        moved = [...m];
      },
    });
    expect(moved).toEqual([
      // Two links: this test's and E3's (the orphan event linked to its row).
      expect.objectContaining({ age: FOURTH, from: old, to: copy.id, links: 2, tableOnly: 1, noRow: 1 }),
    ]);
    const links = store.links(PROJECT, copy.id);
    expect(links.some((l) => l.rowId === r0 && l.eventId === 'evcopy01')).toBe(true);
    expect(store.tableOnlyMark(PROJECT, copy.id, r1)).not.toBeNull();
    // The record with no row stays where it was.
    expect(store.links(PROJECT, old).map((l) => l.rowId)).toEqual(['nosuchrow']);
  });
});
