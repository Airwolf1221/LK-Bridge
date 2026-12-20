/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call -- parsed JSON tool results */
/**
 * W7a.2 (ADR 0145 decision 8): the bridge's own tools that stay beside the wiki's.
 *
 * - `calendar_date` reads the wiki's calendar (no LegendKeeper), and gives the same answers as the calendar engine for
 *   the same dates.
 * - `bridge_errors_recent` lists the caller's own failed calls from the tool-call log, and no one else's.
 * - `bridge_info` keeps LegendKeeper's frozen state and the wiki's, and lost the removed areas and the read-only block.
 * - A connection in primary is shown exactly the 43 tools: the bridge's five and the wiki's 38.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_DATE_STYLE } from '../../src/calendar/index.js';
import { calendarDateTool } from '../../src/mcp/tools/calendar-date.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { CAL } from '../chronology/world.js';
import { freshWiki, WIKI } from '../wiki/helpers.js';
import { startStack, type Stack } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

async function calendarDate(args: Record<string, unknown>, wiki = freshWiki()) {
  const tool = calendarDateTool(deps, () => wiki);
  const r = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
}

describe('calendar_date on the wiki’s calendar', () => {
  for (const date of [
    'Kumikas 1st, 1A 159',
    '4A 881',
    'Zahras 4A 367',
    'Kumikas 19th, 4A 100 - Meshaph 10th, 4A 102',
    'Jehet 11th - 18th, 4A 424',
    '4A 881 - 4A 900',
  ]) {
    it(`answers “${date}” as the calendar engine does`, async () => {
      const r = await calendarDate({ date });
      expect(r.isError, JSON.stringify(r.body)).toBe(false);
      const p = CAL.parser.parse(date, DEFAULT_DATE_STYLE);
      expect(r.body).toMatchObject({
        input: date,
        formatted: p.formatted,
        start: p.start,
        form: p.form,
        shape: p.shape,
        detail: p.detail,
        era: { abbr: p.era.abbr, name: p.era.name },
      });
    });
  }

  it('orders two dates by their minutes, never by the months’ names', async () => {
    const early = await calendarDate({ date: 'Kumikas 1st, 4A 100' });
    const late = await calendarDate({ date: 'Camue 1st, 4A 100' });
    expect(early.body.start).toBeLessThan(late.body.start);
  });

  it('converts minutes back to a date, and a KCY to its era years', async () => {
    const at = (await calendarDate({ date: 'Zahras 4A 367' })).body.start as number;
    const back = await calendarDate({ minutes: at, detail: 2 });
    expect(back.isError).toBe(false);
    expect(JSON.stringify(back.body)).toContain('4A 367');
    const kcy = await calendarDate({
      kcy: (await calendarDate({ date: '4A 881' })).body.kcy.start as number,
    });
    expect(kcy.isError).toBe(false);
  });

  it('refuses a date it cannot read, saying why', async () => {
    const r = await calendarDate({ date: 'Thirteenth of Nowhere, 9Z 1' });
    expect(r.isError).toBe(true);
    expect(r.body.error.message.length).toBeGreaterThan(10);
  });

  it('refuses plainly when the wiki is not open', async () => {
    const tool = calendarDateTool(deps, () => null);
    const r = await tool.handler(tool.inputSchema.parse({ date: '4A 881' }), CTX);
    expect(r.isError).toBe(true);
  });
});

describe('the running bridge in primary', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await startStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  }, 60_000);
  afterAll(async () => stack?.close());

  it('shows a connection exactly the 43 tools, none of them asking LegendKeeper for anything', async () => {
    const c = await stack.connect();
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(names).toHaveLength(43);
    expect(names.filter((n) => !n.startsWith('wiki_'))).toEqual([
      'bridge_errors_recent',
      'bridge_info',
      'bridge_job_status',
      'calendar_date',
      'list_projects',
    ]);
    for (const n of ['write_page', 'search', 'lk_api_read', 'upload_image', 'bridge_proposal_status'])
      expect(names).not.toContain(n);
    await c.close();
  });

  it('bridge_info keeps LegendKeeper’s frozen state and the wiki’s, and nothing of the removed areas', async () => {
    const c = await stack.connect();
    const info = await stack.call(c, 'bridge_info');
    expect(info.isError).toBe(false);
    expect(info.body.legendKeeper).toMatchObject({ state: 'frozen', canWrite: false });
    expect(info.body.wiki).toMatchObject({ state: 'live', primary: true, canWrite: true });
    for (const gone of [
      'readOnly',
      'writes',
      'automation',
      'stoppedJobs',
      'packs',
      'snapshots',
      'workstream',
    ])
      expect(info.body, gone).not.toHaveProperty(gone);
    expect(JSON.stringify(info.body.legendKeeper)).not.toMatch(/stoppedJobs|automation/);
    await c.close();
  });

  it('bridge_errors_recent lists the caller’s own failed calls, grouped or one row each, and no one else’s', async () => {
    const mine = await stack.connect(stack.newToken('errors-mine', 'write').token);
    const theirs = await stack.connect(stack.newToken('errors-theirs', 'write').token);
    // Two failures of mine (an unknown job, twice) and one of theirs.
    await stack.call(mine, 'bridge_job_status', { jobId: 'ib_nothing' });
    await stack.call(mine, 'bridge_job_status', { jobId: 'ib_nothing' });
    await stack.call(theirs, 'bridge_job_status', { jobId: 'ib_theirs' });

    const grouped = await stack.call(mine, 'bridge_errors_recent');
    expect(grouped.isError).toBe(false);
    expect(grouped.body.groups).toEqual([
      expect.objectContaining({ tool: 'bridge_job_status', code: 'JOB_NOT_FOUND', count: 2 }),
    ]);
    const rows = await stack.call(mine, 'bridge_errors_recent', { grouped: false });
    expect(rows.body.count).toBe(2);
    expect(rows.body.errors.every((e: { tool: string }) => e.tool === 'bridge_job_status')).toBe(true);

    const other = await stack.call(theirs, 'bridge_errors_recent', { grouped: false });
    expect(other.body.count).toBe(1);
    await mine.close();
    await theirs.close();
  });
});
