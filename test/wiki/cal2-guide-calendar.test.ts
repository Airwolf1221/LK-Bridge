/**
 * CAL-2 (#306): `wiki_guide` topic time gave the year as 716 days long after the calendar had 768 (CAL-1, #305),
 * because the sentence was typed into the guide. It now comes from the wiki's own calendar when the guide is asked for:
 * the day's hours, the year's days and months, the week's days, and, only when a year is a whole number of weeks, that a
 * date keeps its weekday every year.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { CALENDAR_LENGTHS, WIKI_GUIDE, wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { WikiService } from '../../src/wiki/service.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { ARKONA_CALENDAR, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  toolsVersion: { version: { id: 'f00dcafe', tools: 40, build: '1.0.2+abc1234' }, listed: null },
} as never;

type Month = { name: string; length: number; interval?: number };
const MONTHS = ARKONA_CALENDAR.months as Month[];

/** The oracle fixture's calendar, as it was: 716 days, Highsun, Redfall and Frostmoot of four days each. */
const YEAR_716 = ARKONA_CALENDAR;
/** CAL-1 (ADR 0163): Highsun and Redfall of thirty days, a year of 768 days, 96 eight-day weeks. */
const YEAR_768 = {
  ...ARKONA_CALENDAR,
  months: MONTHS.map((m) => (m.name === 'Highsun' || m.name === 'Redfall' ? { ...m, length: 30 } : m)),
};

function wikiWith(calendar: unknown): WikiService {
  let t = Date.UTC(2026, 11, 25);
  const svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(1),
    liveChecks: false,
  });
  svc.createWiki(WIKI, 'Arkona', calendar);
  return svc;
}

async function timeTopic(svc: WikiService | null): Promise<string> {
  const tools = new Map<string, McpToolProvider>(
    wikiWriteTools(deps, () => svc, { mode: 'primary' }).map((x) => [x.name, x]),
  );
  const tool = tools.get('wiki_guide')!;
  const r = await tool.handler(tool.inputSchema.parse({ topic: 'time' }), CTX);
  expect(r.isError === true).toBe(false);
  const body = JSON.parse((r.content[0] as { text: string }).text.split('\n')[0]!) as { guide: string };
  return body.guide;
}

describe('CAL-2: the time guide reads the calendar', () => {
  it('CAL-2 the guide’s year comes from the calendar', async () => {
    expect(MONTHS.reduce((n, m) => n + m.length, 0)).toBe(716);
    const old = await timeTopic(wikiWith(YEAR_716));
    expect(old).toContain(
      'Arkona’s day has 30 hours (0–29) of 60 minutes of 60 seconds; its year 716 days in 21 months; its week eight days.',
    );
    const now = await timeTopic(wikiWith(YEAR_768));
    expect(now).toContain(
      'Arkona’s day has 30 hours (0–29) of 60 minutes of 60 seconds; its year 768 days in 21 months; its week eight days, so a date keeps its weekday every year.',
    );
    expect(now).not.toContain('716');
    // Nothing else in the topic changes, and it stays as short as it was: the 716-day text is the old one, word for
    // word, and the 768-day one longer by the weekday's clause alone.
    const before = WIKI_GUIDE.time!.replace(
      CALENDAR_LENGTHS,
      'Arkona’s day has 30 hours (0–29) of 60 minutes of 60 seconds; its year 716 days in 21 months; its week eight days.',
    );
    expect(old).toBe(before);
    expect(now.length - before.length).toBe(', so a date keeps its weekday every year'.length);
    for (const text of [old, now]) {
      expect(text).not.toContain(CALENDAR_LENGTHS);
      expect(text.startsWith('Use the world’s calendar at known precision')).toBe(true);
      expect(text).toContain('Topic order: names in order, periods, overlaps, as-of.');
    }
  });

  it('CAL-2 the guide says a date keeps its weekday only when it does', async () => {
    // 716 days is 89½ weeks: a date moves four weekdays a year.
    expect(await timeTopic(wikiWith(YEAR_716))).not.toMatch(/keeps its weekday/);
    expect(await timeTopic(wikiWith(YEAR_768))).toMatch(/keeps its weekday every year/);
    // A year whose length varies (a month that comes every fourth year) never claims it, even when its usual year is
    // a whole number of weeks.
    const sometimes = {
      ...YEAR_768,
      months: [...YEAR_768.months, { id: 'leapmonth', name: 'Leapmoot', length: 8, interval: 4 }],
    };
    const varying = await timeTopic(wikiWith(sometimes));
    expect(varying).toContain('its year 768 days in 21 months (some years more)');
    expect(varying).not.toMatch(/keeps its weekday/);
  });

  it('CAL-2 without a wiki the topic leaves the sentence out rather than guess', async () => {
    const text = await timeTopic(null);
    expect(text).not.toContain(CALENDAR_LENGTHS);
    expect(text).not.toMatch(/its year \d+ days/);
    expect(text).toContain(
      'calendar_date reads and orders them (never assume the months’ order). Recurring:',
    );
  });
});
