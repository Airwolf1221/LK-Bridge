/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- parsed JSON tool results */
/**
 * TOOL-1 (brief #334; the December audit of the tools agents use, finding T-1): a tool refuses a setting it doesn't
 * know, instead of ignoring it. Through the real MCP server and the real tool list, so a new tool is covered too.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { ARKONA_CALENDAR } from '../wiki/helpers.js';
import { opSchema } from '../../src/wiki/revisions.js';
import { typeOpSchema } from '../../src/wiki/type-changes.js';
import { WikiService } from '../../src/wiki/service.js';
import { nearestName, validNamesAt } from '../../src/mcp/tool-settings.js';
import { startStack, type Stack } from './helpers.js';

let stack: Stack;
let client: Client;
let svc: WikiService;
let project: string;
let ashar: string;
let bailu: string;
let question: string;

/** A call's JSON (a refusal made before the tool runs has no budget line), and whether it failed. */
async function call(name: string, args: Record<string, unknown>) {
  const r = await stack.call(client, name, args);
  return { ...r, body: JSON.parse(r.text.split('\n')[0]!) as Record<string, any> };
}

const revisions = () => (svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get() as { n: number }).n;

beforeAll(async () => {
  stack = await startStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  project = stack.runtime.projects.agentDefault().name;
  svc = WikiService.open(':memory:');
  svc.createWiki(project, 'Test', ARKONA_CALENDAR);
  const made = svc.edit(project, { author: 'test' }, [
    { op: 'create_entity', ref: '$a', type: 'polity', name: 'Ashar' },
    { op: 'create_entity', ref: '$b', type: 'polity', name: 'Bailu' },
    { op: 'open_question', ref: '$q', text: 'Were Ashar and Bailu one polity?', items: ['$a', '$b'] },
  ]);
  question = made.refs.$q!;
  ashar = made.refs.$a!;
  bailu = made.refs.$b!;
  stack.runtime.wiki.attach(svc);
  client = await stack.connect();
});
afterAll(async () => {
  await client?.close();
  await stack?.close();
});

