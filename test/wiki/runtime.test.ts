/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W2a (ADR 0105): the wiki in the running bridge (the tool stack against the mock LegendKeeper). With `WIKI_ENABLED`
 * the seven `wiki_` tools are registered and answer over MCP with the same token as every other tool, once the server
 * attaches the wiki; they make no LegendKeeper request. Without it they are not there at all.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WikiService } from '../../src/wiki/service.js';
import { startStack, type Stack } from '../tools/helpers.js';
import { ARKONA_CALENDAR } from './helpers.js';

const WIKI_TOOLS = [
  'wiki_entity',
  'wiki_read',
  'wiki_search',
  'wiki_as_of',
  'wiki_impact',
  'wiki_why',
  'wiki_open_questions',
  'wiki_findings',
];
const WIKI_WRITE_TOOLS = [
  'wiki_revision',
  'wiki_edit',
  'wiki_set_facts',
  'wiki_create',
  'wiki_rename',
  'wiki_rehome',
  'wiki_merge',
  'wiki_delete',
  'wiki_revert',
  'wiki_workstream',
  'wiki_ask',
  'wiki_ruling',
  // W5a.3 (ADR 0139): it imports art too.
  'wiki_image',
];

describe('with WIKI_ENABLED', () => {
  let stack: Stack;
  let svc: WikiService;
  beforeAll(async () => {
    stack = await startStack({ env: { WIKI_ENABLED: 'true', WIKI_SHADOW_SYNC: 'true' } });
  });
  afterAll(async () => {
    stack.runtime.wiki.attach(null);
    svc?.close();
    await stack.close();
  });

  it('registers the seven read tools (read-only), the W3a write tools, and the shadow sync', () => {
    const names = stack.runtime.tools.map((t) => t.name);
    for (const n of [...WIKI_TOOLS, 'wiki_guide']) expect(names).toContain(n);
    for (const t of stack.runtime.tools.filter((x) => WIKI_TOOLS.includes(x.name) || x.name === 'wiki_guide'))
      expect(t.access).toBe('read');
    for (const n of WIKI_WRITE_TOOLS)
      expect(stack.runtime.tools.find((t) => t.name === n)?.access).toBe('write');
    expect(stack.runtime.wiki.sync).not.toBeNull();
  });

  it('answers over MCP once the wiki is attached, without a LegendKeeper request', async () => {
    const client = await stack.connect();
    const before = await stack.call(client, 'wiki_entity', { entity: 'Ashar' });
    expect(before.isError).toBe(true);
    expect(before.body.error.code).toBe('WIKI_UNAVAILABLE');

    const project = stack.runtime.projects.agentDefault().name;
    svc = WikiService.open(':memory:');
    svc.createWiki(project, 'Test', ARKONA_CALENDAR);
    svc.edit(project, { author: 'test' }, [
      { op: 'create_entity', ref: '$e', type: 'polity', name: 'Ashar' },
    ]);
    stack.runtime.wiki.attach(svc);

    const lkCalls = stack.mock.calls.length;
    const r = await stack.call(client, 'wiki_entity', { entity: 'Ashar', asOf: '5A 931' });
    expect(r.isError, r.text).toBe(false);
    expect(r.body).toMatchObject({ project, type: 'polity', name: 'Ashar' });
    const s = await stack.call(client, 'wiki_search', { text: 'Ashar' });
    expect(s.isError).toBe(false);
    expect(stack.mock.calls.length).toBe(lkCalls);
    await client.close();
  });
});

describe('without WIKI_ENABLED', () => {
  it('registers no wiki tool and no sync', async () => {
    const stack = await startStack();
    try {
      expect(stack.runtime.tools.filter((t) => t.name.startsWith('wiki_'))).toEqual([]);
      expect(stack.runtime.wiki.sync).toBeNull();
    } finally {
      await stack.close();
    }
  });
});
