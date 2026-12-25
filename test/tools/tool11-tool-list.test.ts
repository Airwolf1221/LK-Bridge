/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- parsed JSON tool results */
/**
 * TOOL-11 (brief #344; the December audit of the tools agents use, finding T-23): a shorter tool list, with nothing
 * lost. What is advertised shrinks (src/mcp/list-form.ts); what is checked doesn't, and a refusal names the limit. The
 * budget line is only on replies that used LegendKeeper. Through the real MCP server and the real tool list.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { ARKONA_CALENDAR } from '../wiki/helpers.js';
import { WikiService } from '../../src/wiki/service.js';
import { startStack, type Stack } from './helpers.js';

/**
 * The list a write connection on the Claude profile sees (every tool, lk_read and lk_draft included), in characters
 * of its JSON. 148,124 before TOOL-11 (about 37,000 tokens); 118,097 after (about 29,500). A little above the result,
 * so a new tool or a longer description shows here, and the list is looked at again.
 */
const CEILING = 121_000;

let stack: Stack;
let client: Client;
let svc: WikiService;
let project: string;
let ashar: string;
let tools: { name: string; title?: string; description?: string; inputSchema: any; annotations?: any }[];

beforeAll(async () => {
  stack = await startStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  project = stack.runtime.projects.agentDefault().name;
  svc = WikiService.open(':memory:');
  svc.createWiki(project, 'Test', ARKONA_CALENDAR);
  ashar = svc.edit(project, { author: 'test' }, [
    { op: 'create_entity', ref: '$a', type: 'polity', name: 'Ashar' },
  ]).refs.$a!;
  stack.runtime.wiki.attach(svc);
  // The Claude profile may read and draft in LegendKeeper by default (LK_READ_PROFILES, LK_DRAFT_PROFILES).
  client = await stack.connect(stack.newToken('Claude', 'write').token);
  tools = (await client.listTools()).tools as typeof tools;
});
afterAll(async () => {
  await client?.close();
  await stack?.close();
});

const listed = (name: string) => tools.find((t) => t.name === name)!;
const prop = (name: string, arg: string) => listed(name).inputSchema.properties[arg];

describe('TOOL-11 a shorter tool list', () => {
  it('TOOL-11 the tool list stays under its size', () => {
    const size = JSON.stringify(tools).length;
    expect(tools.length).toBeGreaterThanOrEqual(40);
    expect(size, `the list is ${size} characters`).toBeLessThan(CEILING);
    const text = JSON.stringify(tools);
    // What told an agent nothing is gone.
    expect(text).not.toContain('$schema');
    expect(text).not.toContain('"minLength":1,');
    expect(text).not.toContain('"minLength":1}');
    expect(text).not.toContain('9007199254740991');
    expect(text).not.toContain('Cost: none');
    for (const t of tools) expect(t.annotations?.title, t.name).toBeUndefined();
    // What clients need stays: the title once, unknown settings refused and advertised as such (TOOL-1).
    for (const t of tools) expect(t.title, t.name).toBeTruthy();
    expect(listed('wiki_create').inputSchema.additionalProperties).toBe(false);
    // The nine fiction tools stay for everyone.
    for (const n of [
      'wiki_story',
      'wiki_story_create',
      'wiki_chapter_plan',
      'wiki_chapter_context',
      'wiki_chapter_save',
      'wiki_chapter_check',
      'wiki_chapter_insert',
      'wiki_chapter_move',
      'wiki_promote_from_chapter',
    ])
      expect(listed(n), n).toBeDefined();
  });

  it('TOOL-11 what an agent can meet stays advertised; what another tool explains is said there', () => {
    // A summary's length, how many items: still advertised.
    expect(prop('wiki_revision', 'summary').maxLength).toBe(300);
    expect(prop('wiki_revision', 'operations').maxItems).toBe(500);
    expect(prop('wiki_feedback', 'happened').maxLength).toBe(4000);
    // An id's is not.
    expect(prop('wiki_entity', 'entity').maxLength).toBeUndefined();
    // project: a few words; the rule is in the server's instructions.
    expect(prop('wiki_edit', 'project').description.length).toBeLessThan(80);
    expect(stack.runtime.instructions).toContain('leave it out unless list_projects shows more than one');
    // The operations are listed once, on the argument.
    expect(listed('wiki_revision').description).not.toContain('add_tag {');
    expect(prop('wiki_revision', 'operations').description).toContain('add_tag {entity, tag}');
    // Facts are explained on wiki_set_facts, names on wiki_edit; the others point there.
    expect(JSON.stringify(prop('wiki_set_facts', 'facts'))).toContain('An existing fact (f_…)');
    expect(JSON.stringify(prop('wiki_create', 'facts'))).not.toContain('An existing fact (f_…)');
    expect(prop('wiki_create', 'facts').description).toMatch(/wiki_set_facts/);
    expect(prop('wiki_create', 'facts').items.properties.property).toBeDefined();
    expect(JSON.stringify(prop('wiki_edit', 'names'))).toContain('It is not an entity: why.');
    for (const n of ['wiki_create', 'wiki_revision', 'wiki_promote_from_chapter']) {
      expect(JSON.stringify(prop(n, 'names')), n).not.toContain('It is not an entity: why.');
      expect(prop(n, 'names').description, n).toMatch(/^Every proper name in prose .*wiki_edit/);
    }
  });
});

