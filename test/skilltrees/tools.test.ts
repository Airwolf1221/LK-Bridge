/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- parsed JSON tool results */
/**
 * T2 (ADR 0092): the skill tree tools through the real MCP server and the official client. Read scope reads and cannot
 * suggest; no tool approves, at any scope; filters, paging and a node's context; the engine's refusals; revisions and
 * questions; the submitter recorded from the token; and not one LegendKeeper request for any of it.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkDraft } from '../../src/skilltrees/check.js';
import { startStack, type Stack } from '../tools/helpers.js';
import { sampleTree } from './sample.js';

let stack: Stack;
let writer: Client;
let reader: Client;
let projectId: string;
let treeId: string;

beforeAll(async () => {
  stack = await startStack();
  projectId = (stack.db.prepare('SELECT id FROM projects LIMIT 1').get() as { id: string }).id;
  const trees = stack.runtime.skillTrees;
  treeId = trees.create(projectId, { graphId: 'combat-sample', kind: 'combat', title: 'Combat' }, 'owner').id;
  const d = sampleTree({ clusters: 2, ring: 4 });
  d.description = 'Every way of fighting.';
  trees.save(projectId, treeId, 1, d, 'owner');
  writer = await stack.connect(stack.newToken('Claude writer', 'write').token);
  reader = await stack.connect(stack.newToken('Gemini reader', 'read').token);
});
afterAll(() => stack.close());

const TOOLS = ['skill_tree_list', 'skill_tree_node', 'skill_tree_nodes', 'skill_tree_suggest'];
const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);
const grant = (abilityId: string) => ({
  target: { type: 'grant', abilityId },
  stackGroup: 'skill',
  kind: 'flat',
  value: '1',
  applicability: [],
});
const abilityContent = {
  effects: [grant('iron-fist')],
  ability: { name: 'Iron Fist', description: 'A hammer blow.', cost: '10 AP', upkeep: 'none' },
};

describe('scopes', () => {
  it('shows read scope the three readers only, and write scope the suggest tool too; nothing approves', async () => {
    const asReader = await names(reader);
    const asWriter = await names(writer);
    expect(asReader.filter((n) => n.startsWith('skill_tree_')).sort()).toEqual(TOOLS.slice(0, 3));
    expect(asWriter.filter((n) => n.startsWith('skill_tree_')).sort()).toEqual(TOOLS);
    for (const n of [...asReader, ...asWriter]) expect(n).not.toMatch(/skill.*approv|approv.*skill/);
    const tools = (await writer.listTools()).tools.filter((t) => t.name.startsWith('skill_tree_'));
    for (const t of tools) expect(t.description, t.name).toMatch(/LegendKeeper request cost is zero/);
    for (const t of tools.filter((x) => x.name !== 'skill_tree_suggest'))
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
  });

  it('refuses a suggestion from a read-scope connection, storing nothing', async () => {
    const r = await stack.call(reader, 'skill_tree_suggest', {
      tree: treeId,
      node: 'str-g0-notable',
      rationale: 'x',
      content: abilityContent,
    });
    expect(r.isError).toBe(true);
    expect(stack.runtime.skillTreeSuggestions.list(treeId)).toEqual([]);
  });
});

describe('reading', () => {
  it('lists the trees, pages a tree’s blank nodes, and gives a node’s context', async () => {
    const list = await stack.call(reader, 'skill_tree_list');
    expect(list.isError).toBe(false);
    expect(list.body.trees).toEqual([
      expect.objectContaining({
        id: treeId,
        name: 'Sample Combat tree',
        kind: 'combat',
        currency: 'ordinary',
        description: 'Every way of fighting.',
        byStatus: expect.objectContaining({ blank: 5 * (2 + 2 + 1) }),
      }),
    ]);
    const first = await stack.call(reader, 'skill_tree_nodes', {
      tree: 'combat-sample',
      status: 'blank',
      limit: 20,
    });
    expect(first.body).toMatchObject({ total: 25, nextOffset: 20 });
    const rest = await stack.call(reader, 'skill_tree_nodes', {
      tree: 'combat-sample@v1',
      status: 'blank',
      limit: 20,
      offset: 20,
    });
    expect(rest.body.nodes).toHaveLength(5);
    expect(rest.body.nextOffset).toBeNull();
    const masteries = await stack.call(reader, 'skill_tree_nodes', {
      tree: treeId,
      category: 'mastery',
      region: 'AGI',
    });
    expect(masteries.body.nodes.map((n: any) => n.id)).toEqual(['agi-g0-mastery', 'agi-g1-mastery']);

    const ctx = await stack.call(reader, 'skill_tree_node', { tree: treeId, node: 'str-g0-notable' });
    expect(ctx.body).toMatchObject({
      node: { category: 'ability', status: 'blank', intent: 'A STR notable for cluster 1.' },
      region: { id: 'STR' },
      tree: { ruleVersion: 'skills-v2', description: 'Every way of fighting.' },
    });
    expect(ctx.body.roots.map((r: any) => r.rootId)).toContain('str-entry');
    expect(ctx.body.format).toMatch(/grant/);
    const none = await stack.call(reader, 'skill_tree_node', { tree: treeId, node: 'nowhere' });
    expect(none.body.error.code).toBe('NODE_NOT_FOUND');
  });
});

describe('suggesting', () => {
  it('records a suggestion with its submitter and leaves the tree as it was', async () => {
    const before = stack.runtime.skillTrees.get(projectId, treeId);
    const lkBefore = stack.mock.calls.length;
    const r = await stack.call(writer, 'skill_tree_suggest', {
      tree: treeId,
      node: 'str-g0-notable',
      rationale: 'A brute-force opener, as the intent asks.',
      content: abilityContent,
    });
    expect(r.isError).toBe(false);
    expect(r.body.recorded).toEqual([expect.objectContaining({ node: 'str-g0-notable', kind: 'content' })]);
    const [s] = stack.runtime.skillTreeSuggestions.list(treeId);
    expect(s!.agent.label).toBe('Claude writer (PAT)');
    expect(s!.content).toMatchObject({ ability: { abilityId: 'iron-fist', cost: '10 AP' } });
    const after = stack.runtime.skillTrees.get(projectId, treeId);
    expect(after.revision).toBe(before.revision);
    expect(checkDraft(after.draft).digest).toBe(checkDraft(before.draft).digest);
    expect(after.draft).toEqual(before.draft);
    expect(stack.mock.calls.length).toBe(lkBefore);

    const ctx = await stack.call(reader, 'skill_tree_node', { tree: treeId, node: 'str-g0-notable' });
    expect(ctx.body.suggestions).toEqual([
      expect.objectContaining({
        status: 'open',
        agent: 'Claude writer (PAT)',
        summary: 'Iron Fist: grants iron-fist',
      }),
    ]);
    const open = await stack.call(reader, 'skill_tree_nodes', { tree: treeId, hasSuggestions: true });
    expect(open.body.nodes.map((n: any) => n.id)).toEqual(['str-g0-notable']);
  });

  it('refuses a batch whose content the engine refuses, naming the engine’s reason, and stores none of it', async () => {
    const count = stack.runtime.skillTreeSuggestions.list(treeId).length;
    const r = await stack.call(writer, 'skill_tree_suggest', {
      tree: treeId,
      items: [
        {
          node: 'agi-g0-notable',
          rationale: 'ok',
          content: { ...abilityContent, effects: [grant('quick-step')] },
        },
        {
          node: 'agi-g1-notable',
          rationale: 'half a point',
          content: {
            description: 'Faster.',
            effects: [
              {
                target: { type: 'improvement', abilityIds: ['quick-step'], change: 'speed' },
                stackGroup: 'skill',
                kind: 'flat',
                value: '1',
              },
              { target: 'AGI', stackGroup: 'skill', kind: 'flat', value: '0.5' },
            ],
          },
        },
      ],
    });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('SUGGESTION_REFUSED');
    expect(r.body.error.refusals).toEqual([
      expect.objectContaining({
        node: 'agi-g1-notable',
        code: 'ENGINE_REFUSED',
        message: expect.stringMatching(/^integral flat required/),
      }),
    ]);
    expect(r.body.error.hint).toMatch(/Nothing was stored/);
    expect(stack.runtime.skillTreeSuggestions.list(treeId)).toHaveLength(count);
  });

  it('takes a revision of an approved node only when it says so, and questions', async () => {
    const plain = await stack.call(writer, 'skill_tree_suggest', {
      tree: treeId,
      node: 'str-g0-m1',
      rationale: 'More.',
      content: { effects: [{ target: 'STR', stackGroup: 'skill', kind: 'flat', value: '2' }] },
    });
    expect(plain.body.error.refusals[0].code).toBe('NODE_APPROVED');
    const revised = await stack.call(writer, 'skill_tree_suggest', {
      tree: treeId,
      node: 'str-g0-m1',
      rationale: 'More.',
      revision: true,
      content: { effects: [{ target: 'STR', stackGroup: 'skill', kind: 'flat', value: '2' }] },
    });
    expect(revised.isError).toBe(false);
    const asked = await stack.call(writer, 'skill_tree_suggest', {
      tree: treeId,
      node: 'str-system',
      question: 'Is this granted at the first Pillar or the second?',
    });
    expect(asked.body.recorded[0].kind).toBe('question');
    const mixed = await stack.call(writer, 'skill_tree_suggest', {
      tree: treeId,
      node: 'str-system',
      question: 'x',
      content: { description: 'y' },
    });
    expect(mixed.body.error.code).toBe('INVALID_INPUT');
    const list = await stack.call(reader, 'skill_tree_list');
    expect(list.body.trees[0]).toMatchObject({ openSuggestions: 2, openQuestions: 1 });
  });
});