describe('TOOL-1 unknown settings', () => {
  it('TOOL-1 every listed tool refuses an unknown setting', async () => {
    const tools = (await client.listTools()).tools;
    expect(tools.length).toBeGreaterThan(30);
    const before = revisions();
    for (const t of tools) {
      const r = await call(t.name, { zzNotASetting: true });
      expect(r.isError, `${t.name}: ${r.text}`).toBe(true);
      expect(r.body.error?.code, `${t.name}: ${r.text}`).toBe('UNKNOWN_SETTING');
      expect(r.body.error.unknown, t.name).toEqual(['zzNotASetting']);
      expect(r.body.error.message, t.name).toContain('Nothing was done');
      expect(r.body.error.valid, t.name).toEqual(Object.keys(t.inputSchema.properties ?? {}).sort());
    }
    expect(revisions(), 'nothing was written').toBe(before);
  });

  it('TOOL-1 the refusal names the setting, the nearest valid one and the valid names', async () => {
    const before = revisions();
    const r = await call('wiki_merge', { from: bailu, into: ashar, preveiw: true });
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatchObject({
      code: 'UNKNOWN_SETTING',
      unknown: ['preveiw'],
      nearest: { preveiw: 'preview' },
    });
    expect(r.body.error.valid).toContain('preview');
    expect(r.body.error.hint).toContain('Did you mean preview for preveiw?');
    expect(revisions()).toBe(before);
  });

  it('TOOL-1 a nested unknown name is refused with its place', async () => {
    const before = revisions();
    const r = await call('wiki_set_facts', {
      entity: ashar,
      facts: [{ property: 'capital', value: 'Haiwan', workstream: 'w_x' }],
    });
    expect(r.isError, r.text).toBe(true);
    expect(r.body.error.code).toBe('UNKNOWN_SETTING');
    expect(r.body.error.unknown).toEqual(['facts[0].workstream']);
    expect(revisions()).toBe(before);
  });

  it('TOOL-1 project is always allowed, and a valid call still passes', async () => {
    const r = await call('wiki_entity', { entity: 'Ashar', asOf: '5A 931', project });
    expect(r.isError, r.text).toBe(false);
  });

  it('TOOL-1 a raw operation refuses an unknown name (its own schema is strict)', () => {
    const op = { op: 'add_tag', entity: 'e_x', tag: 't', colour: 'red' };
    const r = opSchema.safeParse(op);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('unrecognized_keys');
    for (const s of [opSchema, typeOpSchema])
      for (const o of s.options)
        expect((o as any)._zod.def.catchall?._zod.def.type, JSON.stringify(Object.keys(o.shape))).toBe(
          'never',
        );
  });

  it('TOOL-1 a setting of another action is refused, naming the action', async () => {
    const before = revisions();
    const r = await call('wiki_collection', { action: 'list', collection: 'co_x' });
    expect(r.isError, r.text).toBe(true);
    expect(r.body.error).toMatchObject({
      code: 'SETTING_OF_ANOTHER_ACTION',
      action: 'list',
      setting: 'collection',
      takenBy: { collection: ['read', 'change'] },
    });
    expect(r.body.error.message).toContain('collection is a setting of read and change');
    expect(r.body.error.message).toContain('Nothing was done');
    // The default action counts too (wiki_findings lists when action is left out).
    const f = await call('wiki_findings', { reason: 'fixed' });
    expect(f.body.error).toMatchObject({
      code: 'SETTING_OF_ANOTHER_ACTION',
      action: 'list',
      takenBy: { reason: ['resolve'] },
    });
    // lk_read's form is its action.
    const t = stack.runtime.tools.find((x) => x.name === 'lk_read')!;
    expect(t.settingsByAction?.key).toBe('form');
    expect(revisions()).toBe(before);
  });

  it('TOOL-1 every tool with an action or a form says which settings each takes', () => {
    const withActions = stack.runtime.tools.filter((t) => {
      const shape = t.inputSchema.shape as Record<string, any>;
      return ['action', 'form'].some((k) => shape[k] !== undefined);
    });
    expect(withActions.map((t) => t.name).sort()).toEqual(
      expect.arrayContaining(['wiki_collection', 'wiki_map', 'wiki_open_questions', 'wiki_revision']),
    );
    for (const t of withActions) {
      const table = t.settingsByAction;
      expect(table, t.name).toBeDefined();
      const shape = t.inputSchema.shape as Record<string, any>;
      let enumOf = shape[table!.key];
      while (enumOf._zod.def.type !== 'enum') enumOf = enumOf._zod.def.innerType;
      expect(Object.keys(table!.takes).sort(), t.name).toEqual([...enumOf.options].sort());
      const named = new Set(Object.values(table!.takes).flat());
      for (const k of named) expect(shape[k], `${t.name}: ${k}`).toBeDefined();
      for (const k of Object.keys(shape))
        if (k !== table!.key && k !== 'project')
          expect(named.has(k), `${t.name}: ${k} belongs to no action`).toBe(true);
    }
  });

  it('TOOL-1 wiki_merge preview changes nothing', async () => {
    const before = revisions();
    const r = await call('wiki_merge', { from: bailu, into: ashar, preview: true });
    expect(r.isError, r.text).toBe(false);
    expect(r.body).toMatchObject({ preview: true, applied: false });
    expect(r.body.wouldChange.length).toBeGreaterThan(0);
    expect(r.body.revision).toBeUndefined();
    expect(revisions(), 'not even an abandoned draft').toBe(before);
    expect(svc.entity(project, bailu).uid).toBe(bailu);
    expect(svc.store.entity(bailu)).toMatchObject({ deleted: 0, redirect_id: null });
    // In a draft, the draft's own preview says it.
    const d = await call('wiki_merge', { from: bailu, into: ashar, preview: true, revision: 'r_x' });
    expect(d.body.error?.code).toBe('INVALID');
    expect(revisions()).toBe(before);
  });

  it('TOOL-1 one question by its id', async () => {
    const r = await call('wiki_open_questions', { question });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.question).toMatchObject({ question, text: 'Were Ashar and Bailu one polity?' });
    expect(r.body.questions).toBeUndefined();
    const none = await call('wiki_open_questions', { question: 'q_0000000000000000' });
    expect(none.body.error?.code).toBe('NOT_FOUND');
  });

  it('TOOL-1 the nearest name and the valid names', () => {
    expect(nearestName('preveiw', ['from', 'into', 'preview'])).toBe('preview');
    expect(nearestName('POV', ['pov', 'date'])).toBe('pov');
    expect(nearestName('zzz', ['from', 'into'])).toBeUndefined();
    expect(validNamesAt(opSchema, [])).toContain('op');
  });
});
