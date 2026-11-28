/**
 * R4 A7-03: Revert rebuilds a calendar (`updateCalendar`) and a board's content (`replaceBoardContent`) whole. A field
 * LegendKeeper returns that the vendored spec does not define (API drift) is carried into that write, so the Revert
 * does not reset it; the registry checks the write without it, and LegendKeeper is the judge of it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';
import { factsWorld, type FactsWorld } from '../facts/world.js';
import { PROJECT } from '../tools/helpers.js';
import { writeAgent, type Agent } from './r2-writescope/helpers.js';

let w: FactsWorld;
let a: Agent;

const board = {
  version: 1,
  shapes: [
    {
      id: 'shape:1',
      type: 'geo',
      parentId: 'page:1',
      index: 'a1',
      props: { geo: 'rectangle', text: 'Miyabi' },
    },
  ] as unknown[],
};
let boardPut: Record<string, unknown> | null = null;
const boardView = () => ({
  version: `bv${board.version}`,
  schema: { schemaVersion: 2 },
  pages: [{ id: 'page:1', name: 'Plot', index: 'a1' }],
  shapes: structuredClone(board.shapes),
  bindings: [],
  assets: [],
});
let calendarVersion = 1;
let storedCalendar: Record<string, unknown> | null = null;
let calendarPut: Record<string, unknown> | null = null;

beforeAll(async () => {
  w = await factsWorld({
    env: { LK_TIER_LIMITS: JSON.stringify({ 'key-min': 5000, 'write-min': 2000 }) },
    limits: { 'key-min': 5000, 'write-min': 2000 },
  });
  a = await writeAgent(w, 'r4-a7-03-agent');
  w.overrides.set(new RegExp(`/resources/board001/docs/${w.docs.board}/board$`), (req: MockRequest) => {
    if (req.method === 'GET')
      return { status: 200, body: boardView(), headers: { etag: `"bv${board.version}"` } };
    if (req.method === 'PUT') {
      if (req.headers['if-match'] !== `bv${board.version}`)
        return { status: 412, body: { code: 'VERSION_MISMATCH', message: 'stale' } };
      boardPut = structuredClone(req.body) as Record<string, unknown>;
      board.shapes = (req.body as { shapes: unknown[] }).shapes;
      board.version++;
      return { status: 200, body: boardView() };
    }
    return undefined;
  });
  w.overrides.set(/\/calendars\/rp86pkdr$/, (req: MockRequest): MockResponse | undefined => {
    if (req.method !== 'PUT') return undefined;
    calendarPut = structuredClone(req.body) as Record<string, unknown>;
    calendarVersion++;
    storedCalendar = { id: 'rp86pkdr', ...(req.body as object), version: `cv${calendarVersion}` };
    return { status: 200, body: storedCalendar };
  });
  w.overrides.set(/\/calendars\/?$/, (req: MockRequest): MockResponse | undefined =>
    req.method === 'GET' && storedCalendar ? { status: 200, body: { data: [storedCalendar] } } : undefined,
  );
}, 60_000);
afterAll(async () => w?.close());

const call = (tool: string, args: Record<string, unknown>) => w.stack.call(a.client, tool, args);

async function revert(jobId: string) {
  const rt = w.stack.runtime;
  await rt.engine.wait(PROJECT, jobId, 20_000);
  const r = await rt.reverts.revert('owner', PROJECT, jobId);
  expect(r.status, JSON.stringify(r)).toBe('submitted');
  if (r.status !== 'submitted') return null;
  return rt.engine.wait(PROJECT, r.revertJobId, 25_000);
}

describe('R4 A7-03: a Revert that rebuilds an entity whole keeps what the spec does not define', () => {
  it('a calendar: the field LegendKeeper returns is carried into the updateCalendar', async () => {
    const r = await call('lk_api_write', {
      operationId: 'updateCalendar',
      params: {
        path: { calendarId: 'rp86pkdr' },
        body: {
          name: 'Kumikan Epochal',
          hasZeroYear: false,
          maxMinutes: 1000000,
          leapDays: [],
          epochWeekday: 0,
          months: [{ id: 'm0', name: 'Only', length: 1, isIntercalary: false, interval: 1, offset: 0 }],
          weekdays: [{ id: 'w1', name: 'Day' }],
          hoursInDay: 1,
          minutesInHour: 1,
          positiveEras: [{ id: 'e1', name: 'Era', abbr: 'E', startsAt: 0, resetMode: 'none' }],
        },
      },
    });
    expect(typeof r.body.jobId, r.text).toBe('string');
    // LegendKeeper now returns a field on a calendar that the vendored spec does not define.
    w.stack.mock.drift = { Calendar: { colour: 'teal' } };
    try {
      const job = await revert(String(r.body.jobId));
      expect(job?.status, JSON.stringify(job?.lastError ?? null)).toBe('succeeded');
      expect(calendarPut).toMatchObject({ colour: 'teal' });
      expect((calendarPut!.months as unknown[]).length).toBeGreaterThan(1);
    } finally {
      w.stack.mock.drift = undefined;
    }
  });

  it('a board: the content’s field the spec does not define is carried into the replaceBoardContent', async () => {
    w.stack.mock.drift = { BoardContent: { theme: 'dusk' } };
    try {
      const r = await call('lk_api_write', {
        operationId: 'replaceBoardContent',
        params: { path: { resourceId: 'board001', documentId: w.docs.board }, body: { shapes: [] } },
      });
      expect(typeof r.body.jobId, r.text).toBe('string');
      expect(boardPut).toEqual({ shapes: [] });
      const job = await revert(String(r.body.jobId));
      expect(job?.status, JSON.stringify(job?.lastError ?? null)).toBe('succeeded');
      expect(boardPut).toMatchObject({ theme: 'dusk' });
      expect((boardPut!.shapes as unknown[]).length).toBe(1);
    } finally {
      w.stack.mock.drift = undefined;
    }
  });
});