describe('TOOL-11 limits still hold', () => {
  const refused = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text?: string }[]).map((c) => c.text ?? '').join('\n');
    expect(r.isError, text).toBe(true);
    return text;
  };

  it('TOOL-11 each kind left out of the list is still refused, and the refusal names the limit', async () => {
    // minLength 1.
    expect(prop('wiki_entity', 'entity').minLength).toBeUndefined();
    expect(await refused('wiki_entity', { entity: '' })).toMatch(/>=1 characters/);
    // An id's maxLength (300).
    expect(await refused('wiki_entity', { entity: 'e'.repeat(301) })).toMatch(/<=300 characters/);
    // A limit no agent meets (400,000 characters of Markdown).
    expect(prop('wiki_edit', 'markdown').maxLength).toBeUndefined();
    expect(await refused('wiki_edit', { entity: ashar, markdown: 'x'.repeat(400_001) })).toMatch(
      /<=400000 characters/,
    );
    // The safe-integer bound.
    expect(prop('wiki_revision', 'index').maximum).toBeUndefined();
    expect(
      await refused('wiki_revision', { action: 'remove', revision: 'r_0000000000000000', index: 2 ** 60 }),
    ).toMatch(/9007199254740991/);
    // An unknown setting (TOOL-1) is refused as before.
    expect(await refused('wiki_entity', { entity: ashar, zzNotASetting: true })).toMatch(/UNKNOWN_SETTING/);
  });
});

describe('TOOL-11 the budget line', () => {
  it('TOOL-11 the budget line is only on replies that used LegendKeeper', async () => {
    const lines = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await stack.call(client, name, args);
      return r.text.split('\n');
    };
    // Replies that sent nothing to LegendKeeper: the JSON alone, on one line.
    for (const [name, args] of [
      ['list_projects', {}],
      ['bridge_info', {}],
      ['wiki_entity', { entity: ashar }],
      ['wiki_search', { query: 'Ashar' }],
      ['wiki_entity', { entity: 'Nobody At All' }], // a refusal
      ['wiki_entity', { entity: ashar, project: 'no-such-project' }], // the project's refusal
    ] as const) {
      const l = await lines(name, args);
      expect(l, `${name} ${JSON.stringify(args)}`).toHaveLength(1);
      expect(l[0]).not.toMatch(/budget/);
    }
    // lk_read reads LegendKeeper: its answer ends with the budget line, naming the project.
    const read = await lines('lk_read', { form: 'tree' });
    expect(read.at(-1)).toMatch(new RegExp(`^budget \\(${project}\\): writes `));
    expect(JSON.parse(read[0]!).requests).toBeGreaterThan(0);
  });
});
