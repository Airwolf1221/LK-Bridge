/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- route JSON */
/**
 * DASH-11 (1): feedback beyond 100 entries. The list pages with `offset`; “Copy for a build brief” without a choice
 * sends the list's filter, and the brief holds every entry it matches up to `BRIEF_MAX`, saying how many it left out.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRIEF_MAX } from '../../src/admin/routes/wiki-feedback.js';
import { Feedback } from '../../src/wiki/feedback.js';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki, worldFor } from '../wiki/frozen/worlds.js';
import { startAdminStack, type AdminStack } from './helpers.js';

let stack: AdminStack;
let live: WikiService;

/** A made-up word for each number, so that no two reports share words and none is held back as similar. */
const word = (n: number, salt: string) => {
  let s = '';
  let x = n + 1;
  while (x > 0) {
    s += 'bcdfghjklmnpqrstvwxz'[x % 20];
    x = Math.floor(x / 20);
  }
  return `${salt}${s}o`;
};
const ENTRIES = BRIEF_MAX + 20;

beforeAll(async () => {
  stack = await startAdminStack({ env: { WIKI_ENABLED: 'true' } });
  const name = stack.runtime.projects.agentDefault().name;
  live = frozenWiki(worldFor('fixture', name));
  stack.runtime.wiki.attach(live);
  const log = new Feedback(live, name);
  for (let n = 0; n < ENTRIES; n++) {
    const r = log.report(
      {
        title: `${word(n, 'ti')} ${word(n, 'tu')}`,
        kind: n % 2 ? 'ergonomics' : 'defect',
        severity: 'friction',
        report: {
          did: { tool: `tool_${word(n, 'x')}` },
          happened: `${word(n, 'ha')} ${word(n, 'he')}.`,
          expected: `${word(n, 'ex')} ${word(n, 'ey')}.`,
          canon: { effect: 'none' },
          confidence: 'certain',
        },
      },
      { author: 'mcp:Claude desktop/writer' },
    );
    expect(r.filed).toBe(true);
  }
});

afterAll(async () => {
  stack.runtime.wiki.attach(null);
  live.close();
  await stack.close();
});

describe('DASH-11 feedback beyond 100 entries', () => {
  it('DASH-11 the list pages past the first 100, with the total', async () => {
    const first = await stack.get('/api/admin/wiki/feedback?limit=100');
    expect(first.json.total).toBe(ENTRIES);
    expect(first.json.entries).toHaveLength(100);
    const second = await stack.get('/api/admin/wiki/feedback?limit=100&offset=100');
    expect(second.json.entries).toHaveLength(100);
    expect(second.json.entries[0].entry).not.toBe(first.json.entries[0].entry);
    const last = await stack.get(`/api/admin/wiki/feedback?limit=100&offset=${ENTRIES - 5}`);
    expect(last.json.entries.map((e: { entry: string }) => e.entry).at(-1)).toBe('FB-001');
  });

  it('DASH-11 the brief covers every entry the filter matches, not only the first page', async () => {
    const r = await stack.post('/api/admin/wiki/feedback/brief', { filter: { kind: 'ergonomics' } });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ count: ENTRIES / 2, leftOut: 0 });
    expect(r.json.markdown).toContain(`# Feedback from the wiki (${ENTRIES / 2})`);
    expect(r.json.markdown).toContain('## FB-002 — ');
    expect(r.json.markdown).not.toContain('## FB-001 — ');
  });

  it('DASH-11 past the brief’s limit it says how many it left out', async () => {
    const r = await stack.post('/api/admin/wiki/feedback/brief', { filter: {} });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ count: BRIEF_MAX, leftOut: ENTRIES - BRIEF_MAX });
    // Newest first: the oldest are the ones left out.
    expect(r.json.markdown).toContain(`## FB-${String(ENTRIES).padStart(3, '0')} — `);
    expect(r.json.markdown).not.toContain('## FB-001 — ');
  });

  it('DASH-11 a filter is checked as the list’s is', async () => {
    expect(
      (await stack.post('/api/admin/wiki/feedback/brief', { filter: { status: 'nonsense' } })).status,
    ).toBe(400);
    expect((await stack.post('/api/admin/wiki/feedback/brief', { filter: 'all' })).status).toBe(400);
    expect(
      (await stack.post('/api/admin/wiki/feedback/brief', { filter: { tool: 'nothing_here' } })).status,
    ).toBe(400);
  });
});
